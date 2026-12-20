#!/usr/bin/env node
/**
 * Release dedup: decides whether a push to main or dev may reuse the CI result of the release run
 * (prepare-release.yml) that already verified the identical commit. Pure `evaluateReuse` plus a thin
 * CLI that reads the commit statuses, the attesting run and its jobs. Any doubt means no reuse.
 * Rules: docs/ci.md, "Release dedup".
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

export const ATTEST_PREFIX = "learnharness/ci-attested";
export const ATTESTER = "github-actions[bot]";
export const ATTESTING_WORKFLOW = ".github/workflows/prepare-release.yml";
/** Name of ci.yml's final job as listed in the caller's run: "<caller job name> / <job name>". */
export const VERDICT_JOB = "CI verdict";
export const VERDICT_ARTIFACT = "ci-verdict";
const BAD_STATUSES = ["FAIL", "NOT_RUN", "BLOCKED"];

/** @param {string} tier @param {string} blob */
export const attestContext = (tier, blob) => `${ATTEST_PREFIX}/${tier}/${blob}`;

/**
 * @typedef {{ context: string, state: string, creator?: { login?: string } | null, target_url?: string | null, created_at?: string }} CommitStatus
 * @typedef {{ path?: string, repository?: { full_name?: string } | null }} AttestingRun
 * @typedef {{ name: string, conclusion: string | null }} RunJob
 * @typedef {{ sha?: string, tier?: string, workflow_sha?: string, run_id?: string, run_attempt?: string, checks?: { status?: string }[] }} VerdictArtifact
 * @typedef {{ blob: string, tier: string, repo: string, sha: string, serverUrl?: string }} Expected
 * @typedef {{ reuse: boolean, reason: string, from: string }} Reuse
 */

/** @param {string} reason @returns {Reuse} */
const no = (reason) => ({ reuse: false, reason, from: "" });

/** The run id and attempt in a status target_url, or null when it is not a run of this repository. */
export function parseRunUrl(/** @type {string | null | undefined} */ url, /** @type {string} */ repo, serverUrl = "https://github.com") {
	if (!url) return null;
	const escape = (/** @type {string} */ text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const match = new RegExp(`^${escape(serverUrl)}/${escape(repo)}/actions/runs/(\\d+)/attempts/(\\d+)$`).exec(url);
	return match ? { runId: match[1] ?? "", attempt: match[2] ?? "", url } : null;
}

/** Which statuses to look at: newest first, exact context only. @param {CommitStatus[]} statuses @param {string} context */
const newestFirst = (statuses, context) =>
	statuses.filter((status) => status.context === context).sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));

/** Cheap gate before any API call: push to main or dev, deep tier, not a called run. @param {{ eventName: string, refName: string, tier: string, callRef: string }} input */
export function reuseEligible({ eventName, refName, tier, callRef }) {
	if (callRef) return no("called run");
	if (eventName !== "push") return no(`event ${eventName}`);
	if (refName !== "main" && refName !== "dev") return no(`branch ${refName}`);
	if (tier !== "deep") return no(`tier ${tier}`);
	return { reuse: true, reason: "", from: "" };
}

/**
 * Pure equivalence check. The same commit has the same code and workflow files; the blob of ci.yml in the
 * context guards against tier or config drift, the run's verdict job proves every required check passed, and
 * the run's own ci-verdict artifact must bind that evidence to this commit, tier, ci.yml and run attempt.
 * @param {{ statuses: CommitStatus[], run: AttestingRun | null, jobs: RunJob[] | null, verdict: VerdictArtifact | null, expected: Expected }} input
 * @returns {Reuse}
 */
