#!/usr/bin/env node
/**
 * Definition-of-done gate for coding agents: typecheck, lint, generated-file drift,
 * and tests for changed files. Runs every step, then exits 1 if any step failed.
 *
 * Usage: npm run verify [-- --skip=<step>[,<step>]] [--full] [--failures-only]
 *   --full           run the whole `npm test` instead of `test:changed`
 *   --failures-only  per failing step, print only the useful lines (tsc errors, eslint problems,
 *                    failing tests, ...) instead of the raw tail; falls back to the tail when none found
 * One run per checkout at a time: a lock in the git dir (see verify-lock.mjs) makes a second run wait.
 *
 * Output contract (parsed by scripts/hooks/core/stop-gate.mjs, keep stable):
 *   `[verify] start <step>`          before each step runs
 *   `--- <step> ---`                 header (preceded by a blank line) of each failing step's output tail
 *   `verify: FAILED|PASSED: ...`     final summary line
 */
import { spawn } from "node:child_process";
import * as path from "node:path";
import { acquireLock, resolveLockPath } from "./verify-lock.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const TAIL_LINES = 60;
const FAILURE_LINES = 40;
const STEPS = [
	{ name: "typecheck", script: "typecheck" },
	{ name: "lint", script: "lint" },
	{ name: "generated", script: "check:generated" },
	{ name: "ratchet", script: "check:ratchet" },
	{ name: "plugins", script: "check:plugins" },
	{ name: "tests", script: "test:changed", fullScript: "test" },
];
const STEP_NAMES = STEPS.map((step) => step.name);
const SKIP_PREFIX = "--skip=";

function parseArgs(argv) {
	const skipped = new Set();
	const options = { full: false, failuresOnly: false, skipped };
	for (const arg of argv) {
		if (arg === "--full") {
			options.full = true;
			continue;
		}
		if (arg === "--failures-only") {
			options.failuresOnly = true;
			continue;
		}
		if (!arg.startsWith(SKIP_PREFIX)) {
			throw new Error(`unknown argument: ${arg} (supported: --skip=<${STEP_NAMES.join("|")}>[,...], --full, --failures-only)`);
		}
		for (const name of arg.slice(SKIP_PREFIX.length).split(",").map((s) => s.trim()).filter(Boolean)) {
			if (!STEP_NAMES.includes(name)) {
				throw new Error(`unknown step in --skip: ${name} (valid: ${STEP_NAMES.join(", ")})`);
			}
			skipped.add(name);
		}
	}
	return options;
}

function stripAnsi(text) {
	return text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
}

function runStep(step, full) {
	return new Promise((resolve) => {
		const started = performance.now();
		const chunks = [];
		const child = spawn("npm", ["run", full && step.fullScript ? step.fullScript : step.script], {
			cwd: ROOT,
			env: process.env,
			shell: process.platform === "win32",
		});
		child.stdout.on("data", (chunk) => chunks.push(chunk));
		child.stderr.on("data", (chunk) => chunks.push(chunk));
		const finish = (code, error) => {
			const output = stripAnsi(Buffer.concat(chunks).toString("utf8"));
			resolve({
				step,
				ok: !error && code === 0,
				seconds: (performance.now() - started) / 1000,
				output: error ? `${output}\n${error.message}` : output,
			});
		};
		child.on("error", (error) => finish(null, error));
		child.on("close", (code) => finish(code, null));
	});
}

const NPM_NOISE = /^(?:> |npm (?:error|warn|notice)\b)/;
const nonBlank = (lines) => lines.filter((line) => line.trim() !== "");

function extractTsc(lines) {
	return lines.filter((line) => /\(\d+,\d+\): error TS\d+/.test(line));
}

function extractEslint(lines) {
	const out = [];
	let header;
	for (const line of lines) {
		if (/^(?:\/|[A-Za-z]:[\\/])\S/.test(line)) {
			header = line;
		} else if (/^\s+\d+:\d+\s+error\s/.test(line)) {
			if (header !== undefined) out.push(header);
			header = undefined;
			out.push(line);
		} else if (/^✖ \d+ problems?/.test(line)) {
			out.push(line);
		}
	}
	return out;
}

