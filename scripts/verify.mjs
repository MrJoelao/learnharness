#!/usr/bin/env node
/**
 * Definition-of-done gate for coding agents: typecheck, lint, generated-file drift,
 * and tests for changed files. Runs every step, then exits 1 if any step failed.
 *
 * Usage: npm run verify [-- --skip=<step>[,<step>]]
 *
 * Output contract (parsed by scripts/hooks/core/stop-gate.mjs, keep stable):
 *   `[verify] start <step>`          before each step runs
 *   `--- <step> ---`                 header (preceded by a blank line) of each failing step's output tail
 *   `verify: FAILED|PASSED: ...`     final summary line
 */
import { spawn } from "node:child_process";
import * as path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const TAIL_LINES = 60;
const STEPS = [
	{ name: "typecheck", script: "typecheck" },
	{ name: "lint", script: "lint" },
	{ name: "generated", script: "check:generated" },
	{ name: "tests", script: "test:changed" },
];
const STEP_NAMES = STEPS.map((step) => step.name);
const SKIP_PREFIX = "--skip=";

function parseSkip(argv) {
	const skipped = new Set();
	for (const arg of argv) {
		if (!arg.startsWith(SKIP_PREFIX)) {
			throw new Error(`unknown argument: ${arg} (supported: --skip=<${STEP_NAMES.join("|")}>[,...])`);
		}
		for (const name of arg.slice(SKIP_PREFIX.length).split(",").map((s) => s.trim()).filter(Boolean)) {
			if (!STEP_NAMES.includes(name)) {
				throw new Error(`unknown step in --skip: ${name} (valid: ${STEP_NAMES.join(", ")})`);
			}
			skipped.add(name);
		}
	}
	return skipped;
}

function stripAnsi(text) {
	return text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
}

function runStep(step) {
	return new Promise((resolve) => {
		const started = performance.now();
		const chunks = [];
		const child = spawn("npm", ["run", step.script], {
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

function printFailureTail(result) {
	const lines = result.output.trimEnd().split("\n");
	const shown = lines.slice(-TAIL_LINES);
	console.log(`\n--- ${result.step.name} ---`);
	if (lines.length > shown.length) {
		console.log(`... (${lines.length - shown.length} earlier lines omitted)`);
	}
	console.log(shown.join("\n"));
}

async function main() {
	let skipped;
	try {
		skipped = parseSkip(process.argv.slice(2));
	} catch (error) {
		console.error(`verify: ${error.message}`);
		return 2;
	}

	const started = performance.now();
	const results = [];
	for (const step of STEPS) {
		if (skipped.has(step.name)) {
			console.log(`- ${step.name} (skipped)`);
			continue;
		}
		console.log(`[verify] start ${step.name}`);
		const result = await runStep(step);
		results.push(result);
		console.log(`${result.ok ? "✓" : "✗"} ${step.name} (${result.seconds.toFixed(1)}s)`);
	}

	const failed = results.filter((result) => !result.ok);
	for (const result of failed) {
		printFailureTail(result);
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
