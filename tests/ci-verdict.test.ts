/**
 * scripts/ci/verdict.mjs: status classification, and that its check table matches .github/workflows/ci.yml.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { planCi } from "../scripts/ci/plan.mjs";
import { buildVerdict, CHECKS, renderSummary } from "../scripts/ci/verdict.mjs";

type Plan = Record<string, string>;
const asOutputs = (plan: ReturnType<typeof planCi>): Plan => Object.fromEntries(Object.entries(plan).map(([k, v]) => [k, String(v)]));
const deep = asOutputs(planCi({ eventName: "push" }));
const allJobs = CHECKS.flatMap((check) => check.jobs);
const at = (i: number): string => allJobs[i] ?? "";
const green = (name: string) => ({ name, conclusion: "success", runner_name: "r", steps: [{ conclusion: "success" }] });
const status = (checks: { name: string; status: string }[], name: string) => checks.find((check) => check.name === name)?.status;
const needsOk = Object.fromEntries(["plan", ...CHECKS.map((check) => check.need)].map((n) => [n, { result: "success" }]));

test("everything green passes", () => {
	const { ok, checks } = buildVerdict({ plan: deep, needs: needsOk, jobs: allJobs.map(green) });
	assert.equal(ok, true);
	assert.equal(checks.length, allJobs.length);
	assert.ok(checks.every((check) => check.status === "PASS"));
});

test("a failed leg fails the verdict", () => {
	const jobs = allJobs.map(green);
	jobs[2] = { ...green(at(2)), conclusion: "failure" };
	const { ok, checks } = buildVerdict({ plan: deep, needs: { ...needsOk, "qa-platforms": { result: "failure" } }, jobs });
	assert.equal(ok, false);
	assert.equal(status(checks, at(2)), "FAIL");
});

test("cancelled job with no steps and no runner is BLOCKED, one that ran is NOT_RUN", () => {
	const jobs = allJobs.map(green);
	const qaLeg = CHECKS.find((check) => check.need === "qa-platforms")!.jobs[0]!;
	const standaloneLeg = CHECKS.find((check) => check.need === "standalone")!.jobs[0]!;
	const qaIdx = allJobs.indexOf(qaLeg);
	const standaloneIdx = allJobs.indexOf(standaloneLeg);
	jobs[qaIdx] = { name: qaLeg, conclusion: "cancelled", runner_name: "", steps: [] };
	jobs[standaloneIdx] = { name: standaloneLeg, conclusion: "cancelled", runner_name: "r", steps: [{ conclusion: "success" }, { conclusion: "cancelled" }] };
	const { ok, checks } = buildVerdict({ plan: deep, needs: { ...needsOk, "qa-platforms": { result: "cancelled" }, standalone: { result: "cancelled" } }, jobs });
	assert.equal(ok, false);
	assert.equal(status(checks, qaLeg), "BLOCKED");
	assert.equal(status(checks, standaloneLeg), "NOT_RUN");
});

test("a required job skipped because a dependency failed is NOT_RUN", () => {
	const needs = { ...needsOk, plan: { result: "failure" } };
	const { ok, checks } = buildVerdict({ plan: {}, needs, jobs: [] });
	assert.equal(ok, false);
	assert.ok(checks.every((check) => check.status === "NOT_RUN"));
	const skipped = buildVerdict({ plan: deep, needs: { ...needsOk, quality: { result: "skipped" } }, jobs: [] });
	assert.equal(status(skipped.checks, at(0)), "NOT_RUN");
});

test("a failed needs result is never PASS, even when every API row looks successful", () => {
	for (const result of ["failure", "cancelled", "skipped"]) {
		const { ok, checks } = buildVerdict({ plan: deep, needs: { ...needsOk, standalone: { result } }, jobs: allJobs.map(green) });
		assert.equal(ok, false, result);
		for (const name of CHECKS.find((check) => check.need === "standalone")?.jobs ?? []) assert.notEqual(status(checks, name), "PASS", `${result} ${name}`);
	}
});

test("per-leg rows still tell which matrix leg failed", () => {
	const jobs = allJobs.map(green);
	jobs[2] = { ...green(at(2)), conclusion: "failure" };
	const { checks } = buildVerdict({ plan: deep, needs: { ...needsOk, "qa-platforms": { result: "failure" } }, jobs });
	assert.equal(status(checks, at(2)), "FAIL");
	assert.equal(status(checks, at(1)), "PASS");
});

test("a missing or malformed planner flag is treated as required", () => {
	for (const value of [undefined, "", "yes"]) {
		const plan: Plan = { ...deep };
		if (value === undefined) delete plan.run_standalone; else plan.run_standalone = value;
		const { ok, checks } = buildVerdict({ plan, needs: { ...needsOk, standalone: { result: "skipped" } }, jobs: [] });
		assert.equal(ok, false, String(value));
		assert.equal(status(checks, "Standalone (windows-x64)"), "NOT_RUN");
	}
	const empty = buildVerdict({ plan: {}, needs: needsOk, jobs: allJobs.map(green) });
	assert.equal(empty.ok, true);
	assert.ok(empty.checks.every((check) => check.status === "PASS"));
});

test("without the jobs API, job results decide", () => {
	const { ok, checks } = buildVerdict({ plan: deep, needs: { ...needsOk, standalone: { result: "failure" } }, jobs: [] });
	assert.equal(ok, false);
	assert.equal(status(checks, "Standalone (windows-x64)"), "FAIL");
	assert.equal(status(checks, "QA (linux-x64, a11y)"), "PASS");
});

test("skipped checks carry the rule that skipped them and do not fail the run", () => {
	const fast = asOutputs(planCi({ eventName: "pull_request", draft: true, files: ["src/a.ts"] }));
	const result = buildVerdict({ plan: fast, needs: { plan: { result: "success" }, quality: { result: "success" } }, jobs: [] });
	assert.equal(result.ok, true);
	assert.equal(result.checks.find((check) => check.name.startsWith("QA"))?.reason, "tier=fast");

	const docs = asOutputs(planCi({ eventName: "pull_request", files: ["docs/a.md"] }));
	const docsResult = buildVerdict({ plan: docs, needs: { plan: { result: "success" }, quality: { result: "success" } }, jobs: [] });
	assert.equal(docsResult.ok, true);
	assert.equal(docsResult.checks.find((check) => check.name.startsWith("QA"))?.reason, "docs-only");
	assert.equal(docsResult.checks[0]?.reason, "tests skipped (docs-only)");

	assert.match(renderSummary(docsResult.checks, docs), /\| SKIPPED \| docs-only \|/);
});

test("called runs match job names prefixed with the caller job", () => {
	const jobs = allJobs.map((name) => green(`ci / ${name}`));
	assert.equal(buildVerdict({ plan: deep, needs: needsOk, jobs }).ok, true);
});

test("a reused push marks the heavy checks REUSED and recomputes only the ratchet", () => {
	const reused = { ...deep, reused: "true", reused_from: "https://github.com/o/r/actions/runs/1/attempts/2", reuse_reason: "ctx, verdict job success" };
	const reusedNeeds = { ...needsOk, "qa-platforms": { result: "skipped" }, "qa-macos": { result: "skipped" }, standalone: { result: "skipped" }, "windows-scripts": { result: "skipped" } };
	const result = buildVerdict({ plan: reused, needs: reusedNeeds, jobs: [green(at(0))] });
	assert.equal(result.ok, true);
	assert.equal(status(result.checks, at(0)), "REUSED");
	assert.equal(status(result.checks, "Ratchet and plugins (recomputed on this push)"), "PASS");
	for (const name of allJobs.slice(1)) assert.equal(status(result.checks, name), "REUSED");
	assert.match(result.checks[2]?.reason ?? "", /runs\/1\/attempts\/2/);

	const failed = buildVerdict({ plan: reused, needs: { ...reusedNeeds, quality: { result: "failure" } }, jobs: [] });
	assert.equal(failed.ok, false);
	assert.equal(status(failed.checks, "Ratchet and plugins (recomputed on this push)"), "FAIL");
});

test("CLI writes the verdict JSON and exits non-zero on failure", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-verdict-"));
	const file = path.join(dir, "v.json");
	const needs = { plan: { result: "success", outputs: deep }, quality: { result: "failure", outputs: { ratchet_base: "origin/dev" } }, "qa-platforms": { result: "success" }, "qa-macos": { result: "success" }, standalone: { result: "success" }, "windows-scripts": { result: "success" } };
	const run = () => execFileSync("node", ["scripts/ci/verdict.mjs"], {
		env: { ...process.env, NEEDS_JSON: JSON.stringify(needs), SHA: "abc", VERDICT_FILE: file, GITHUB_RUN_ID: "7", GITHUB_RUN_ATTEMPT: "2" },
		stdio: "pipe",
	});
	assert.throws(run, (error: { status: number }) => error.status === 1);
	const verdict = JSON.parse(fs.readFileSync(file, "utf8"));
	assert.deepEqual(Object.keys(verdict), ["sha", "tier", "change_class", "reused_from", "workflow_sha", "ratchet_base", "checks", "run_id", "run_attempt"]);
	assert.equal(verdict.ratchet_base, "origin/dev");
	assert.equal(verdict.tier, "deep");
	assert.match(verdict.workflow_sha, /^[0-9a-f]{40}$/);
	assert.equal(verdict.checks[0].status, "FAIL");
	fs.rmSync(dir, { recursive: true });
});

test("check table matches the workflow", () => {
	const yml = fs.readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
	const qaBlock = yml.match(/^  qa-platforms:[\s\S]*?^  qa-macos:/m)?.[0] ?? "";
	const qaJobs = [...qaBlock.matchAll(/^\s+- os: \S+\n\s+label: (\S+)(?:\n\s+e2e_scale: \S+)?(?:\n\s+shard: (\S+))?/gm)]
		.map((m) => (m[2] ? `QA (${m[1]}, ${m[2]})` : `QA (${m[1]})`));
	const qaMacos = yml.match(/^  qa-macos:\n {4}name: (QA \(macos-arm64\))$/m)?.slice(1) ?? [];
	const platforms = [...yml.matchAll(/^\s+platform: (\S+)$/gm)].map((m) => m[1]);
	const expected = [
		...yml.match(/^ {4}name: (Verify \(typecheck.*\))$/m)!.slice(1),
		...qaJobs,
		...qaMacos,
		...platforms.map((platform) => `Standalone (${platform})`),
		...yml.match(/^ {4}name: (Verify scripts on Windows)$/m)!.slice(1),
	];
	assert.deepEqual([...allJobs].sort(), expected.sort());
	for (const check of CHECKS) assert.match(yml, new RegExp(`^  ${check.need}:$`, "m"));
});
