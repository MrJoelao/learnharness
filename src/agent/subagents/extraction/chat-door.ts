import { FACTORY_SETTINGS } from "../../../core/settings.ts";
import { batchRuns, coverageOf } from "../../../core/coverage.ts";
import type { AuditVerdicts, ChatRecord, SessionFindings } from "../../../core/contracts.ts";
import { mergeFindings, type EmissionStats } from "../../../core/graph.ts";
import { failedOutputCallIds } from "../../../core/native-messages.ts";
import { isRestoreBlocked } from "../../../core/restore-gate.ts";
import {
	abortError,
	clearExtractionError,
	formatExtractionError,
	isAbortError,
	isRefusal,
	setExtractionError,
} from "./errors.ts";
import { promotePreparingRow, releaseChat, setPhase, type JobSource, type PipelineContext } from "./context.ts";
import { aggregateJobs, runJob, settleInOrder } from "./jobs.ts";
import { refuseIfStagesUnready } from "./readiness.ts";
import type { RunningExtraction } from "./registry.ts";
import { auditAndMerge, extract, startTopicAssign } from "./steps.ts";
import type { StartChatExtractionResult } from "./types.ts";
import { proseMessageIds, proseView } from "./views.ts";

type Batches = ReturnType<typeof batchRuns>;
type Batch = Batches[number];
type Covered = ReturnType<typeof coverageOf>;

const NOT_FOUND = { status: "not_found" } as const;
const NOTHING_UNCOVERED = { status: "nothing_uncovered" } as const;
const CANCELLED = { status: "cancelled" } as const;
type EarlyExit = typeof NOT_FOUND | typeof NOTHING_UNCOVERED | typeof CANCELLED;

interface Snapshot {
	status: "ready";
	title: string | undefined;
	messages: ChatRecord["messages"];
	covered: Covered;
}

/** Everything executeChatBatches needs, minted once the run is admitted. */
interface ChatPlan {
	status: "ready";
	title: string | undefined;
	covered: Covered;
	failedOutputCalls: ReadonlySet<string>;
	chunkTokens: number;
	batches: Batches;
}

/** The chat as it stands now: its transcript with the still-uncovered prose. */
function uncoveredSnapshot(ctx: PipelineContext, chatId: string, clearError: boolean): Snapshot | EarlyExit {
	const record = ctx.deps.chatStore.getChat(chatId);
	if (!record) return NOT_FOUND;
	if (clearError) clearExtractionError(chatId);
	const covered = coverageOf(record.messages, ctx.deps.graphStore.readCoverage(), chatId);
	if (covered.uncovered.length === 0) return NOTHING_UNCOVERED;
	return { status: "ready", title: record.title, messages: record.messages, covered };
}

/** Catalog hydration can await the provider connection. Hold source
 *  exclusion and expose a cancellable queued row throughout that wait,
 *  so existing abort and deletion guards see the same activity. The
 *  transcript/coverage may have changed during the await. */
async function awaitPreparation(
	ctx: PipelineContext,
	chatId: string,
	preparation: Promise<void>,
	prep: { row?: RunningExtraction },
): Promise<Snapshot | EarlyExit> {
	setPhase(ctx, chatId, "queued", { kind: "chat" });
	const row = ctx.running.get(chatId)!;
	prep.row = row;
	await preparation;
	if (!ctx.deps.chatStore.getChat(chatId)) return NOT_FOUND;
	if (row.controller.signal.aborted) return CANCELLED;
	return uncoveredSnapshot(ctx, chatId, false);
}

/** Validate readiness and register the run's first batch row. Synchronous on
 *  purpose: the run is visible in the registry the moment it starts. */
function planChatRun(ctx: PipelineContext, chatId: string, snap: Snapshot): ChatPlan | EarlyExit {
	refuseIfStagesUnready(ctx);
	const failedOutputCalls = failedOutputCallIds(snap.messages);
	const chunkTokens = ctx.deps.getChunkTokens?.() ?? FACTORY_SETTINGS.graph.extractionChunkTokens;
	const batches = batchRuns(snap.covered.slots, snap.covered.uncovered, chunkTokens);
	if (batches.length === 0) return NOTHING_UNCOVERED;
	// The preflight row becomes the first actual batch, retaining its
	// controller and start time. No separate job or usage record for prep.
	const firstPart = batches.length > 1 ? { i: 1, n: batches.length } : undefined;
	const firstJobKey = firstPart ? `${chatId}#1` : chatId;
	promotePreparingRow(ctx, chatId, firstJobKey);
	setPhase(ctx, firstJobKey, "queued", { kind: "chat", part: firstPart });
	return { status: "ready", title: snap.title, covered: snap.covered, failedOutputCalls, chunkTokens, batches };
}

/** Never merge for a session deleted during a run. Checkpoint the
 *  snapshotted messages: a later mutation changes the fingerprint and
 *  honestly makes the prose uncovered again. */
function mergeBatch(
	ctx: PipelineContext,
	chatId: string,
	batch: Batch,
	findings: SessionFindings,
	auditResult: AuditVerdicts,
): EmissionStats {
	const { chatStore, graphStore } = ctx.deps;
	if (!chatStore.getChat(chatId)) throw abortError(`chat deleted mid-run: ${chatId}`);
	const foldedAt = new Date().toISOString();
	return mergeFindings(chatId, findings, auditResult, { chatStore, graphStore }, {
		foldedAt,
		coverage: batch
			.filter((slot) => slot.tokens > 0)
			.map((slot) => ({ chatId, fp: slot.fp, tokens: slot.tokens, foldedAt })),
	});
}

