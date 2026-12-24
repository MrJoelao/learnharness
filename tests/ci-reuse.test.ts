/**
 * scripts/ci/reuse.mjs: when a push may reuse the release run's CI result.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import test from "node:test";
import { attestContext, evaluateReuse, parseRunUrl, reuseEligible } from "../scripts/ci/reuse.mjs";

const repo = "MrJoelao/learnharness";
const blob = "a".repeat(40);
const url = `https://github.com/${repo}/actions/runs/49818209915/attempts/4`;
const sha = "c".repeat(40);
const expected = { blob, tier: "deep", repo, sha };
const status = (over = {}) => ({ context: attestContext("deep", blob), state: "success", creator: { login: "github-actions[bot]" }, target_url: url, created_at: "2026-12-16T10:00:00Z", ...over });
const run = { path: ".github/workflows/prepare-release.yml", repository: { full_name: repo } };
const jobs = [
	{ name: "Build release commit", conclusion: "success" },
	{ name: "CI on the release commit / CI verdict", conclusion: "success" },
];
const verdict = { sha, tier: "deep", workflow_sha: blob, run_id: "49818209915", run_attempt: "4", checks: [{ status: "PASS" }, { status: "SKIPPED" }, { status: "REUSED" }] };
const check = (over: Record<string, unknown> = {}) => evaluateReuse({ statuses: [status()], run, jobs, verdict, expected, ...over } as Parameters<typeof evaluateReuse>[0]);

test("a complete attestation is reused and points at the run attempt", () => {
	const result = check();
	assert.equal(result.reuse, true);
	assert.equal(result.from, url);
});

test("every missing or mismatched condition prevents reuse", () => {
	const cases: [string, Record<string, unknown>][] = [
		["no status", { statuses: [] }],
		["other ci.yml blob", { expected: { ...expected, blob: "b".repeat(40) } }],
		["other tier", { statuses: [status({ context: attestContext("standard", blob) })] }],
		["pending state", { statuses: [status({ state: "pending" })] }],
		["forged creator", { statuses: [status({ creator: { login: "someone" } })] }],
		["no creator", { statuses: [status({ creator: null })] }],
		["foreign repository url", { statuses: [status({ target_url: url.replace(repo, "evil/repo") })] }],
		["not an attempt url", { statuses: [status({ target_url: "https://example.com/x" })] }],
		["run missing", { run: null }],
		["other workflow", { run: { ...run, path: ".github/workflows/ci.yml" } }],
		["run in another repo", { run: { ...run, repository: { full_name: "evil/repo" } } }],
		["jobs unavailable", { jobs: null }],
		["no verdict job", { jobs: [jobs[0]] }],
		["verdict failed", { jobs: [{ name: "CI on the release commit / CI verdict", conclusion: "failure" }] }],
		["verdict unfinished", { jobs: [{ name: "x / CI verdict", conclusion: null }] }],
		["no artifact", { verdict: null }],
		["artifact for another sha", { verdict: { ...verdict, sha: "d".repeat(40) } }],
		["artifact not deep", { verdict: { ...verdict, tier: "standard" } }],
		["artifact ran another ci.yml", { verdict: { ...verdict, workflow_sha: "b".repeat(40) } }],
		["artifact from another attempt", { verdict: { ...verdict, run_attempt: "3" } }],
		["artifact from another run", { verdict: { ...verdict, run_id: "1" } }],
		["artifact without checks", { verdict: { ...verdict, checks: [] } }],
		["artifact with FAIL", { verdict: { ...verdict, checks: [{ status: "PASS" }, { status: "FAIL" }] } }],
		["artifact with NOT_RUN", { verdict: { ...verdict, checks: [{ status: "NOT_RUN" }] } }],
		["artifact with BLOCKED", { verdict: { ...verdict, checks: [{ status: "BLOCKED" }] } }],
		["artifact with a row without status", { verdict: { ...verdict, checks: [{}] } }],
	];
	for (const [label, over] of cases) assert.equal(check(over).reuse, false, label);
});

test("the newest status of the context decides", () => {
	const older = status({ created_at: "2026-12-16T09:00:00Z" });
	const newerFailure = status({ state: "failure", created_at: "2026-12-16T11:00:00Z" });
	assert.equal(check({ statuses: [older, newerFailure] }).reuse, false);
	assert.equal(check({ statuses: [newerFailure, status({ created_at: "2026-12-16T12:00:00Z" })] }).reuse, true);
});

test("only a deep push to main or dev outside a called run is eligible", () => {
	const base = { eventName: "push", refName: "main", tier: "deep", callRef: "" };
	assert.equal(reuseEligible(base).reuse, true);
	assert.equal(reuseEligible({ ...base, refName: "dev" }).reuse, true);
	for (const over of [{ eventName: "pull_request" }, { eventName: "workflow_dispatch" }, { eventName: "workflow_call", callRef: "abc" }, { callRef: "abc" }, { refName: "feature" }, { tier: "standard" }]) {
		assert.equal(reuseEligible({ ...base, ...over }).reuse, false, JSON.stringify(over));
	}
});

test("parseRunUrl accepts only attempt URLs of this repository", () => {
	assert.deepEqual(parseRunUrl(url, repo), { runId: "49818209915", attempt: "4", url });
	assert.equal(parseRunUrl(`${url}/x`, repo), null);
	assert.equal(parseRunUrl(null, repo), null);
});

test("the workflows agree on the attestation context and job naming", () => {
	const read = (name: string) => fs.readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");
	const release = read("prepare-release.yml");
	assert.match(release, /learnharness\/ci-attested\/\$TIER\/\$blob/);
	assert.match(release, /^ {4}name: CI on the release commit$/m);
	assert.match(read("ci.yml"), /^ {4}name: CI verdict$/m);
	assert.match(release, /needs: \[prepare, ci, attest\]/);
});
