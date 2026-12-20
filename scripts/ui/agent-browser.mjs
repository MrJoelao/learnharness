#!/usr/bin/env node
// Project-controlled agent-browser: the pinned binary, a repo-owned config, one session per QA instance.
//
//   npm run ui:browser -- <agent-browser args>      e.g. open http://localhost:3105/  |  snapshot -i  |  close
//
// This is a guard against accidental navigation and accidental use of the user's browser state. It is NOT a
// browser sandbox: page JavaScript (`eval`, clicks on links) can still navigate or fetch anywhere the browser can.
// See docs/agent-browser.md.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { needsNoSandbox, resolveChrome } from "./chrome.mjs";
import { ROOT, isLockOwnerAlive, lockPath, readLock } from "./instance.mjs";
import { assertAllowedTarget } from "./target-guard.mjs";

/** Commands the wrapper forwards. No auth, connect, network, storage, upload, record, batch, plugin, tab, profiles, state. */
export const BROWSER_COMMANDS = new Set([
	"open", "goto", "navigate", "back", "forward", "reload", "snapshot", "click", "dblclick", "type", "fill", "press", "keyboard", "hover",
	"focus", "check", "uncheck", "select", "scroll", "scrollintoview", "wait", "screenshot", "get", "is", "find", "eval", "console", "errors", "set", "close",
]);
const NAVIGATING = new Set(["open", "goto", "navigate"]);
const FLAGS = new Set(["--json", "-i", "--interactive", "-c", "--compact", "-d", "--depth", "-s", "--selector", "--annotate", "--by", "--full", "-f"]);
const FLAGS_WITH_VALUE = new Set(["-d", "--depth", "-s", "--selector", "--by"]);

/**
 * Validate arguments against the allowlist. Returns the navigation targets for the URL guard and, for
 * `screenshot`, the output path (so the caller can confine it).
 * @param {string[]} args
 * @returns {{ ok: true, command: string, urls: string[], screenshotPath: string | null } | { ok: false, reason: string }}
 */
export function checkBrowserArgs(args) {
	/** @type {string[]} */
	const positionals = [];
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i];
		if (!arg.startsWith("-") || /^-\d+$/.test(arg)) positionals.push(arg);
		else if (FLAGS.has(arg)) i += FLAGS_WITH_VALUE.has(arg) ? 1 : 0;
		else return { ok: false, reason: `flag ${arg.split("=")[0]} is not allowed: the wrapper owns config, session, profile, engine, launch args, providers and state` };
	}
	const [command] = positionals;
	if (!command) return { ok: false, reason: "no agent-browser command given" };
	if (!BROWSER_COMMANDS.has(command)) return { ok: false, reason: `command "${command}" is not allowed. Allowed: ${[...BROWSER_COMMANDS].join(", ")}` };
	if (command === "set" && (positionals[1] !== "viewport" || positionals.length !== 4 || positionals.slice(2).some((size) => !/^[1-9]\d*$/.test(size)))) {
		return { ok: false, reason: "only `set viewport <width> <height>` is allowed, with positive integer dimensions" };
	}
	return {
		ok: true,
		command,
		urls: NAVIGATING.has(command) ? positionals.slice(1, 2) : [],
		screenshotPath: command === "screenshot" ? (positionals[1] ?? null) : null,
	};
}

/** Where screenshots may be written: the artifacts tree or the instance scratch. @param {string} file @param {string} scratch @param {string} [root] */
export function isAllowedScreenshotPath(file, scratch, root = ROOT) {
	const resolved = path.resolve(root, file);
	return [path.join(root, "artifacts", "ui"), scratch].some((dir) => resolved === dir || resolved.startsWith(dir + path.sep));
}

/** One agent-browser session (and socket namespace) per scratch, so parallel worktrees never share one. @param {string} scratch */
export const sessionName = (scratch) => `lh-${path.basename(scratch).replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`;

/** Dedicated Chrome user-data dir inside the scratch: never the user's profile. @param {string} scratch */
export const profileDir = (scratch) => path.join(scratch, "agent-browser-profile");

export const agentBrowserBin = (root = ROOT) => path.join(root, "node_modules", ".bin", "agent-browser");
export const agentBrowserConfigPath = (root = ROOT) => path.join(root, ".cache", "ui-browser", "agent-browser.json");

/** Replaces ~/.agent-browser/config.json discovery and the auto-discovered ./agent-browser.json. Idempotent. @param {string} [root] */
export function ensureConfig(root = ROOT) {
	const file = agentBrowserConfigPath(root);
	const text = `${JSON.stringify({ autoConnect: false })}\n`;
	if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) return file;
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
	return file;
}