export function evaluateReuse({ statuses, run, jobs, verdict: artifact, expected }) {
	const context = attestContext(expected.tier, expected.blob);
	const latest = newestFirst(statuses, context)[0];
	if (!latest) return no(`no status ${context}`);
	if (latest.state !== "success") return no(`status ${latest.state}`);
	if (latest.creator?.login !== ATTESTER) return no(`status created by ${latest.creator?.login ?? "unknown"}`);
	const target = parseRunUrl(latest.target_url, expected.repo, expected.serverUrl);
	if (!target) return no("status target is not a run of this repository");
	if (!run) return no("attesting run not found");
	if (run.repository?.full_name !== expected.repo) return no("attesting run is in another repository");
	if (run.path !== ATTESTING_WORKFLOW) return no(`attesting run is ${run.path ?? "unknown"}`);
	const verdict = (jobs ?? []).find((job) => job.name.endsWith(` / ${VERDICT_JOB}`));
	if (!verdict) return no("attesting run has no CI verdict job");
	if (verdict.conclusion !== "success") return no(`CI verdict job ${verdict.conclusion ?? "not finished"}`);
	if (!artifact) return no("attesting run has no readable ci-verdict artifact");
	if (artifact.sha !== expected.sha) return no("ci-verdict artifact is for another commit");
	if (artifact.tier !== "deep") return no(`ci-verdict artifact tier ${artifact.tier ?? "unknown"}`);
	if (artifact.workflow_sha !== expected.blob) return no("ci-verdict artifact ran another ci.yml");
	if (artifact.run_id !== target.runId || artifact.run_attempt !== target.attempt) return no("ci-verdict artifact is from another run attempt");
	const rows = artifact.checks ?? [];
	if (rows.length === 0) return no("ci-verdict artifact has no checks");
	const bad = rows.find((row) => BAD_STATUSES.includes(row.status ?? ""));
	if (bad || rows.some((row) => !row.status)) return no(`ci-verdict artifact has a ${bad?.status ?? "malformed"} check`);
	return { reuse: true, reason: `${context}, verdict job and ci-verdict artifact success`, from: target.url };
}

/** @param {string} url @param {string} token */
async function getJson(url, token) {
	const response = await fetch(url, { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" } });
	if (!response.ok) throw new Error(`HTTP ${response.status} ${url}`);
	return response.json();
}

/** The ci-verdict.json of one run, or null. Artifacts are per run: the JSON's run_attempt tells the attempt. */
async function fetchVerdict(/** @type {string} */ api, /** @type {string} */ repo, /** @type {string} */ runId, /** @type {string} */ token) {
	const list = await getJson(`${api}/repos/${repo}/actions/runs/${runId}/artifacts?name=${VERDICT_ARTIFACT}&per_page=100`, token);
	const artifact = (list.artifacts ?? []).filter((/** @type {{ expired?: boolean }} */ a) => !a.expired).sort((/** @type {{ created_at?: string }} */ a, /** @type {{ created_at?: string }} */ b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""))[0];
	if (!artifact) return null;
	const response = await fetch(artifact.archive_download_url, { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" } });
	if (!response.ok) throw new Error(`HTTP ${response.status} artifact ${artifact.id}`);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-verdict-"));
	try {
		const zip = path.join(dir, "verdict.zip");
		fs.writeFileSync(zip, Buffer.from(await response.arrayBuffer()));
		return JSON.parse(execFileSync("unzip", ["-p", zip, "ci-verdict.json"], { encoding: "utf8" }));
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

async function main() {
	const env = process.env;
	const eligible = reuseEligible({ eventName: env.EVENT_NAME ?? "", refName: env.REF_NAME ?? "", tier: env.TIER ?? "", callRef: env.CALL_REF ?? "" });
	/** @type {Reuse} */
	let result = eligible;
	if (eligible.reuse) {
		try {
			const { GITHUB_REPOSITORY: repo = "", GITHUB_SHA: sha = "", GH_TOKEN: token = "", BLOB: blob = "" } = env;
			const api = env.GITHUB_API_URL ?? "https://api.github.com";
			const serverUrl = env.GITHUB_SERVER_URL ?? "https://github.com";
			if (!repo || !sha || !token || !blob) throw new Error("missing repo, sha, token or blob");
			const expected = { blob, tier: "deep", repo, sha, serverUrl };
			const statuses = await getJson(`${api}/repos/${repo}/commits/${sha}/statuses?per_page=100`, token);
			const target = parseRunUrl(newestFirst(statuses, attestContext(expected.tier, blob))[0]?.target_url, repo, serverUrl);
			if (!target) {
				result = evaluateReuse({ statuses, run: null, jobs: null, verdict: null, expected });
			} else {
				const run = await getJson(`${api}/repos/${repo}/actions/runs/${target.runId}`, token);
				const body = await getJson(`${api}/repos/${repo}/actions/runs/${target.runId}/attempts/${target.attempt}/jobs?per_page=100`, token);
				const verdict = await fetchVerdict(api, repo, target.runId, token);
				result = evaluateReuse({ statuses, run, jobs: body.jobs, verdict, expected });
			}
		} catch (error) {
			result = no(`lookup failed: ${/** @type {Error} */ (error).message}`);
		}
	}
	const lines = [`reused=${result.reuse}`, `reused_from=${result.from}`, `reuse_reason=${result.reason}`];
	console.log(lines.join("\n"));
	if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
