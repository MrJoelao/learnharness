#!/usr/bin/env node
/**
 * Local, read-only GitHub Actions usage report. Reads workflow runs and their jobs
 * through the `gh` CLI and aggregates them. Writes nothing to GitHub.
 *
 * Usage: node scripts/actions-usage.mjs [--repo owner/name] [--since YYYY-MM-DD]
 *        [--until YYYY-MM-DD] [--max-runs N] [--json]
 *
 * runner-minutes = sum of job durations, not billed minutes (public repos on standard
 * runners are free; private repos apply OS multipliers).
 */
import { execFile } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const DAY_MS = 86_400_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const OS_LABELS = [
	["ubuntu", /^ubuntu/i],
	["macos", /^macos/i],
	["windows", /^windows/i],
];

export const RUNNER_MINUTES_NOTE =
	"runner-minutes = sum of job durations, not billed minutes (public repos on standard runners are free; private repos apply OS multipliers)";

/** @typedef {{ id: number, name: string, event: string, status: string, conclusion: string | null, head_sha: string, head_branch: string | null, created_at: string }} RunInput */
/** @typedef {{ id: number, run_id: number, name: string, labels?: string[], status: string, conclusion: string | null, created_at: string | null, started_at: string | null, completed_at: string | null, steps?: unknown[] }} JobInput */

/** @param {JobInput} job */
export function osOf(job) {
	for (const label of job.labels ?? []) {
		const hit = OS_LABELS.find(([, re]) => re.test(label));
		if (hit) return hit[0];
	}
	return "other";
}

/** Job duration in minutes, or null when either timestamp is missing (unstarted or unfinished). */
/** @param {JobInput} job */
export function jobMinutes(job) {
	if (!job.started_at || !job.completed_at) return null;
	const ms = Date.parse(job.completed_at) - Date.parse(job.started_at);
	return Number.isFinite(ms) && ms >= 0 ? ms / 60_000 : null;
}

/** Seconds between job creation and start, or null when a timestamp is missing. */
/** @param {JobInput} job */
export function queueSeconds(job) {
	if (!job.created_at || !job.started_at) return null;
	const s = (Date.parse(job.started_at) - Date.parse(job.created_at)) / 1000;
	return Number.isFinite(s) && s >= 0 ? s : null;
}