function runChatBatch(
	ctx: PipelineContext,
	chatId: string,
	plan: ChatPlan,
	batch: Batch,
	index: number,
): Promise<EmissionStats> {
	const part = plan.batches.length > 1 ? { i: index + 1, n: plan.batches.length } : undefined;
	const src: JobSource = { id: chatId, kind: "chat", part };
	return runJob(ctx, src, async (jobKey) => {
		// Same teacher-prose projection as coverage: exact message IDs
		// from THIS batch are the only accepted session anchors.
		const messages = batch.map((slot) => slot.message);
		const view = proseView(messages, plan.title, plan.failedOutputCalls);
		const batchIds = proseMessageIds(messages, plan.failedOutputCalls);
		setPhase(ctx, jobKey, "extracting", src);
		const findings = await extract(ctx, jobKey, chatId, { door: "chat", view, batchIds });
		return auditAndMerge(ctx, jobKey, src, findings, (auditResult) =>
			mergeBatch(ctx, chatId, batch, findings, auditResult),
		);
	});
}

/** Surface the first non-abort failure of a fan-out as the chat's error. */
function recordBatchFailures(ctx: PipelineContext, chatId: string, settled: PromiseSettledResult<EmissionStats>[], total: number): void {
	const failures = settled.filter(
		(r): r is PromiseRejectedResult => r.status === "rejected" && !isAbortError(r.reason),
	);
	if (failures.length === 0 || !ctx.deps.chatStore.getChat(chatId)) return;
	const reasonText = formatExtractionError(failures[0]!.reason);
	const partial = settled.some((r) => r.status === "fulfilled");
	setExtractionError(
		chatId,
		partial ? `Partial extraction: ${failures.length} of ${total} batches failed. ${reasonText}` : reasonText,
	);
}

async function executeChatBatches(ctx: PipelineContext, chatId: string, plan: ChatPlan, t0: number): Promise<EmissionStats> {
	const { covered, chunkTokens, batches } = plan;
	try {
		console.info(
			`[extraction ${chatId}] pipeline start — ${covered.uncoveredTokens} uncovered tok, ` +
				`${covered.uncoveredCount} messages, ${batches.length} batch(es) of ≤${chunkTokens} tok`,
		);
		const settled = await settleInOrder(batches, (batch, index) => runChatBatch(ctx, chatId, plan, batch, index));
		const stats = aggregateJobs(chatId, settled);
		recordBatchFailures(ctx, chatId, settled, batches.length);
		console.info(
			`[extraction ${chatId}] merged: ${stats.nodes} nodes, ${stats.chains ?? 0} chains ` +
				`(${Math.round(performance.now() - t0)}ms total, ${batches.length} batch job(s))`,
		);
		if (stats.nodes > 0) startTopicAssign(ctx, chatId);
		return stats;
	} catch (err) {
		if (!isAbortError(err) && ctx.deps.chatStore.getChat(chatId)) {
			setExtractionError(chatId, formatExtractionError(err));
		}
		console.error(`[extraction ${chatId}] pipeline failed (${Math.round(performance.now() - t0)}ms):`, err);
		throw err;
	} finally {
		releaseChat(ctx, chatId);
	}
}

/** Failures before the hand-off: refusals pass through silently, anything
 *  else is recorded for the chat and logged. */
function recordStartFailure(ctx: PipelineContext, chatId: string, err: unknown, t0: number): void {
	if (isRefusal(err)) return;
	if (ctx.deps.chatStore.getChat(chatId)) setExtractionError(chatId, formatExtractionError(err));
	console.error(`[extraction ${chatId}] pipeline failed (${Math.round(performance.now() - t0)}ms):`, err);
}

export async function startExtraction(ctx: PipelineContext, chatId: string): Promise<StartChatExtractionResult> {
	if (isRestoreBlocked()) return CANCELLED;
	if (ctx.inFlight.has(chatId)) return { status: "already_running" };
	ctx.inFlight.add(chatId);
	const t0 = performance.now();
	const prep: { row?: RunningExtraction } = {};
	let handedOff = false;
	try {
		let snap = uncoveredSnapshot(ctx, chatId, true);
		const preparation = snap.status === "ready" ? ctx.deps.prepareStages?.() : undefined;
		if (preparation) snap = await awaitPreparation(ctx, chatId, preparation, prep);
		const plan = snap.status === "ready" ? planChatRun(ctx, chatId, snap) : snap;
		if (plan.status !== "ready") return plan;
		handedOff = true;
		return { status: "started", done: executeChatBatches(ctx, chatId, plan, t0) };
	} catch (err) {
		if (prep.row?.controller.signal.aborted) return CANCELLED;
		recordStartFailure(ctx, chatId, err, t0);
		throw err;
	} finally {
		if (!handedOff) releaseChat(ctx, chatId);
	}
}

export async function runExtraction(ctx: PipelineContext, chatId: string): Promise<EmissionStats> {
	const started = await startExtraction(ctx, chatId);
	if (started.status === "not_found") {
		const err = new Error(`Chat not found: ${chatId}`);
		console.error(`[extraction ${chatId}] pipeline failed:`, err);
		throw err;
	}
	if (started.status !== "started") return { nodes: 0, chains: 0 };
	return await started.done;
}
