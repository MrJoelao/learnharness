import * as crypto from "node:crypto";
import { FACTORY_SETTINGS } from "../../../core/settings.ts";
import { mergeFindings, type EmissionStats } from "../../../core/graph.ts";
import { isRestoreBlocked } from "../../../core/restore-gate.ts";
import { NotesImportError, abortError, formatExtractionError, isAbortError, isRefusal } from "./errors.ts";
import { finishExtraction, jobSignal, promotePreparingRow, setPhase, type JobSource, type PipelineContext } from "./context.ts";
import { addStats, aggregateJobs, runJob, settleInOrder } from "./jobs.ts";
import { refuseIfStagesUnready } from "./readiness.ts";
import type { RunningExtraction } from "./registry.ts";
import { auditAndMerge, extract, startTopicAssign } from "./steps.ts";
import type { NotesImportInput } from "./types.ts";
import { chunkNotes, notesView } from "./views.ts";

const EMPTY_STATS = (): EmissionStats => ({ nodes: 0, chains: 0 });

interface NotesRun {
	id: string;
	filePath: string;
	text: string;
	importedAt: string;
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** One chunk: a standalone extract → audit → merge, so no single call
 *  carries a whole large file. Each merge is captured into `mergedStats`
 *  BEFORE layout/usage can fail. */
function runNotesChunk(
	ctx: PipelineContext,
	run: NotesRun,
	chunk: string,
	part: JobSource["part"],
	mergedStats: EmissionStats,
): Promise<EmissionStats> {
	const { id, filePath, importedAt } = run;
	const src: JobSource = { id, kind: "notes", label: filePath, part };
	// Keep the actual signal after runJob tears down its registry row:
	// usage persistence can throw and mask the body's AbortError.
	let chunkSignal: AbortSignal | undefined;
	return runJob(ctx, src, async (jobKey) => {
		setPhase(ctx, jobKey, "extracting", src);
		chunkSignal = jobSignal(ctx, jobKey);
		const findings = await extract(ctx, jobKey, id, { door: "notes", view: notesView({ filePath, text: chunk, part }) });
		return auditAndMerge(ctx, jobKey, src, findings, (auditResult) => {
			const merged = mergeFindings(id, findings, auditResult, { chatStore: ctx.deps.chatStore, graphStore: ctx.deps.graphStore }, { foldedAt: importedAt });
			addStats(mergedStats, merged);
			return merged;
		});
	}).catch((err: unknown) => {
		// Notes-only: never start a fresh chunk after user cancellation,
		// even when usage cleanup replaced the original abort rejection.
		// Keep the secondary failure visible in the final import error.
		if (!chunkSignal?.aborted || isAbortError(err)) throw err;
		throw abortError(`Notes import aborted; job cleanup failed: ${errorMessage(err)}`, { cause: err });
	});
}

/** Completion is a chunk-status contract, never a node-count test.
 *  Zero findings (and an empty file after the readiness gate) are valid. */
function importIncomplete(settled: PromiseSettledResult<EmissionStats>[], chunkCount: number, mergedStats: EmissionStats): NotesImportError | null {
	const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === "rejected");
	if (rejected.length === 0 && settled.length === chunkCount) return null;
	const aborted = rejected.some((r) => isAbortError(r.reason));
	const outcome = aborted ? "aborted" : settled.some((r) => r.status === "fulfilled") ? "partial" : "failed";
	const details = rejected.map((r) => errorMessage(r.reason)).join("; ");
	return new NotesImportError(outcome, mergedStats, details || "Notes import did not complete");
}

