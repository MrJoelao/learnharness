#!/usr/bin/env node
/**
 * CI verdict: one row per check with PASS | FAIL | SKIPPED | NOT_RUN | BLOCKED (REUSED for a result carried over from the release run).
 * Pure `buildVerdict` plus a thin CLI that reads the workflow's `needs` context and the run's job list.
 * Statuses and exit rules: docs/ci.md.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { pathToFileURL } from "node:url";

export const STATUSES = /** @type {const} */ (["PASS", "FAIL", "SKIPPED", "NOT_RUN", "BLOCKED", "REUSED"]);
/** @typedef {typeof STATUSES[number]} Status */
/** @typedef {{ name: string, status: Status, reason: string }} Check */
/** @typedef {{ name: string, status?: string, conclusion: string | null, runner_name?: string | null, steps?: { conclusion: string | null }[] }} ApiJob */
/** @typedef {Record<string, { result: string, outputs?: Record<string, string> }>} Needs */

/**
 * The checks of ci.yml. `job` is the job display name (matrix legs one by one); tests/ci-verdict.test.ts
 * keeps this table and the workflow in step.
 */
export const CHECKS = [
	{ name: "quality", need: "quality", flag: "run_quality", jobs: ["Verify (typecheck, lint, generated, ratchet, plugins, tests)"] },
	{
		name: "qa-platforms",
		need: "qa-platforms",
		flag: "run_qa",
		jobs: [
			"QA (linux-x64, a11y)",
			"QA (linux-x64, chat)",
			"QA (linux-x64, flows)",
		],
	},
	{ name: "qa-macos", need: "qa-macos", flag: "run_qa_macos", jobs: ["QA (macos-arm64)"] },
	{ name: "standalone", need: "standalone", flag: "run_standalone", jobs: ["Standalone (mac-arm64)", "Standalone (windows-x64)", "Standalone (linux-x64)"] },
	{ name: "windows-scripts", need: "windows-scripts", flag: "run_windows", jobs: ["Verify scripts on Windows"] },
];

/** @param {ApiJob[]} jobs @param {string} name */
const findJob = (jobs, name) => jobs.find((job) => job.name === name || job.name.endsWith(` / ${name}`));

/** A cancelled job that never ran a step and never got a runner: GitHub could not provide a hosted runner. */
function neverStarted(/** @type {ApiJob} */ job) {
	const steps = job.steps ?? [];
	return !job.runner_name && steps.every((step) => step.conclusion === null || step.conclusion === "skipped");
}

/** @param {string} result a GitHub job result or conclusion @param {ApiJob | undefined} job */
function statusOf(result, job) {
	if (result === "success") return /** @type {const} */ (["PASS", ""]);
	if (result === "failure" || result === "timed_out") return /** @type {const} */ (["FAIL", result === "timed_out" ? "timed out" : ""]);
	if (result === "cancelled" && job && neverStarted(job)) return /** @type {const} */ (["BLOCKED", "no runner acquired, no step ran"]);
	return /** @type {const} */ (["NOT_RUN", result === "cancelled" ? "cancelled" : "dependency failed or was skipped"]);
}

/**
 * The `needs` result is authoritative: a job that succeeded there is PASS whatever the API rows say, and
 * anything else never ends up PASS. The API rows only refine a non-success: BLOCKED, and which matrix legs failed.
 * @param {string} result needs.<job>.result @param {(ApiJob | undefined)[]} legs one per leg
 * @returns {(readonly [Status, string])[]}
 */
function legStatuses(result, legs) {
	if (result === "success") return legs.map(() => ["PASS", ""]);
	const refined = legs.map((job) => statusOf(job?.conclusion ?? result, job));
	return refined.every(([status]) => status === "PASS") ? legs.map(() => statusOf(result, undefined)) : refined;
}

/**
 * @param {{ plan: Record<string, string>, needs: Needs, jobs?: ApiJob[] }} input
 * @returns {{ checks: Check[], ok: boolean }}
 */
