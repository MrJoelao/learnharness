#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveBase } from "./lib/base-ref.mjs";
import { selectTests } from "./lib/select-tests.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function git(args) {
	return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
}

function getChangedFiles(base) {
	const files = new Set();

	// 1. Uncommitted changes (staged, unstaged, untracked); NUL-separated so paths are never quoted.
	try {
		const tokens = git(["status", "--porcelain=v1", "-z"]).split("\0");
		for (let i = 0; i < tokens.length; i++) {
			const entry = tokens[i];
			if (entry.length < 4) continue;
			const xy = entry.slice(0, 2);
			files.add(entry.slice(3));
			if (xy.includes("R") || xy.includes("C")) i++;
		}
	} catch {
		/* git status failed */
	}

	// 2. Committed branch changes against the base
	if (base) {
		try {
			for (const line of git(["diff", "--name-only", "-z", `${base.sha}...HEAD`]).split("\0")) {
				if (line) files.add(line);
			}
		} catch {
			/* diff failed */
		}
	}

	return Array.from(files);
}

const base = resolveBase(ROOT, { tool: "test:changed" });
if (base?.error) {
	console.error(`test:changed: ${base.error}`);
	process.exit(2);
}
const args = process.argv.slice(2);
const listOnly = args.includes("--list");
const forwardArgs = args.filter((arg) => arg !== "--list");

const testDir = path.join(ROOT, "tests");
const allTests = fs.existsSync(testDir)
	? fs.readdirSync(testDir).filter((f) => /\.test\.tsx?$/.test(f)).map((f) => `tests/${f}`)
	: [];
const changed = getChangedFiles(base);
const decision = selectTests(changed, {
	allTests,
	exists: (file) => fs.existsSync(path.join(ROOT, file)),
	hasIndex: (dir) => fs.existsSync(path.join(ROOT, dir, "index.ts")),
	baseKnown: base != null,
});

if (listOnly) {
	console.log(`[test:changed] decision: ${decision.kind} (${decision.reason})`);
	console.log(`[test:changed] changed: ${changed.length} file(s)`);
	for (const t of decision.tests) console.log(`  - ${t}`);
	process.exit(0);
}

if (decision.kind === "none") {
	console.log(`[test:changed] ${decision.reason}; nothing to run.`);
	process.exit(0);
}

let runArgs;
if (decision.kind === "full") {
	console.log(`\x1b[33m[test:changed] running the full suite: ${decision.reason}\x1b[0m\n`);
	runArgs = forwardArgs;
} else {
	console.log(`\x1b[36mRunning ${decision.tests.length} test file(s) matching ${changed.length} changed file(s):\x1b[0m`);
	for (const t of decision.tests) console.log(`  - ${t}`);
	console.log("");
	runArgs = [...decision.tests, ...forwardArgs];
}

const runner = path.join(ROOT, "scripts", "run-tests.mjs");
const child = spawn(process.execPath, [runner, ...runArgs], {
	cwd: ROOT,
	stdio: "inherit",
});

child.on("exit", (code, signal) => {
	if (signal) process.exit(1);
	process.exit(code ?? 0);
});
