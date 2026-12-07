#!/usr/bin/env node
/**
 * Validates plugins that have changed since the base ref (or all plugins with --all).
 *
 * Usage:
 *   node scripts/check-plugins.mjs [--all] [--base <ref>]
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { validatePlugin } from "./validate-plugin.mjs";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_PARENT_DIRS = ["plugins", "examples/plugins"];

function runGit(args, cwd) {
	return execFileSync("git", args, {
		cwd,
		encoding: "buffer",
		stdio: ["ignore", "pipe", "pipe"],
	});
}

export function getPluginDirs(root = DEFAULT_ROOT) {
	const dirs = [];
	for (const parent of PLUGIN_PARENT_DIRS) {
		const absParent = path.join(root, parent);
		if (!fs.existsSync(absParent) || !fs.statSync(absParent).isDirectory()) continue;
		for (const entry of fs.readdirSync(absParent, { withFileTypes: true })) {
			if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
			dirs.push(`${parent}/${entry.name}`);
		}
	}
	return dirs.sort();
}

export function resolveBaseRef(explicitBase, cwd = DEFAULT_ROOT) {
	const candidate = explicitBase || process.env.LH_RATCHET_BASE;
	if (candidate) {
		try {
			return runGit(["rev-parse", "--verify", candidate], cwd).toString("utf8").trim();
		} catch {
			return null;
		}
	}

	for (const ref of ["origin/dev", "dev"]) {
		try {
			return runGit(["merge-base", "HEAD", ref], cwd).toString("utf8").trim();
		} catch {
			/* try next fallback */
		}
	}
	return null;
}

export function parseGitStatusZ(buf) {
	const paths = [];
	const tokens = buf.toString("utf8").split("\0");
	for (let i = 0; i < tokens.length; i++) {
		const entry = tokens[i];
		if (!entry) continue;
		const xy = entry.slice(0, 2);
		const filePath = entry.slice(3);
		if (filePath) paths.push(filePath);
		if (xy.includes("R") || xy.includes("C")) {
			const origPath = tokens[++i];
			if (origPath) paths.push(origPath);
		}
	}
	return paths;
}

export function getChangedPaths(baseRef, cwd = DEFAULT_ROOT) {
	const changed = new Set();

	try {
		const diffBuf = runGit(["diff", "--name-only", "-z", `${baseRef}...HEAD`], cwd);
		for (const p of diffBuf.toString("utf8").split("\0")) {
			if (p) changed.add(p);
		}
	} catch {
		try {
			const diffBuf = runGit(["diff", "--name-only", "-z", `${baseRef}..HEAD`], cwd);
			for (const p of diffBuf.toString("utf8").split("\0")) {
				if (p) changed.add(p);
			}
		} catch {
			/* ignore diff errors */
		}
	}

	try {
		const statusBuf = runGit(["status", "--porcelain=v1", "-z"], cwd);
		for (const p of parseGitStatusZ(statusBuf)) {
			changed.add(p);
		}
	} catch {
		/* ignore status errors */
	}

	return [...changed];
}

export function mapPathsToPluginDirs(changedPaths, availablePluginDirs) {
	const available = new Set(availablePluginDirs);
	const matched = new Set();

	for (const rawPath of changedPaths) {
		const norm = rawPath.replace(/\\/g, "/").replace(/^\.\//, "");
		const parts = norm.split("/");
		let candidate = null;
		if (parts[0] === "plugins" && parts.length >= 2) {
			candidate = `plugins/${parts[1]}`;
		} else if (parts[0] === "examples" && parts[1] === "plugins" && parts.length >= 3) {
			candidate = `examples/plugins/${parts[2]}`;
		}
		if (candidate && available.has(candidate)) {
			matched.add(candidate);
		}
	}

	return [...matched].sort();
}

export function parseArgs(argv) {
	let all = false;
	let base = null;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--all") {
			all = true;
		} else if (arg === "--base") {
			base = argv[++i] ?? null;
			if (!base) throw new Error("--base requires a ref argument");
		} else if (arg.startsWith("--base=")) {
			base = arg.slice("--base=".length);
			if (!base) throw new Error("--base= requires a non-empty ref");
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return { all, base };
}

export function runCheckPlugins(argv = process.argv.slice(2), cwd = DEFAULT_ROOT) {
	const { all, base } = parseArgs(argv);
	const allPluginDirs = getPluginDirs(cwd);

	let targets;
	if (all) {
		targets = allPluginDirs;
	} else {
		const resolvedBase = resolveBaseRef(base, cwd);
		if (!resolvedBase) {
			console.warn("[check:plugins] warning: could not resolve base ref; skipping plugin validation");
			return 0;
		}
		const changed = getChangedPaths(resolvedBase, cwd);
		targets = mapPathsToPluginDirs(changed, allPluginDirs);
		if (targets.length === 0) {
			console.log("[check:plugins] no plugin changes");
			return 0;
		}
	}

	if (targets.length === 0) {
		console.log("[check:plugins] no plugin directories found");
		return 0;
	}

	let anyFailed = false;
	for (const dir of targets) {
		const result = validatePlugin(path.join(cwd, dir));
		const status = result.ok ? "PASS" : "FAIL";
		console.log(`[check:plugins] ${dir}: ${status} (${result.errors} errors, ${result.warnings} warnings)`);
		if (!result.ok) anyFailed = true;
	}

	return anyFailed ? 1 : 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	try {
		process.exit(runCheckPlugins());
	} catch (error) {
		console.error(`[check:plugins] error: ${error.message}`);
		process.exit(1);
	}
}