export function buildVerdict({ plan, needs, jobs = [] }) {
	/** @type {Check[]} */
	const checks = [];
	const planned = needs.plan?.result === "success";
	for (const check of CHECKS) {
		if (!planned) {
			for (const job of check.jobs) checks.push({ name: job, status: "NOT_RUN", reason: "plan did not succeed" });
			continue;
		}
		// Only an explicit "false" skips a check: a missing or malformed flag means required.
		if (plan[check.flag] === "false") {
			const reason = plan.change_class === "docs" ? "docs-only" : `tier=${plan.tier}`;
			for (const job of check.jobs) checks.push({ name: job, status: "SKIPPED", reason });
			continue;
		}
		const result = needs[check.need]?.result ?? "skipped";
		if (plan.reused === "true") {
			const reused = `${plan.reuse_reason}; ${plan.reused_from}`;
			for (const name of check.jobs) checks.push({ name, status: "REUSED", reason: check.name === "quality" ? `all but the ratchet and plugins: ${reused}` : reused });
			if (check.name === "quality") {
				const [[status, reason] = /** @type {const} */ (["NOT_RUN", ""])] = legStatuses(result, [findJob(jobs, check.jobs[0] ?? "")]);
				checks.push({ name: "Ratchet and plugins (recomputed on this push)", status, reason });
			}
			continue;
		}
		const note = check.name === "quality" && plan.verify_args ? "tests skipped (docs-only)" : "";
		const statuses = legStatuses(result, check.jobs.map((name) => findJob(jobs, name)));
		check.jobs.forEach((name, i) => {
			const [status, reason] = statuses[i] ?? ["NOT_RUN", ""];
			checks.push({ name, status, reason: reason || (status === "PASS" ? note : "") });
		});
	}
	const ok = checks.every((check) => check.status === "PASS" || check.status === "SKIPPED" || check.status === "REUSED");
	return { checks, ok };
}

/** @param {Check[]} checks @param {Record<string, string>} plan */
export function renderSummary(checks, plan) {
	const rows = checks.map((check) => `| ${check.name} | ${check.status} | ${check.reason} |`);
	const head = `tier: **${plan.tier}**, change class: **${plan.change_class}**`;
	return ["## CI verdict", "", head, "", "| Check | Status | Reason |", "| --- | --- | --- |", ...rows, ""].join("\n");
}

async function listJobs() {
	const { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: runId, GH_TOKEN: token, GITHUB_API_URL: api = "https://api.github.com" } = process.env;
	if (!repo || !runId || !token) return [];
	try {
		/** @type {ApiJob[]} */
		const jobs = [];
		for (let page = 1; page < 10; page++) {
			const response = await fetch(`${api}/repos/${repo}/actions/runs/${runId}/jobs?per_page=100&filter=latest&page=${page}`, {
				headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
			});
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const body = await response.json();
			jobs.push(...body.jobs);
			if (body.jobs.length < 100) break;
		}
		return jobs;
	} catch (error) {
		console.log(`::warning::could not read the run's jobs, using job results only: ${/** @type {Error} */ (error).message}`);
		return [];
	}
}

/**
 * Blob sha of the ci.yml this run executed. A called run executes the caller's commit (github.workflow_sha), not
 * the checked-out ref, so it is read from the API at that commit; empty when it cannot be read.
 */
async function workflowBlob() {
	const { GITHUB_REPOSITORY: repo, WORKFLOW_SHA: ref, GH_TOKEN: token, GITHUB_API_URL: api = "https://api.github.com" } = process.env;
	if (!ref) return execFileSync("git", ["hash-object", ".github/workflows/ci.yml"], { encoding: "utf8" }).trim();
	try {
		const response = await fetch(`${api}/repos/${repo}/contents/.github/workflows/ci.yml?ref=${ref}`, {
			headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
		});
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		return String((await response.json()).sha ?? "");
	} catch (error) {
		console.log(`::warning::could not read ci.yml at the workflow commit: ${/** @type {Error} */ (error).message}`);
		return "";
	}
}

async function main() {
	const env = process.env;
	/** @type {Needs} */
	const needs = JSON.parse(env.NEEDS_JSON || "{}");
	const plan = needs.plan?.outputs ?? {};
	const { checks, ok } = buildVerdict({ plan, needs, jobs: await listJobs() });
	const summary = renderSummary(checks, plan);
	console.log(summary);
	if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
	const sha = env.SHA ?? "";
	const workflowSha = await workflowBlob();
	const out = env.VERDICT_FILE ?? "ci-verdict.json";
	fs.writeFileSync(out, `${JSON.stringify({
		sha, tier: plan.tier ?? "", change_class: plan.change_class ?? "", reused_from: plan.reused === "true" ? plan.reused_from ?? "" : "", workflow_sha: workflowSha,
		ratchet_base: needs.quality?.outputs?.ratchet_base ?? "", checks, run_id: env.GITHUB_RUN_ID ?? "", run_attempt: env.GITHUB_RUN_ATTEMPT ?? "",
	}, null, 2)}\n`);
	process.exit(ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
