#!/usr/bin/env node
// Read-only diagnosis of the local UI-testing toolchain: starts nothing, writes nothing.
//
//   npm run ui:doctor [-- --json]
//
// Exit 1 when a required check fails. T3 browser tool access cannot be checked from a script.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { findChrome } from "../isolated-env.mjs";
import { ROOT, isLockOwnerAlive, lockPath, readLock } from "./instance.mjs";

/**
 * @typedef {{ id: string, label: string, required: boolean, ok: boolean, detail: string, fix?: string }} Check
 */

/**
 * Pure aggregation: ok only when every required check passed.
 * @param {Check[]} checks
 */
export function summarize(checks) {
	const failedRequired = checks.filter((c) => c.required && !c.ok);
	const warnings = checks.filter((c) => !c.required && !c.ok);
	return { ok: failedRequired.length === 0, failedRequired, warnings, checks };
}

/** @param {ReturnType<typeof summarize>} summary */
export function formatReport(summary) {
	const lines = summary.checks.map((c) => `${c.ok ? "ok  " : c.required ? "FAIL" : "warn"}  ${c.label}: ${c.detail}`);
	const fixes = [...summary.failedRequired, ...summary.warnings].filter((c) => c.fix).map((c) => `  - ${c.fix}`);
	if (fixes.length) lines.push("", "Fix:", ...fixes);
	lines.push("", "Note: T3 browser tool (preview_*) access cannot be checked from here.");
	lines.push(summary.ok ? "doctor: all required checks passed" : `doctor: ${summary.failedRequired.length} required check(s) failed`);
	return lines.join("\n");
}

/** @param {string} range @param {string} version */
function nodeSatisfies(range, version) {
	const min = Number(/>=\s*(\d+)/.exec(range)?.[1] ?? 0);
	return Number(version.replace(/^v/, "").split(".")[0]) >= min;
}

/** @param {string} bin @param {string[]} args */
function tryRun(bin, args) {
	try {
		return { ok: true, out: execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 }).trim() };
	} catch (error) {
		return { ok: false, out: String(/** @type {Error} */ (error).message).split("\n")[0] };
	}
}

/** @param {string} dir */
const hasEntries = (dir) => fs.existsSync(dir) && fs.readdirSync(dir).length > 0;

/** @returns {Check[]} */
export function gatherChecks(root = ROOT) {
	/** @type {Check[]} */
	const checks = [];
	const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

	const range = pkg.engines?.node ?? "";
	checks.push({
		id: "node", label: "Node", required: true, ok: nodeSatisfies(range, process.version),
		detail: `${process.version} (engines ${range})`, fix: `use Node ${range} (fnm use / PATH)`,
	});

	const nm = fs.existsSync(path.join(root, "node_modules"));
	checks.push({ id: "node_modules", label: "node_modules", required: true, ok: nm, detail: nm ? "present" : "missing", fix: "npm ci" });

	const pluginsDir = path.join(root, "plugins");
	const pluginPkgs = fs.existsSync(pluginsDir)
		? fs.readdirSync(pluginsDir, { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(pluginsDir, e.name, "package.json"))).map((e) => e.name)
		: [];
	const missing = pluginPkgs.filter((name) => !fs.existsSync(path.join(pluginsDir, name, "node_modules")));
	checks.push({
		id: "plugins", label: "plugins set up", required: true, ok: missing.length === 0,
		detail: missing.length ? `no node_modules in: ${missing.join(", ")}` : `${pluginPkgs.length} plugin package(s) installed`,
		fix: "npm run plugins:setup",
	});
	const staged = hasEntries(path.join(root, "core-plugins"));
	checks.push({
		id: "core-plugins", label: "core plugins staged", required: false, ok: staged,
		detail: staged ? "core-plugins/ present" : "core-plugins/ empty (npm run dev stages them on start)", fix: "npm run plugins:build-core",
	});

	/** @type {string | null} */
	let chrome = null;
	let chromeError = "";
	try {
		chrome = findChrome();
	} catch (error) {
		chromeError = /** @type {Error} */ (error).message;
	}
	checks.push({
		id: "chrome", label: "Chrome (ui:check)", required: true, ok: chrome !== null,
		detail: chrome ?? chromeError, fix: "set CHROME_PATH to a Chrome/Chromium binary",
	});

	const bin = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "agent-browser.cmd" : "agent-browser");
	const ab = fs.existsSync(bin) ? tryRun(bin, ["--version"]) : { ok: false, out: "node_modules/.bin/agent-browser missing" };
	checks.push({ id: "agent-browser", label: "agent-browser (local)", required: true, ok: ab.ok, detail: ab.out, fix: "npm ci" });

	const exe = process.env.AGENT_BROWSER_EXECUTABLE_PATH;
	const installed = hasEntries(path.join(os.homedir(), ".agent-browser", "browsers"));
	const abBrowser = exe ? fs.existsSync(exe) : installed;
	checks.push({
		id: "agent-browser-browser", label: "agent-browser browser", required: false, ok: abBrowser,
		detail: exe ? `AGENT_BROWSER_EXECUTABLE_PATH=${exe}${abBrowser ? "" : " (missing file)"}` : installed ? "installed under ~/.agent-browser/browsers" : "none configured",
		fix: "npm run ui:browser:setup",
	});

	const git = tryRun("git", ["-C", root, "rev-parse", "--absolute-git-dir", "--show-toplevel"]);
	const [gitDir = "", top = ""] = git.out.split("\n");
	const worktree = git.ok && gitDir.includes(`${path.sep}worktrees${path.sep}`);
	checks.push({ id: "git", label: "git", required: false, ok: git.ok, detail: git.ok ? `${worktree ? "linked worktree" : "main checkout"} ${top} (git dir ${gitDir})` : git.out });

	let lockDetail = "no lock";
	if (git.ok) {
		const lock = readLock(lockPath(root));
		if (lock?.corrupt) lockDetail = "lock file unreadable (corrupt); remove it if no instance is running";
		else if (lock) {
			const id = `v${lock.version} state=${lock.state} token=${lock.token.slice(0, 8) || "none"}`;
			lockDetail = isLockOwnerAlive(lock)
				? `QA instance running: pid ${lock.pid}, port ${lock.port}, ${lock.scratch} (${id}, owner alive)`
				: `stale lock (owner pid ${lock.owner.pid} dead or reused; ${id}); next start replaces it`;
		}
	}
	checks.push({ id: "qa-lock", label: "QA instance lock", required: false, ok: true, detail: lockDetail });
	return checks;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const summary = summarize(gatherChecks());
	console.log(process.argv.includes("--json") ? JSON.stringify(summary, null, 2) : formatReport(summary));
	process.exit(summary.ok ? 0 : 1);
}
