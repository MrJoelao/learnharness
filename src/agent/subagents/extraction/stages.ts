import type { Usage } from "@earendil-works/pi-ai";

import type { PiEngine } from "../../models.ts";
import type { AnyAgentTool } from "../../tool-execute.ts";
import type { AuditVerdicts, SessionFindings } from "../../../core/contracts.ts";
import { runSubmitAgent, healStringifiedArrays } from "../submit-agent.ts";
import { AUDITOR_INSTRUCTIONS, EXTRACTOR_INSTRUCTIONS, NOTES_EXTRACTOR_INSTRUCTIONS } from "./prompts.ts";
import {
	asSessionFindings,
	auditSchema,
	fillAudit,
	fillFindings,
	fillNotesFindings,
	findingsSchema,
	sessionFindingsSchema,
	validateFindingsChains,
	validateSessionAnchors,
	type FindingsSubmit,
	type SessionFindingsSubmit,
} from "./schemas.ts";

export type StepReporter = (usage: Usage, model: string, step: number, finishReason: string, tools: string) => void;

/** What every stage run shares. `sourceId` is the debug recorder key: the
 *  run's ledger key (the chat's chatId for chat runs, the src id for notes). */
export interface StageRun {
	engine: PiEngine | undefined;
	sourceId: string;
	prompt: string;
	signal: AbortSignal | undefined;
	onStep: StepReporter;
}

/** The extractor's graph namespace: every id it may reference in a chain. */
export interface ExtractorRun extends StageRun {
	existingIds: ReadonlySet<string>;
}

/** The session door also pins the anchor boundary: `batchIds` — the CURRENT
 *  batch's teacher-prose message ids — every submitted messageId must name
 *  one of them (validateSessionAnchors at the submit seam). */
export interface SessionExtractorRun extends ExtractorRun {
	batchIds: ReadonlySet<string>;
}

export interface AuditorRun extends StageRun {
	tools: Record<string, AnyAgentTool>;
}

const sharedSubmitOptions = (run: StageRun) => ({
	chatId: run.sourceId,
	prompt: run.prompt,
	engine: run.engine,
	signal: run.signal,
	onStep: run.onStep,
	prepareArguments: healStringifiedArrays,
});

/** The extractor over ONE session transcript (the chat front door).
 *  Chains in (the wire), chains out (the store); validation runs at the
 *  submit seam over the MIXED namespace (local ids + existing graph ids)
 *  plus the session anchor law (messageId in the current batch). */
export function runSessionExtractor(run: SessionExtractorRun): Promise<SessionFindings> {
	return runSubmitAgent<SessionFindingsSubmit>({
		...sharedSubmitOptions(run),
		role: "extractor",
		toolName: "submit_findings",
		toolDescription: "Submit the session findings.",
		parameters: sessionFindingsSchema,
		fill: fillFindings,
		validate: (value) => validateSessionAnchors(value, run.batchIds) ?? validateFindingsChains(value, run.existingIds),
		systemPrompt: EXTRACTOR_INSTRUCTIONS,
		neverSubmitted: "the extractor never submitted findings",
	}).then(asSessionFindings);
}

/** The extractor over ONE source of raw personal notes (the format-agnostic
 *  front door): same single-submit shape, notes-mode prompt + schema —
 *  the BASE wire (no messageId: notes have no passages, and a stray one
 *  is stripped at the fill seam). */
export function runNotesExtractor(run: ExtractorRun): Promise<SessionFindings> {
	return runSubmitAgent<FindingsSubmit>({
		...sharedSubmitOptions(run),
		role: "extractor",
		toolName: "submit_findings",
		toolDescription: "Submit the notes findings.",
		parameters: findingsSchema,
		fill: fillNotesFindings,
		validate: (value) => validateFindingsChains(value, run.existingIds),
		systemPrompt: NOTES_EXTRACTOR_INSTRUCTIONS,
		neverSubmitted: "the extractor never submitted findings",
	}).then(asSessionFindings);
}

/** The auditor — one shape for both front doors. An agentic loop:
 *  graph-exploration tools plus the one submit call. */
export function runAuditor(run: AuditorRun): Promise<AuditVerdicts> {
	return runSubmitAgent({
		...sharedSubmitOptions(run),
		role: "auditor",
		toolName: "submit_review",
		toolDescription: "Submit the identity verdicts ONLY (links) — never the propositions themselves.",
		parameters: auditSchema,
		fill: fillAudit,
		systemPrompt: AUDITOR_INSTRUCTIONS,
		neverSubmitted: "the auditor never submitted a review",
		extraTools: run.tools,
	});
}
