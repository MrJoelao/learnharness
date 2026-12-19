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
import { agentBrowserVersion, agentBrowserConfigPath, sessionName } from "./agent-browser.mjs";
import { needsNoSandbox, resolveChrome } from "./chrome.mjs";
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
		detail: `${process.version} (engines ${range})`, fix: `use Node ${range} (fnm use / PATH); in a non-interactive shell put its bin dir on PATH first (fnm/nvm do not load there)`,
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

	/** @type {import("./chrome.mjs").ChromeResolution | null} */
	let chrome = null;
	let chromeError = "";
	try {
		chrome = resolveChrome({ root });
	} catch (error) {
		chromeError = /** @type {Error} */ (error).message;
	}
	checks.push({
		id: "chrome", label: "Chrome (ui:check, ui:browser)", required: true, ok: chrome !== null,
		detail: chrome ? `${chrome.path} (source: ${chrome.source})` : chromeError, fix: "npm run ui:browser:setup",
	});
	const noSandbox = needsNoSandbox();
	checks.push({
		id: "sandbox", label: "Chrome --no-sandbox", required: false, ok: true,
		detail: noSandbox ? "needed here (root or restricted user namespaces); ui:browser adds it" : "not needed",
	});

	const abVersion = agentBrowserVersion(root);
	const pinned = pkg.devDependencies?.["agent-browser"] ?? "";
	checks.push({
		id: "agent-browser", label: "agent-browser (project binary)", required: true, ok: abVersion !== null,
		detail: abVersion ? `${abVersion} (pinned ${pinned || "?"}, node_modules/.bin only, never global)` : "node_modules/.bin/agent-browser missing or not runnable", fix: "npm ci",
	});

	const globalConfigs = [path.join(os.homedir(), ".agent-browser", "config.json"), path.join(root, "agent-browser.json")].filter((file) => fs.existsSync(file));
	const ambient = Object.keys(process.env).filter((key) => key.startsWith("AGENT_BROWSER_"));
	checks.push({
		id: "agent-browser-isolation", label: "agent-browser config isolation", required: false, ok: true,
		detail: `${globalConfigs.length ? `found ${globalConfigs.join(", ")}` : "no user config"}; ignored: ui:browser loads only ${path.relative(root, agentBrowserConfigPath(root))}${ambient.length ? ` and strips ${ambient.join(", ")}` : ""}; never auto-connects to a running Chrome`,
	});
	checks.push({
		id: "agent-browser-session", label: "agent-browser session isolation", required: false, ok: true,
		detail: "one session and one Chrome profile per QA instance (session lh-<scratch name>, profile inside the scratch)",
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
				? `QA instance running (browser session ${sessionName(lock.scratch)}): pid ${lock.pid}, port ${lock.port}, ${lock.scratch} (${id}, owner alive)`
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
