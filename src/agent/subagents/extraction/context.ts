import type { ModelRole } from "../../../../config.ts";
import type { CallUsage } from "../../../core/contracts.ts";
import { emit } from "../../../core/events.ts";
import type { PiEngine } from "../../models.ts";
import { runs, type ExtractionKind, type ExtractionPhase, type RunningExtraction } from "./registry.ts";
import type { ExtractionPipelineDeps } from "./types.ts";

/** What every pipeline function needs: the injected deps plus the shared
 *  registries (runs() above — globalThis): every pipeline instance (route
 *  entries in dev, tests) sees the same runs, the same single-flight guard. */
export interface PipelineContext {
	deps: ExtractionPipelineDeps;
	running: Map<string, RunningExtraction>;
	inFlight: Set<string>;
}

export function createContext(deps: ExtractionPipelineDeps): PipelineContext {
	const { running, inFlight } = runs();
	return { deps, running, inFlight };
}

/** The registry row's identity-side fields: which door, its label, which chunk. */
export interface JobSource {
	id: string;
	kind: ExtractionKind;
	label?: string;
	part?: { i: number; n: number };
}

/** Stage-engine resolution: a direct test value wins; otherwise the
 *  engineFor chain (role override → slot → nothing, resolved FRESH per
 *  stage call server-side) — the job runner's exact treatment. undefined
 *  = the BYOK chain came up empty; the front-door guards turn that into
 *  an honest refusal. */
export function stageEngine(ctx: PipelineContext, role: ModelRole, override?: PiEngine): PiEngine | undefined {
	return override ?? ctx.deps.engineFor?.(role);
}

export function jobSignal(ctx: PipelineContext, jobKey: string): AbortSignal | undefined {
	return ctx.running.get(jobKey)?.controller.signal;
}

export function setPhase(
	ctx: PipelineContext,
	jobKey: string,
	phase: ExtractionPhase,
	src: Pick<JobSource, "kind" | "label" | "part">,
): void {
	const R = runs();
	const prev = ctx.running.get(jobKey);
	if (!prev) R.lastStartedAt = Math.max(Date.now(), R.lastStartedAt + 1);
	ctx.running.set(jobKey, {
		chatId: prev?.chatId ?? jobKey.split("#")[0]!,
		part: prev?.part ?? src.part, // phase changes never lose the part
		kind: src.kind,
		label: prev?.label ?? src.label, // phase changes never lose the label
		phase,
		startedAt: prev?.startedAt ?? R.lastStartedAt,
		usage: prev?.usage ?? {}, // phase changes never lose usage
		controller: prev?.controller ?? new AbortController(),
	});
	// Every phase transition announces the dock (push S5, 2026-10-02):
	// notify-after-write — the registry is the feed's truth.
	emit("activity-changed", {});
}

/** Run over (done, failed, aborted — every exit is a finally): the row
 *  leaves the feed. ONE seam for all delete sites so no exit path can
 *  miss the announce (push S5, 2026-10-02). */
export function finishExtraction(ctx: PipelineContext, jobKey: string): void {
	ctx.running.delete(jobKey);
	emit("activity-changed", {});
}

/** A chat run is over: drop the single-flight guard and every chat-kind
 *  registry row owned by chatId (both single-batch `chatId` and
 *  multi-batch `chatId#i` keys). */
export function releaseChat(ctx: PipelineContext, chatId: string): void {
	ctx.inFlight.delete(chatId);
	for (const [key, run] of ctx.running.entries()) {
		if (run.kind === "chat" && run.chatId === chatId) ctx.running.delete(key);
	}
	emit("activity-changed", {});
}

/** Re-key the catalog-preparation row as the source's first chunk job,
 *  retaining its controller and start time (no separate usage record). */
export function promotePreparingRow(ctx: PipelineContext, id: string, firstJobKey: string): void {
	const preparing = ctx.running.get(id);
	if (!preparing || firstJobKey === id) return;
	ctx.running.delete(id);
	ctx.running.set(firstJobKey, preparing);
}

/** Accumulate one billed step into the run's registry entry (live). */
export function recordStep(ctx: PipelineContext, jobKey: string, stage: "extractor" | "auditor", usage: CallUsage, model: string): void {
	const run = ctx.running.get(jobKey);
	if (!run) return; // not running (tests driving stages directly)
	run.usage[stage] ??= { model, steps: [] };
	run.usage[stage]!.steps.push(usage);
}
