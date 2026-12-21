import type { ExtractionStageUsage } from "../../../core/contracts.ts";
import { hasActiveTopicAssigns, registerActiveWorkProbe } from "../../../core/restore-gate.ts";

/** The pipeline phases, in order — what the home status endpoint shows.
 *  Worker-request admission happens inside the model stream; "queued"
 *  covers catalog preparation and the initial batch before model work.
 *  "waiting" (owner 2026-09-28): the serialized-audit gate — the job's
 *  audit+merge critical section is queued behind another job's; the
 *  extractor is done but the auditor may not start until the graph is
 *  stable. */
export type ExtractionPhase = "queued" | "extracting" | "waiting" | "auditing" | "merging";

export type ExtractionKind = "chat" | "notes";

/** One in-flight pipeline run. Module-level: one process, one registry.
 *  Exported for the status payload's consumer typing (the dock). */
export interface RunningExtraction {
	/** The SOURCE id (chat id / notes src id) — the payload's identity and
	 *  the abort key. The registry KEY adds "#i" for chunk jobs (a
	 *  multi-chunk source owns several entries); this field stays the
	 *  source id so the feed's reveal logic and abort stay source-scoped. */
	chatId: string;
	/** PER-CHUNK JOBS (owner, 2026-09-28): which chunk of how many this
	 *  job is — present only when the source fanned out (n > 1). Drives
	 *  the feed row's "· i/N" suffix. */
	part?: { i: number; n: number };
	/** Which front door the run came through — label + usage-persistence
	 *  depend on it (chats bill their chat record; notes bill the source
	 *  record). */
	kind: ExtractionKind;
	/** Display label (the file path for notes imports); the status route
	 *  falls back to the chat store for chat runs. */
	label?: string;
	phase: ExtractionPhase;
	startedAt: number;
	/** Live per-stage usage, accumulated as steps bill (the dock's cost /
	 *  context-window blobs read this through /api/graph/status). */
	usage: {
		extractor?: ExtractionStageUsage;
		auditor?: ExtractionStageUsage;
	};
	/** True-cancellation handle (the dock's abort button): one controller per
	 *  run, shared across phases; abort() cancels the in-flight model call. */
	controller: AbortController;
}

interface LhExtractionGlobal {
	__lhExtractionRuns?: {
		/** In-flight pipeline runs, keyed chatId (chat) / src id (notes). */
		running: Map<string, RunningExtraction>;
		/** The single-flight guard, shared by every pipeline instance. */
		inFlight: Set<string>;
		/** Last minted startedAt — kept monotonic so two runs starting in the
		 *  same millisecond never collide on the usage idempotency key. */
		lastStartedAt: number;
	};
	/** The serialized-audit mutex (owner 2026-09-28): a FIFO promise
	 *  chain — the audit+merge critical section runs one job at a time,
	 *  process-wide. globalThis for the same module-instance reason as
	 *  the run registries. */
	__lhAuditLock?: { tail: Promise<void> };
}

const lhGlobal = () => globalThis as typeof globalThis & LhExtractionGlobal;

/** THE RUN REGISTRIES live on globalThis, not module level — the
 *  turn-liveness lesson: Next dev compiles each route entry as its own
 *  module instance, so a module-level Map is a different object in the
 *  /api/activity route than in the pipeline's chat-handler instance —
 *  the status routes would read an always-empty registry. One process,
 *  one truth — the same idiom as the turn, wake, and abort registries
 *  (also makes the single-flight guard cross route instances). */
export function runs(): NonNullable<LhExtractionGlobal["__lhExtractionRuns"]> {
	return (lhGlobal().__lhExtractionRuns ??= { running: new Map(), inFlight: new Set(), lastStartedAt: 0 });
}

export function auditLock(): { tail: Promise<void> } {
	return (lhGlobal().__lhAuditLock ??= { tail: Promise.resolve() });
}

/** In-flight pipeline runs (oldest first) — the /api/graph/status payload. */
export function extractionStatuses(): RunningExtraction[] {
	return [...runs().running.values()].sort((a, b) => a.startedAt - b.startedAt);
}

export function hasActiveExtractions(): boolean {
	const r = runs();
	return r.inFlight.size > 0 || r.running.size > 0 || hasActiveTopicAssigns();
}
registerActiveWorkProbe("extraction", hasActiveExtractions);

/** True while a chat extraction is starting (inFlight) or registered in the run table. */
export function isChatExtractionRunning(chatId: string): boolean {
	const r = runs();
	return r.inFlight.has(chatId) || [...r.running.values()].some((run) => run.kind === "chat" && run.chatId === chatId);
}

/** True cancellation of the in-flight run for a chat (the dock's abort
 *  button): the pending model call receives the signal — the provider
 *  cancels the request, spend stops — and the run ends like a failure:
 *  nothing merged, nothing checkpointed, partial usage still persisted.
 *  A source may own several registry entries (one per chunk/batch) —
 *  aborting the source aborts EVERY job of its fan-out.
 *  Returns false when no run is in flight (idempotent no-op). */
export function abortExtraction(chatId: string): boolean {
	const jobs = [...runs().running.values()].filter((run) => run.chatId === chatId);
	for (const run of jobs) run.controller.abort();
	return jobs.length > 0;
}
