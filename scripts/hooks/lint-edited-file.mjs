#!/usr/bin/env node
/**
 * Claude Code PostToolUse hook: ESLint the single file that was just edited.
 * Silent exit 0 on clean/non-matching input; exit 2 + stderr feeds errors back to the agent.
 * Never crashes the session: any internal failure exits 0.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import * as path from "node:path";

const LINTABLE = /\.(?:ts|tsx|js|mjs|jsx)$/;
const MAX_LINES = 40;
const ESLINT_TIMEOUT_MS = 30_000;

function readPayload() {
	try {
		const parsed = JSON.parse(readFileSync(0, "utf8"));
		return parsed && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
}

function git(cwd, args) {
	const result = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 5000 });
	return result.status === 0 ? result.stdout.trim() : null;
}

function main() {
	const payload = readPayload();
	const raw = payload.tool_input?.file_path ?? payload.tool_response?.filePath;
	if (typeof raw !== "string" || !LINTABLE.test(raw)) return 0;
	const base = typeof payload.cwd === "string" ? payload.cwd : process.cwd();
	const file = path.resolve(base, raw);
	if (!existsSync(file)) return 0;
	const realFile = realpathSync(file);
	const root = git(path.dirname(realFile), ["rev-parse", "--show-toplevel"]);
	if (!root) return 0;
	const relative = path.relative(realpathSync(root), realFile);
	if (relative.startsWith("..") || path.isAbsolute(relative)) return 0;
	const eslint = path.join(root, "node_modules", ".bin", "eslint");
	if (!existsSync(eslint)) return 0;

	const result = spawnSync(eslint, ["--no-warn-ignored", "--quiet", "--pass-on-unpruned-suppressions", relative], {
		cwd: root,
		encoding: "utf8",
		timeout: ESLINT_TIMEOUT_MS,
		maxBuffer: 8 * 1024 * 1024,
	});
	if (result.status !== 1) return 0; // 0 clean; 2 / null = eslint crash or timeout, never block on that
	const lines = `${result.stdout}${result.stderr}`
		.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "")
		.trimEnd()
		.split("\n");
	const shown = lines.slice(0, MAX_LINES);
	const omitted = lines.length - shown.length;
	process.stderr.write(
		`ESLint errors in ${relative} (fix before continuing):\n${shown.join("\n")}${omitted > 0 ? `\n... ${omitted} more lines` : ""}\n`,
	);
	return 2;
}

try {
	process.exitCode = main();
} catch {
	process.exitCode = 0;
}