async function runNotesExtraction(ctx: PipelineContext, run: NotesRun): Promise<EmissionStats> {
	const { id } = run;
	// importNotes owns the source exclusion, including metadata and cleanup.
	const t0 = performance.now();
	const mergedStats = EMPTY_STATS();
	try {
		const chunkTokens = ctx.deps.getChunkTokens?.() ?? FACTORY_SETTINGS.graph.extractionChunkTokens;
		const chunks = chunkNotes(run.text, chunkTokens);
		console.info(
			`[extraction ${id}] notes pipeline start (${run.filePath}) — ${chunks.length} chunk(s) of ≤${chunkTokens} tok`,
		);
		// Chunks run STRICTLY IN ORDER, each extractor continuing the
		// source's digest; the part rides the registry entry (feed suffix
		// "· i/N") only when the file actually chunked.
		const settled = await settleInOrder(chunks, (chunk, index) => {
			const part = chunks.length > 1 ? { i: index + 1, n: chunks.length } : undefined;
			// The preparation row becomes the first real chunk.
			if (index === 0 && part) promotePreparingRow(ctx, id, `${id}#1`);
			return runNotesChunk(ctx, run, chunk, part, mergedStats);
		});
		const stats = aggregateJobs(id, settled);
		const incomplete = importIncomplete(settled, chunks.length, mergedStats);
		if (incomplete) throw incomplete;
		console.info(
			`[extraction ${id}] merged: ${stats.nodes} nodes, ${stats.chains ?? 0} chains ` +
				`(${Math.round(performance.now() - t0)}ms total, ${chunks.length} chunk job(s))`,
		);
		if (stats.nodes > 0) startTopicAssign(ctx, id);
		return stats;
	} catch (err) {
		console.error(`[extraction ${id}] notes pipeline failed (${Math.round(performance.now() - t0)}ms):`, err);
		if (err instanceof NotesImportError || isRefusal(err)) throw err;
		throw new NotesImportError(isAbortError(err) ? "aborted" : "failed", mergedStats, errorMessage(err), { cause: err });
	}
}

/** Catalog preparation is part of the SAME source exclusion, before
 *  readiness or placement. Advertise its queued row so graph/source
 *  deletion and the activity abort route see an import even when its
 *  source record does not yet exist. Cancellation is write-free. */
function prepareNotesImport(ctx: PipelineContext, id: string, filePath: string): Promise<void> | undefined {
	let preparation: Promise<void> | undefined;
	let preparing: RunningExtraction;
	try {
		preparation = ctx.deps.prepareStages?.();
		if (!preparation) return undefined;
		setPhase(ctx, id, "queued", { kind: "notes", label: filePath });
		preparing = ctx.running.get(id)!;
	} catch (err) {
		throw new NotesImportError("failed", EMPTY_STATS(), formatExtractionError(err), { cause: err });
	}
	return awaitNotesPreparation(preparation, preparing);
}

async function awaitNotesPreparation(preparation: Promise<void>, preparing: RunningExtraction): Promise<void> {
	try {
		await preparation;
	} catch (err) {
		if (!preparing.controller.signal.aborted) {
			throw new NotesImportError("failed", EMPTY_STATS(), formatExtractionError(err), { cause: err });
		}
	}
	if (preparing.controller.signal.aborted) {
		throw new NotesImportError("aborted", EMPTY_STATS(), "Notes import cancelled before admission.");
	}
}

/** Every explicit import processes the whole file. Identity, source digest,
 * auditor and usage history remain source-scoped; this is not exactly-once. */
export async function importNotes(ctx: PipelineContext, input: NotesImportInput, onAdmitted?: () => void): Promise<EmissionStats> {
	if (isRestoreBlocked()) throw new NotesImportError("aborted", EMPTY_STATS(), "Restore in progress");
	const id = `src_${crypto.createHash("sha256").update(input.filePath).digest("hex").slice(0, 12)}`;
	// Acquire BEFORE placement and source upsert: overlapping contents must not alter metadata.
	if (ctx.inFlight.has(id)) {
		throw new NotesImportError("busy", EMPTY_STATS(), "This file is already being imported. Try again when it finishes.");
	}
	ctx.inFlight.add(id);
	try {
		const preparation = prepareNotesImport(ctx, id, input.filePath);
		if (preparation) await preparation;
		// Both readiness refusals and busy refusals precede persistent writes.
		refuseIfStagesUnready(ctx);
		onAdmitted?.();
		const importedAt = new Date().toISOString();
		ctx.deps.graphStore.upsertSource({ id, filePath: input.filePath, importedAt });
		return await runNotesExtraction(ctx, { id, ...input, importedAt });
	} catch (err) {
		if (err instanceof NotesImportError || isRefusal(err)) throw err;
		throw new NotesImportError("failed", EMPTY_STATS(), errorMessage(err), { cause: err });
	} finally {
		ctx.inFlight.delete(id);
		finishExtraction(ctx, id); // includes unadmitted preparation and empty files
	}
}