function extractTests(lines) {
	const failingAt = lines.findIndex((line) => /^✖ failing tests:/.test(line));
	if (failingAt >= 0) return nonBlank(lines.slice(failingAt)).filter((line) => !/^\s+at /.test(line));
	const out = [];
	for (let i = 0; i < lines.length; i++) {
		if (/^\s*(?:✖|not ok)\s/.test(lines[i])) out.push(...nonBlank(lines.slice(i, i + 6)));
	}
	return out;
}

function extractPlugins(lines) {
	return lines.filter((line) => /FAIL|error/i.test(line) && !NPM_NOISE.test(line));
}

function extractOwnErrors(lines) {
	return nonBlank(lines).filter((line) => !NPM_NOISE.test(line));
}

const EXTRACTORS = {
	typecheck: extractTsc,
	lint: extractEslint,
	tests: extractTests,
	plugins: extractPlugins,
	generated: extractOwnErrors,
	ratchet: extractOwnErrors,
};

function printFailure(result, failuresOnly) {
	const lines = result.output.trimEnd().split("\n");
	const extracted = failuresOnly ? (EXTRACTORS[result.step.name]?.(lines) ?? []) : [];
	if (extracted.length > 0) {
		console.log(`\n--- ${result.step.name} ---`);
		console.log(extracted.slice(0, FAILURE_LINES).join("\n"));
		if (extracted.length > FAILURE_LINES) console.log(`... (${extracted.length - FAILURE_LINES} more lines omitted)`);
		return;
	}
	const shown = lines.slice(-TAIL_LINES);
	console.log(`\n--- ${result.step.name} ---`);
	if (lines.length > shown.length) {
		console.log(`... (${lines.length - shown.length} earlier lines omitted)`);
	}
	console.log(shown.join("\n"));
}

async function main() {
	let options;
	try {
		options = parseArgs(process.argv.slice(2));
	} catch (error) {
		console.error(`verify: ${error.message}`);
		return 2;
	}
	const { skipped, full, failuresOnly } = options;

	let release;
	try {
		release = await acquireLock(resolveLockPath(ROOT));
	} catch (error) {
		console.error(`verify: ${error.message}`);
		return 2;
	}
	const onSignal = (signal) => {
		release();
		process.exit(signal === "SIGINT" ? 130 : 143);
	};
	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);
	try {
		return await runAll({ skipped, full, failuresOnly });
	} finally {
		release();
	}
}

async function runAll({ skipped, full, failuresOnly }) {
	const started = performance.now();
	const results = [];
	for (const step of STEPS) {
		if (skipped.has(step.name)) {
			console.log(`- ${step.name} (skipped)`);
			continue;
		}
		console.log(`[verify] start ${step.name}`);
		const result = await runStep(step, full);
		results.push(result);
		console.log(`${result.ok ? "✓" : "✗"} ${step.name} (${result.seconds.toFixed(1)}s)`);
	}

	const failed = results.filter((result) => !result.ok);
	for (const result of failed) {
		printFailure(result, failuresOnly);
	}

	const totalSeconds = ((performance.now() - started) / 1000).toFixed(1);
	const skippedNote = skipped.size > 0 ? `; skipped: ${[...skipped].join(", ")}` : "";
	if (failed.length > 0) {
		const passedCount = results.length - failed.length;
		console.log(
			`\nverify: FAILED: ${failed.map((r) => r.step.name).join(", ")} (${passedCount}/${results.length} steps passed in ${totalSeconds}s${skippedNote})`,
		);
		return 1;
	}
	console.log(`\nverify: PASSED: ${results.length}/${results.length} steps passed in ${totalSeconds}s${skippedNote}`);
	return 0;
}

process.exitCode = await main();
