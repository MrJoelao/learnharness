#!/usr/bin/env node
/**
 * Local QA tiers, aligned with CI (.github/workflows/ci.yml). Runs each step in order, stops at the
 * first failure and prints a PASS/FAIL/NOT_RUN summary.
 *
 * Usage: node scripts/qa.mjs <fast|verify|deep> [--list]
 *   fast    verify without tests, then test:changed (falls back to the full suite when unsure). Run before every push.
 *   verify  CI standard tier: setup, verify --full, build, UI tooling tests, e2e. Run before marking a PR ready.
 *   deep    verify + the standalone smokes of CI's `standalone` job. Run for high-risk changes.
 *   --list  print the plan and the CI-only checks without running anything.
 * Exit codes: 0 all steps passed, 1 a step failed, 2 bad argument.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..");
const NODE = process.execPath;
const node = (name, script, args = [], env = {}) => ({ name, cmd: NODE, args: [script, ...args], env });
const npm = (name, script, env = {}) => ({ name, cmd: process.platform === "win32" ? "npm.cmd" : "npm", args: ["run", script], env });

function uiToolingTests() {
	return fs.readdirSync(path.join(ROOT, "tests")).filter((f) => /^ui-.*\.test\.ts$/.test(f)).sort().map((f) => `tests/${f}`);
}

const FAST = [node("verify (no tests)", "scripts/verify.mjs", ["--skip=tests"]), node("test:changed", "scripts/test-changed.mjs")];

const STANDARD = [
	npm("plugins:setup", "plugins:setup"),
	npm("ui:browser:setup", "ui:browser:setup"),
	npm("ui:doctor", "ui:doctor"),
	node("verify --full", "scripts/verify.mjs", ["--full"]),
	{ ...npm("build", "build"), env: { NODE_OPTIONS: "--max-old-space-size=4096" } },
	node("UI tooling unit tests", "scripts/run-tests.mjs", [...uiToolingTests(), "tests/provider-test-provider.test.ts"]),
	npm("test:e2e", "test:e2e"),
];

const STANDALONE = [
	{
		name: "native renderer tests",
		cmd: "npx",
		args: ["electron", "--import", "tsx", "--test", "tests/pdf-native-render.test.ts", "tests/pdf-ops.test.ts", "tests/svg-native-render.test.ts", "tests/browser-service.test.ts"],
		env: { NODE_ENV: "test", ELECTRON_RUN_AS_NODE: "1" },
	},
	node("smoke-provider-runtime", "scripts/smoke-provider-runtime.mjs"),
	node("build-server", "scripts/build-server.mjs"),
	node("smoke-server --electron", "scripts/smoke-server.mjs", ["--electron"]),
];

export const TIERS = { fast: FAST, verify: STANDARD, deep: [...STANDARD, ...STANDALONE] };

const NOT_RUN_LOCALLY = {
	fast: ["full unit suite when only some tests match (CI runs everything)", "build, e2e, standalone smokes (use qa:verify / qa:deep)"],
	verify: ["lifecycle smoke (jq/curl shell step in CI qa-platforms)", "skill tests (python3 -m unittest discover -s tests/skills; CI linux only)", "macOS arm64 matrix leg (e2e_scale 2)", "Windows scripts job"],
	deep: ["lifecycle smoke (jq/curl shell step in CI qa-platforms)", "skill tests (python3 -m unittest discover -s tests/skills; CI linux only)", "macOS arm64 matrix leg (e2e_scale 2)", "Windows scripts and Windows standalone legs", "other architectures", "installer packaging (electron-builder)"],
};

function main(argv) {
	const tier = argv.find((a) => !a.startsWith("--"));
	const list = argv.includes("--list");
	if (!tier || !(tier in TIERS) || argv.some((a) => a.startsWith("--") && a !== "--list")) {
		console.error("usage: node scripts/qa.mjs <fast|verify|deep> [--list]");
		return 2;
	}
	const steps = TIERS[tier];
	if (list) {
		console.log(`qa:${tier} plan`);
		for (const s of steps) console.log(`  RUN      ${s.name}: ${[path.basename(s.cmd), ...s.args].join(" ")}`);
		for (const n of NOT_RUN_LOCALLY[tier]) console.log(`  NOT_RUN  ${n}`);
		return 0;
	}
	const results = [];
	let failed = false;
	for (const step of steps) {
		if (failed) {
			results.push({ name: step.name, status: "NOT_RUN", note: "skipped after failure" });
			continue;
		}
		console.log(`\n[qa:${tier}] ${step.name}`);
		const started = Date.now();
		const r = spawnSync(step.cmd, step.args, { cwd: ROOT, stdio: "inherit", env: { ...process.env, ...step.env } });
		const ok = r.status === 0;
		failed = !ok;
		results.push({ name: step.name, status: ok ? "PASS" : "FAIL", note: `${Math.round((Date.now() - started) / 1000)}s${ok ? "" : ` exit ${r.status ?? r.signal ?? r.error?.message}`}` });
	}
	for (const n of NOT_RUN_LOCALLY[tier]) results.push({ name: n, status: "NOT_RUN", note: "CI only" });
	console.log(`\nqa:${tier} summary`);
	for (const r of results) console.log(`  ${r.status.padEnd(8)} ${r.name} (${r.note})`);
	console.log(failed ? `qa:${tier}: FAILED` : `qa:${tier}: PASSED`);
	return failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
