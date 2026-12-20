import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { dayRange, osOf, queueSeconds, jobMinutes, summarize } from "../scripts/actions-usage.mjs";

const run = (over: Record<string, unknown>) => ({
	id: 1,
	name: "CI",
	event: "push",
	status: "completed",
	conclusion: "success",
	head_sha: "aaaaaaa1",
	head_branch: "main",
	created_at: "2026-12-01T10:00:00Z",
	...over,
});

const job = (over: Record<string, unknown>) => ({
	id: 100,
	run_id: 1,
	name: "build",
	labels: ["ubuntu-latest"],
	status: "completed",
	conclusion: "success",
	created_at: "2026-12-01T10:00:00Z",
	started_at: "2026-12-01T10:01:30Z",
	completed_at: "2026-12-01T10:11:30Z",
	steps: [{ name: "x" }],
	...over,
});

const runs = [
	run({ id: 1, conclusion: "success", created_at: "2026-12-01T10:00:00Z" }),
	run({ id: 2, conclusion: "failure", created_at: "2026-12-01T12:00:00Z" }),
	run({ id: 3, name: "CI", event: "pull_request", head_sha: "bbbbbbb2", head_branch: "feat", conclusion: "cancelled", created_at: "2026-12-02T09:00:00Z" }),
	run({ id: 4, name: "Release", event: "workflow_dispatch", head_sha: "ccccccc3", head_branch: "main", conclusion: "success", created_at: "2026-12-04T08:00:00Z" }),
];

const jobs = [
	job({ id: 10, run_id: 1 }),
	job({ id: 20, run_id: 2, name: "test", labels: ["windows-latest"], started_at: null, completed_at: null, conclusion: null, status: "queued", steps: [] }),
	job({ id: 30, run_id: 3, name: "lint", conclusion: "cancelled", started_at: null, completed_at: "2026-12-02T09:00:05Z", steps: [] }),
	job({ id: 40, run_id: 4, name: "package", labels: ["macos-14"], created_at: "2026-12-04T08:00:00Z", started_at: "2026-12-04T08:00:10Z", completed_at: "2026-12-04T08:05:10Z" }),
	job({ id: 50, run_id: 4, name: "custom", labels: ["self-hosted", "linux"], created_at: null, started_at: "2026-12-04T08:00:00Z", completed_at: "2026-12-04T08:02:00Z" }),
	job({ id: 60, run_id: 4, name: "half", labels: ["self-hosted"], created_at: null, started_at: "2026-12-04T08:00:00Z", completed_at: null, conclusion: null }),
];

describe("actions-usage aggregation", () => {
	const summary = summarize({ runs, jobs, since: "2026-12-01", until: "2026-12-04" });

	it("counts runs per day and reports the empty days inside the window as gaps", () => {
		assert.deepEqual(summary.runsPerDay, { "2026-12-01": 2, "2026-12-02": 1, "2026-12-04": 1 });
		assert.deepEqual(summary.gaps, ["2026-12-03"]);
	});

	it("groups runs per workflow, event and conclusion", () => {
		assert.deepEqual(summary.perEvent, { push: 2, pull_request: 1, workflow_dispatch: 1 });
		assert.deepEqual(summary.perConclusion, { success: 2, failure: 1, cancelled: 1 });
		assert.deepEqual(summary.perWorkflow.CI, { runs: 3, success: 1, failure: 1, cancelled: 1, skipped: 0, failureRate: 50 });
		assert.equal(summary.perWorkflow.Release?.failureRate, 0);
	});

	it("reports the same head_sha run more than once by the same workflow as a duplicate", () => {
		assert.equal(summary.duplicateShas.length, 1);
		const [dup] = summary.duplicateShas;
		assert.ok(dup);
		assert.equal(dup.workflow, "CI");
		assert.equal(dup.sha, "aaaaaaa1");
		assert.deepEqual(dup.runIds, [1, 2]);
	});

	it("splits runner-minutes by OS and job name, ignoring jobs with null timestamps", () => {
		assert.equal(summary.jobs.count, 6);
		assert.equal(summary.jobs.unstarted, 2);
		assert.deepEqual(summary.jobs.perOs.ubuntu, { jobs: 2, minutes: 10 });
		assert.deepEqual(summary.jobs.perOs.macos, { jobs: 1, minutes: 5 });
		assert.deepEqual(summary.jobs.perOs.windows, { jobs: 1, minutes: 0 });
		assert.deepEqual(summary.jobs.perOs.other, { jobs: 2, minutes: 2 });
		assert.equal(summary.jobs.perName.build?.minutes, 10);
		assert.equal(summary.jobs.runnerMinutes, 17);
	});

	it("computes queue time only for jobs that have both created_at and started_at", () => {
		assert.deepEqual(summary.queueSeconds, { n: 2, median: 50, p90: 90, max: 90 });
	});

	it("counts cancelled jobs with no steps as infra signal", () => {
		assert.equal(summary.noStepCancelledJobs, 1);
	});
});

describe("actions-usage primitives", () => {
	it("maps runner labels to an OS and falls back to other", () => {
		assert.equal(osOf(job({ labels: ["macos-latest"] }) as never), "macos");
		assert.equal(osOf(job({ labels: ["Windows-2022"] }) as never), "windows");
		assert.equal(osOf(job({ labels: ["self-hosted"] }) as never), "other");
		assert.equal(osOf(job({ labels: undefined }) as never), "other");
	});

	it("returns null for durations and queue times when a timestamp is missing", () => {
		assert.equal(jobMinutes(job({ completed_at: null }) as never), null);
		assert.equal(queueSeconds(job({ started_at: null }) as never), null);
		assert.equal(jobMinutes(job({}) as never), 10);
	});

	it("lists every UTC day in an inclusive range", () => {
		assert.deepEqual(dayRange("2026-12-30", "2027-01-01"), ["2026-12-30", "2026-12-31", "2027-01-01"]);
	});

	it("handles an empty window without throwing", () => {
		const empty = summarize({ runs: [], jobs: [], since: "2026-12-01", until: "2026-12-02" });
		assert.equal(empty.analyzedRuns, 0);
		assert.deepEqual(empty.gaps, ["2026-12-01", "2026-12-02"]);
		assert.deepEqual(empty.queueSeconds, { n: 0, median: null, p90: null, max: null });
		assert.equal(empty.jobs.runnerMinutes, 0);
	});
});