/** @param {string[]} sorted ascending */
function percentile(sorted, p) {
	if (sorted.length === 0) return null;
	return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

/** @param {number[]} sorted ascending */
function median(sorted) {
	if (sorted.length === 0) return null;
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** @template T @param {T[]} items @param {(item: T) => string} keyFn */
function countBy(items, keyFn) {
	/** @type {Record<string, number>} */
	const out = {};
	for (const item of items) {
		const key = keyFn(item);
		out[key] = (out[key] ?? 0) + 1;
	}
	return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
}

/** Inclusive list of UTC calendar days between two YYYY-MM-DD strings. */
export function dayRange(since, until) {
	const days = [];
	for (let t = Date.parse(since); t <= Date.parse(until); t += DAY_MS) {
		days.push(new Date(t).toISOString().slice(0, 10));
	}
	return days;
}

const round1 = (n) => Math.round(n * 10) / 10;

/** Per-group totals for jobs: count and runner-minutes. */
function groupJobs(jobs, keyFn) {
	/** @type {Record<string, { jobs: number, minutes: number }>} */
	const out = {};
	for (const job of jobs) {
		const key = keyFn(job);
		out[key] ??= { jobs: 0, minutes: 0 };
		out[key].jobs += 1;
		out[key].minutes += jobMinutes(job) ?? 0;
	}
	for (const g of Object.values(out)) g.minutes = round1(g.minutes);
	return Object.fromEntries(Object.entries(out).sort((a, b) => b[1].minutes - a[1].minutes || a[0].localeCompare(b[0])));
}

/**
 * Pure aggregation. `runs` and `jobs` are the raw API objects (jobs carry run_id).
 * `since`/`until` are YYYY-MM-DD; `until` defaults to the last run day, or `since`.
 * @param {{ runs: RunInput[], jobs: JobInput[], since: string, until: string, totalRuns?: number }} input
 */
export function summarize({ runs, jobs, since, until, totalRuns = runs.length }) {
	const runsPerDay = countBy(runs, (r) => r.created_at.slice(0, 10));
	const gaps = dayRange(since, until).filter((day) => !(day in runsPerDay));

	/** @type {Record<string, { runs: number, success: number, failure: number, cancelled: number, skipped: number, failureRate: number | null }>} */
	const perWorkflow = {};
	for (const r of runs) {
		const w = (perWorkflow[r.name] ??= { runs: 0, success: 0, failure: 0, cancelled: 0, skipped: 0, failureRate: null });
		w.runs += 1;
		if (r.conclusion === "success" || r.conclusion === "failure" || r.conclusion === "cancelled" || r.conclusion === "skipped") {
			w[r.conclusion] += 1;
		}
	}
	for (const w of Object.values(perWorkflow)) {
		const decided = w.success + w.failure;
		w.failureRate = decided > 0 ? round1((w.failure / decided) * 100) : null;
	}

	const durations = jobs.map(jobMinutes).filter((m) => m !== null);
	const queue = jobs.map(queueSeconds).filter((s) => s !== null).sort((a, b) => a - b);

	const shaGroups = new Map();
	for (const r of runs) {
		const key = `${r.name}\u0000${r.head_sha}`;
		if (!shaGroups.has(key)) shaGroups.set(key, { workflow: r.name, sha: r.head_sha, runs: [] });
		shaGroups.get(key).runs.push(r);
	}
	const duplicateShas = [...shaGroups.values()]
		.filter((g) => g.runs.length > 1)
		.map((g) => ({
			workflow: g.workflow,
			sha: g.sha,
			runs: g.runs.length,
			runIds: g.runs.map((r) => r.id),
			events: [...new Set(g.runs.map((r) => r.event))],
			branches: [...new Set(g.runs.map((r) => r.head_branch ?? "(none)"))],
		}))
		.sort((a, b) => b.runs - a.runs || a.workflow.localeCompare(b.workflow));

	const noStepCancelled = jobs.filter((j) => j.conclusion === "cancelled" && (j.steps ?? []).length === 0);

	return {
		window: { since, until },
		totalRuns,
		analyzedRuns: runs.length,
		runsPerDay,
		gaps,
		perWorkflow,
		perEvent: countBy(runs, (r) => r.event),
		perConclusion: countBy(runs, (r) => r.conclusion ?? r.status),
		jobs: {
			count: jobs.length,
			unstarted: jobs.filter((j) => !j.started_at).length,
			runnerMinutes: round1(durations.reduce((a, b) => a + b, 0)),
			perOs: groupJobs(jobs, osOf),
			perName: groupJobs(jobs, (j) => j.name),
		},
		queueSeconds: {
			n: queue.length,
			median: median(queue),
			p90: percentile(queue, 90),
			max: queue.length ? queue[queue.length - 1] : null,
		},
		noStepCancelledJobs: noStepCancelled.length,
		duplicateShas,
	};
}

/** @param {number | null} n */
const fmt = (n, unit = "") => (n === null ? "n/a" : `${round1(n)}${unit}`);

/** @param {ReturnType<typeof summarize>} s */
export function formatReport(s, repo) {
	const lines = [];
	const h = (t) => lines.push("", t);
	lines.push(`GitHub Actions usage: ${repo}  window ${s.window.since}..${s.window.until}`);
	lines.push(RUNNER_MINUTES_NOTE);
	lines.push(`runs: ${s.analyzedRuns} analyzed of ${s.totalRuns} listed`);

	h("Runs per day");
	for (const [day, n] of Object.entries(s.runsPerDay).sort()) lines.push(`  ${day}  ${n}`);
	h(`Gaps (days with zero runs): ${s.gaps.length ? s.gaps.join(", ") : "none"}`);

	h("Runs per workflow (failure rate = failure / (success + failure))");
	for (const [name, w] of Object.entries(s.perWorkflow).sort((a, b) => b[1].runs - a[1].runs)) {
		lines.push(`  ${name}: ${w.runs} runs, ok ${w.success}, fail ${w.failure}, cancelled ${w.cancelled}, skipped ${w.skipped}, failure rate ${fmt(w.failureRate, "%")}`);
	}

	h("Runs per event");
	for (const [ev, n] of Object.entries(s.perEvent)) lines.push(`  ${ev}: ${n}`);
	h("Runs per conclusion");
	for (const [c, n] of Object.entries(s.perConclusion)) lines.push(`  ${c}: ${n}`);

	h(`Jobs: ${s.jobs.count} (unstarted ${s.jobs.unstarted}), runner-minutes ${s.jobs.runnerMinutes}`);
	lines.push("  per OS:");
	for (const [os, g] of Object.entries(s.jobs.perOs)) lines.push(`    ${os}: ${g.jobs} jobs, ${g.minutes} min`);
	lines.push("  per job name:");
	for (const [name, g] of Object.entries(s.jobs.perName)) lines.push(`    ${name}: ${g.jobs} jobs, ${g.minutes} min`);

	const q = s.queueSeconds;
	h(`Queue time (started_at - created_at, n=${q.n}): median ${fmt(q.median, "s")}, p90 ${fmt(q.p90, "s")}, max ${fmt(q.max, "s")}`);
	h(`Cancelled jobs with no steps (runner never acquired, infra signal): ${s.noStepCancelledJobs}`);

	h(`Duplicate SHAs (same workflow, same head_sha, more than one run): ${s.duplicateShas.length}`);
	for (const d of s.duplicateShas) {
		lines.push(`  ${d.workflow} ${d.sha.slice(0, 7)}: ${d.runs} runs [${d.runIds.join(", ")}] events ${d.events.join("/")} branches ${d.branches.join("/")}`);
	}
	return lines.join("\n");
}

/** @param {string[]} args */
async function gh(args) {
	const { stdout } = await execFileAsync("gh", args, { maxBuffer: 256 * 1024 * 1024 });
	return stdout;
}

/** Runs `fn` over `items` with at most `limit` in flight; results keep input order. */
async function mapLimit(items, limit, fn) {
	const out = new Array(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const i = next++;
			out[i] = await fn(items[i]);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return out;
}

function parseArgs(argv) {
	const opts = { repo: null, since: null, until: null, maxRuns: 500, json: false };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		const next = () => {
			const value = argv[++i];
			if (value === undefined) throw new Error(`${arg} needs a value`);
			return value;
		};
		if (arg === "--repo") opts.repo = next();
		else if (arg === "--since") opts.since = next();
		else if (arg === "--until") opts.until = next();
		else if (arg === "--max-runs") opts.maxRuns = Number(next());
		else if (arg === "--json") opts.json = true;
		else throw new Error(`unknown argument: ${arg}`);
	}
	for (const key of ["since", "until"]) {
		if (opts[key] !== null && !DATE_RE.test(opts[key])) throw new Error(`--${key} must be YYYY-MM-DD`);
	}
	if (!Number.isInteger(opts.maxRuns) || opts.maxRuns < 1) throw new Error("--max-runs must be a positive integer");
	return opts;
}

const isoDay = (d) => d.toISOString().slice(0, 10);

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	const repo = opts.repo ?? JSON.parse(await gh(["repo", "view", "--json", "nameWithOwner"])).nameWithOwner;
	const since = opts.since ?? isoDay(new Date(Date.now() - 14 * DAY_MS));
	const until = opts.until ?? isoDay(new Date());
	const created = opts.until ? `${since}..${until}` : `>=${since}`;

	const runPages = JSON.parse(await gh(["api", "--paginate", "--slurp", `repos/${repo}/actions/runs?created=${created}&per_page=100`]));
	const allRuns = runPages.flatMap((page) => page.workflow_runs);
	const runs = allRuns.slice(0, opts.maxRuns);

	const jobLists = await mapLimit(runs, 6, async (run) => {
		const pages = JSON.parse(await gh(["api", "--paginate", "--slurp", `repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`]));
		return pages.flatMap((page) => page.jobs);
	});
	const jobs = jobLists.flat();

	const summary = summarize({ runs, jobs, since, until, totalRuns: allRuns.length });
	if (opts.json) {
		process.stdout.write(`${JSON.stringify({ repo, runnerMinutesNote: RUNNER_MINUTES_NOTE, ...summary }, null, 2)}\n`);
	} else {
		process.stdout.write(`${formatReport(summary, repo)}\n`);
	}
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main().catch((err) => {
		process.stderr.write(`actions-usage: ${err.message}\n`);
		process.exit(1);
	});
}
