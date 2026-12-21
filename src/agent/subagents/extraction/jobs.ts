import type { ExtractionRunUsage } from "../../../core/contracts.ts";
import type { EmissionStats } from "../../../core/graph.ts";
import { abortError, isAbortError } from "./errors.ts";
import { auditLock } from "./registry.ts";
import { finishExtraction, jobSignal, setPhase, type JobSource, type PipelineContext } from "./context.ts";

/** SERIALIZED AUDIT (owner 2026-09-28): the auditor explores the LIVE
 *  graph through its tools and stamps identity verdicts against what
 *  it finds — so the audit+merge section is a process-wide critical
 *  section. Two concurrent audits would each link into a graph the
 *  other is about to change: the structural mint of duplicate nodes.
 *  The extractor stays parallel (source-local, graph-blind). The
 *  check runs BEFORE any LLM is invoked or the graph read; the lock
 *  is FIFO, held through the merge, reacquired per batch, and
 *  abort-aware on both sides of the queue (a waiter that aborts
 *  leaves without auditing — its chain link still resolves, so
 *  successors never hang). */
export async function withAuditLock<T>(
	ctx: PipelineContext,
	jobKey: string,
	src: JobSource,
	critical: () => Promise<T>,
): Promise<T> {
	setPhase(ctx, jobKey, "waiting", { kind: src.kind, label: src.label });
	const lock = auditLock();
	const prev = lock.tail;
	let release!: () => void;
	lock.tail = new Promise<void>((resolve) => (release = resolve));
	const signal = jobSignal(ctx, jobKey);
	let onAbort: (() => void) | undefined;
	const aborted = new Promise<never>((_, reject) => {
		if (!signal) return;
		onAbort = () => reject(abortError("extraction aborted while waiting for the audit gate"));
		if (signal.aborted) onAbort();
		else signal.addEventListener("abort", onAbort, { once: true });
	});
	try {
		await Promise.race([prev, aborted]);
		signal?.throwIfAborted(); // aborted exactly at handoff
		return await critical();
	} finally {
		if (onAbort && signal && !signal.aborted) signal.removeEventListener("abort", onAbort);
		// A cancelled waiter leaves promptly, but may not release its chain
		// link before its predecessor: successors still owe that earlier hold.
		void prev.then(release, release);
	}
}

/** Append the run's usage record to the chat's extractions log — success
 *  or failure: a failed run still spent money, and its partial usage is
 *  exactly what the record should show (stats absent = never merged).
 *  Idempotent per startedAt (the store dedupes). The usage LEDGERS key by
 *  SOURCE (run.chatId): the registry KEY may carry a "#i" chunk suffix. */
function persistRunUsage(ctx: PipelineContext, jobKey: string, durationMs: number, stats: EmissionStats | undefined): void {
	const run = ctx.running.get(jobKey);
	if (!run) return; // not running (tests driving stages directly)
	const { chatStore, graphStore } = ctx.deps;
	// SESSION-DELETION GUARD (wave 6): a chat deleted mid-run has no usage
	// log to append to — its partial spend dies with it.
	if (run.kind === "chat" && !chatStore.getChat(run.chatId)) return;
	const entry: ExtractionRunUsage = {
		startedAt: run.startedAt,
		at: new Date().toISOString(),
		durationMs,
		stats,
		stages: {
			extractor: run.usage.extractor ?? { model: "unknown", steps: [] },
			auditor: run.usage.auditor ?? { model: "unknown", steps: [] },
		},
	};
	if (run.kind === "notes") graphStore.appendSourceUsage(run.chatId, entry);
	else chatStore.appendExtractionUsage(run.chatId, entry);
}

/** One chunk/batch JOB (per-chunk jobs, owner 2026-09-28): the registry
 *  entry's lifecycle — minted with its part, usage persisted per job
 *  (the ledger shows each chunk's cost), removed on any exit. Failure
 *  isolation lives at the fan-out site (one bad chunk never kills its
 *  siblings). */
export async function runJob(
	ctx: PipelineContext,
	src: JobSource,
	body: (jobKey: string) => Promise<EmissionStats>,
): Promise<EmissionStats> {
	const jobKey = src.part ? `${src.id}#${src.part.i}` : src.id;
	const t0 = performance.now();
	const persist = (stats: EmissionStats | undefined) =>
		persistRunUsage(ctx, jobKey, Math.round(performance.now() - t0), stats);
	try {
		const stats = await body(jobKey);
		persist(stats);
		return stats;
	} catch (err) {
		persist(undefined);
		throw err;
	} finally {
		finishExtraction(ctx, jobKey);
	}
}

/** Run the jobs of one source STRICTLY IN ORDER so each extractor sees the
 *  digest of earlier merges (cross-source runs stay parallel). Isolated
 *  failures leave only their own job uncovered; a source-wide abort must
 *  not mint any later un-aborted jobs. */
export async function settleInOrder<T>(
	items: readonly T[],
	runOne: (item: T, index: number) => Promise<EmissionStats>,
): Promise<PromiseSettledResult<EmissionStats>[]> {
	const settled: PromiseSettledResult<EmissionStats>[] = [];
	for (const [index, item] of items.entries()) {
		try {
			settled.push({ status: "fulfilled", value: await runOne(item, index) });
		} catch (err) {
			settled.push({ status: "rejected", reason: err });
			if (isAbortError(err)) break;
		}
	}
	return settled;
}

/** Sum merge stats; droppedChains stays ABSENT when nothing dropped
 *  (deep-equal pins read cleaner). */
export function addStats(into: EmissionStats, add: EmissionStats): void {
	into.nodes += add.nodes;
	into.chains = (into.chains ?? 0) + (add.chains ?? 0);
	if (add.droppedChains) into.droppedChains = (into.droppedChains ?? 0) + add.droppedChains;
}

/** The fan-out aggregation (per-chunk jobs, owner 2026-09-28): successes
 *  count (earlier chunks keep their merges — checkpoints make aborts
 *  cheap), aborts log and pass as partial stats, isolated failures log
 *  per job and never throw — the source's run returns what actually
 *  merged. */
export function aggregateJobs(sourceId: string, settled: PromiseSettledResult<EmissionStats>[]): EmissionStats {
	const stats: EmissionStats = { nodes: 0, chains: 0 };
	let aborted = false;
	let failed = 0;
	for (const result of settled) {
		if (result.status === "fulfilled") addStats(stats, result.value);
		else if (isAbortError(result.reason)) aborted = true;
		else {
			failed++;
			console.error(`[extraction ${sourceId}] job failed (isolated):`, result.reason);
		}
	}
	if (aborted)
		console.info(
			`[extraction ${sourceId}] aborted — merged chunks keep their coverage, the rest stay uncovered for the next run`,
		);
	if (failed > 0) console.error(`[extraction ${sourceId}] ${failed} job(s) failed; successful jobs still merged`);
	return stats;
}