/** Ambient env minus every AGENT_BROWSER_* setting (CDP, provider, profile, proxy, plugins...). @param {Record<string, string | undefined>} [base] */
export function cleanAgentEnv(base = process.env) {
	return Object.fromEntries(Object.entries(base).filter(([key]) => !key.startsWith("AGENT_BROWSER_")));
}

/**
 * @param {{ chrome: string, noSandbox: boolean, base?: Record<string, string | undefined> }} options
 * @returns {Record<string, string | undefined>}
 */
export function buildAgentEnv({ chrome, noSandbox, base = process.env }) {
	const env = cleanAgentEnv(base);
	env.AGENT_BROWSER_EXECUTABLE_PATH = chrome;
	if (noSandbox) env.AGENT_BROWSER_ARGS = "--no-sandbox";
	return env;
}

/**
 * Full argv: explicit config (replaces discovery), per-instance session, dedicated profile, then the checked args.
 * @param {{ args: string[], scratch: string, configFile: string }} options
 */
export function buildArgv({ args, scratch, configFile }) {
	return ["--config", configFile, "--session", sessionName(scratch), "--profile", profileDir(scratch), ...args];
}

/** The live QA instance of this checkout, or an error telling how to start one. @returns {import("./instance.mjs").LockRecord} */
export function requireLiveInstance(root = ROOT) {
	const lock = readLock(lockPath(root));
	if (!lock || lock.corrupt || !isLockOwnerAlive(lock)) throw new Error("no running QA instance for this checkout; start one with `node scripts/ui/cli.mjs start` (or `npm run ui:dev`)");
	if (lock.state !== "ready") throw new Error(`the QA instance is ${lock.state}, not ready`);
	return lock;
}

/** @param {string} [root] @returns {string | null} */
export function agentBrowserVersion(root = ROOT) {
	const bin = agentBrowserBin(root);
	if (!fs.existsSync(bin)) return null;
	const result = spawnSync(bin, ["--version"], { encoding: "utf8", env: cleanAgentEnv(), timeout: 20_000 });
	return result.status === 0 ? result.stdout.trim() : null;
}

/**
 * Run one checked agent-browser command against the live instance. Resolves with the exit code.
 * @param {string[]} args
 * @param {{ root?: string, stdio?: "inherit" | "pipe" }} [options]
 * @returns {Promise<number>}
 */
export async function runAgentBrowser(args, { root = ROOT, stdio = "inherit" } = {}) {
	const checked = checkBrowserArgs(args);
	if (!checked.ok) throw new Error(checked.reason);
	const lock = requireLiveInstance(root);
	for (const raw of checked.urls) assertAllowedTarget(raw);
	if (checked.screenshotPath && !isAllowedScreenshotPath(checked.screenshotPath, lock.scratch, root)) {
		throw new Error(`screenshots must be written under artifacts/ui/ or the instance scratch: ${checked.screenshotPath}`);
	}
	const bin = agentBrowserBin(root);
	if (!fs.existsSync(bin)) throw new Error("agent-browser is not installed; run npm ci");
	const env = checked.command === "close"
		? cleanAgentEnv()
		: buildAgentEnv({ chrome: resolveChrome({ root }).path, noSandbox: needsNoSandbox() });
	const forwarded = checked.screenshotPath ? args.map((arg, i) => (i === args.indexOf(checked.screenshotPath, args.indexOf("screenshot")) ? path.resolve(root, arg) : arg)) : args;
	const argv = buildArgv({ args: forwarded, scratch: lock.scratch, configFile: ensureConfig(root) });
	return new Promise((resolve, reject) => {
		const child = spawn(bin, argv, { cwd: root, env, stdio });
		child.on("error", reject);
		child.on("close", (code) => resolve(code ?? 1));
	});
}

/**
 * Close the agent-browser session bound to `scratch`. For the instance stop path: needs no live instance and
 * ignores every failure (no session, no binary).
 * @param {string} scratch @param {string} [root]
 */
export function closeAgentBrowserSession(scratch, root = ROOT) {
	const bin = agentBrowserBin(root);
	if (!fs.existsSync(bin)) return;
	try {
		spawnSync(bin, buildArgv({ args: ["close"], scratch, configFile: ensureConfig(root) }), { cwd: root, env: cleanAgentEnv(), stdio: "ignore", timeout: 20_000 });
	} catch {
		/* best effort */
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		process.exit(await runAgentBrowser(process.argv.slice(2), { root: process.env.LH_UI_ROOT || ROOT }));
	} catch (error) {
		if (process.argv[2] === "close" && /^no running QA instance/.test(error.message)) {
			console.log("ui:browser: no running QA instance; nothing to close (`stop` already closes its browser session)");
			process.exit(0);
		}
		console.error(`ui:browser: ${/** @type {Error} */ (error).message}`);
		process.exit(2);
	}
}
