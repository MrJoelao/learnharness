/**
 * Agent-agnostic single-file ESLint check. No stdin/stdout/exit: adapters own the protocol.
 * Never throws: any internal failure yields `skip`.
 */
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import * as path from "node:path";

const LINTABLE = /\.(?:ts|tsx|js|mjs|jsx)$/;
const MAX_LINES = 40;
const ESLINT_TIMEOUT_MS = 30_000;

const SKIP = { status: "skip", message: "" };

function git(cwd, args) {
	const result = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 5000 });
	return result.status === 0 ? result.stdout.trim() : null;
}

/**
 * @param {{ filePath: string, cwd: string }} input
 * @returns {{ status: "ok" | "skip" | "errors", message: string }}
 */
export function lintFile({ filePath, cwd }) {
	try {
		return lintFileUnsafe({ filePath, cwd });
	} catch {
		return SKIP;
	}
}

function lintFileUnsafe({ filePath, cwd }) {
	if (typeof filePath !== "string" || !LINTABLE.test(filePath)) return SKIP;
	const file = path.resolve(cwd, filePath);
	if (!existsSync(file)) return SKIP;
	const realFile = realpathSync(file);
	const root = git(path.dirname(realFile), ["rev-parse", "--show-toplevel"]);
	if (!root) return SKIP;
	const relative = path.relative(realpathSync(root), realFile);
	if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return SKIP;
	// Run eslint.js through node: node_modules/.bin/eslint is a POSIX shim that spawnSync cannot run on Windows.
	const eslint = path.join(root, "node_modules", "eslint", "bin", "eslint.js");
	if (!existsSync(eslint)) return SKIP;

	const result = spawnSync(process.execPath, [eslint, "--no-warn-ignored", "--quiet", "--pass-on-unpruned-suppressions", relative], {
		cwd: root,
		encoding: "utf8",
		timeout: ESLINT_TIMEOUT_MS,
		maxBuffer: 8 * 1024 * 1024,
	});
	if (result.status === 0) return { status: "ok", message: "" };
	if (result.status !== 1) return SKIP; // 2 / null = eslint crash or timeout, never block on that
	const lines = `${result.stdout}${result.stderr}`
		.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "")
		.trimEnd()
		.split("\n");
	const shown = lines.slice(0, MAX_LINES);
	const omitted = lines.length - shown.length;
	return {
		status: "errors",
		message: `ESLint errors in ${relative} (fix before continuing):\n${shown.join("\n")}${omitted > 0 ? `\n... ${omitted} more lines` : ""}\n`,
	};
}
