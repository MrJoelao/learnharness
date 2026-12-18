/**
 * Native practice-problem scans: which problem call is active, what the
 * agent filled into it, and whether a dismissal still waits for its
 * conclude synthesis. Pure reads over the record.
 */

import type { AssistantMessage } from "@earendil-works/pi-ai";
import { pluginProblemForCall, type PluginProblemSnapshot } from "../plugin-problems.ts";
import type { PluginSubmissionOccurrence } from "../plugin-submissions.ts";
import type { LhMessage } from "../native-messages.ts";
import { cleanToolCallIds } from "./record-primitives.ts";
import { nativePoseBlocked } from "./question-calls.ts";

// ─── practice sessions (owner, 2026-10-04) ───────────────────────────────────

/** The practice agent's two tools (the conclude-before-next-problem gate's
 *  vocabulary — the tool-execute layer owns the tools themselves). */
export const PRACTICE_PROBLEM_TOOL = "problem";
export const PRACTICE_CONCLUDE_TOOL = "conclude";

type AssistantRecord = LhMessage & AssistantMessage;
type ProblemInput = { statement?: unknown; mode?: unknown; target?: unknown; modelSolution?: unknown };
type ActiveProblemCall = { occurrence: PluginSubmissionOccurrence; input: unknown; pluginProblem?: PluginProblemSnapshot };

/** Common practice pose recognition, independent of the currently enabled plugins. */
export function practiceProblemForCall(messages: readonly LhMessage[], occurrence: PluginSubmissionOccurrence): { input: unknown; pluginProblem?: PluginProblemSnapshot } | null {
	const owner = messages.find(message => message.id === occurrence.messageId && message.role === "assistant") as (AssistantMessage & { id: string }) | undefined;
	const call = owner?.content[occurrence.contentIndex];
	if (call?.type !== "toolCall" || call.id !== occurrence.toolCallId || call.name !== occurrence.toolName) return null;
	if (call.name === PRACTICE_PROBLEM_TOOL) return { input: call.arguments };
	const pluginProblem = pluginProblemForCall(messages, occurrence);
	return pluginProblem ? { input: pluginProblem.input, pluginProblem } : null;
}

/** The conclusion reveals the solution committed by the newest clean pose
 * BEFORE this physical conclude call, never a later pose in the same batch.
 * Legacy conclude-only solutionReveal fallback remains owned by the card. */
export function modelSolutionForConclude(
	messages: readonly LhMessage[],
	concludeCallId: string,
): string | undefined {
	const input = problemInputForConclude(messages, concludeCallId);
	return typeof input?.modelSolution === "string" ? input.modelSolution : undefined;
}

function callIndexIn(message: LhMessage, callId: string): number {
	return message.role === "assistant" ? message.content.findIndex(block => block.type === "toolCall" && block.id === callId) : -1;
}

/** The newest clean pose at or before `lastIndex` of one assistant message. */
function newestCleanPoseIn(messages: readonly LhMessage[], assistant: AssistantRecord, lastIndex: number, clean: ReadonlySet<string>): { input: unknown } | null {
	for (let bi = lastIndex; bi >= 0; bi--) {
		const block = assistant.content[bi]!;
		if (block.type !== "toolCall" || !clean.has(block.id)) continue;
		const problem = practiceProblemForCall(messages, { messageId: assistant.id, contentIndex: bi, toolCallId: block.id, toolName: block.name });
		if (problem) return problem;
	}
	return null;
}

/** The full pose-side fold (owner round 17, 2026-10-06 — observability):
 * EVERYTHING the agent filled into the problem call — mode, target ids,
 * statement, the committed solution — joined onto the conclude part so
 * the card's collapsible "agent's data" drawer renders pure. Same walk
 * and refusal law as the reveal: a pose the record never acked (a
 * refused call) folds nothing. */
export function problemInputForConclude(
	messages: readonly LhMessage[],
	concludeCallId: string,
): ProblemInput | undefined {
	const concludeMessageIndex = messages.findIndex(m => callIndexIn(m, concludeCallId) >= 0);
	if (concludeMessageIndex < 0) return undefined;
	const clean = cleanToolCallIds(messages);
	for (let mi = concludeMessageIndex; mi >= 0; mi--) {
		const m = messages[mi]!;
		if (m.role !== "assistant") continue;
		const lastIndex = mi === concludeMessageIndex ? callIndexIn(m, concludeCallId) - 1 : m.content.length - 1;
		const problem = newestCleanPoseIn(messages, m, lastIndex, clean);
		if (problem) return (problem.input ?? undefined) as ProblemInput | undefined;
	}
	return undefined;
}

export function activeProblemOf(
	messages: readonly LhMessage[],
	/** Spoiler protection still considers an unresolved blocked pose private. */
	includeBlocked = false,
): { toolCallId: string; input: unknown; pluginProblem?: PluginProblemSnapshot } | null {
	const active = activeProblemCallOf(messages, includeBlocked);
	return active ? { toolCallId: active.occurrence.toolCallId, input: active.input, ...(active.pluginProblem ? { pluginProblem: active.pluginProblem } : {}) } : null;
}

/** Exact source of the same clean activation selected by activeProblemOf. */
export function activeProblemOccurrenceOf(messages: readonly LhMessage[], includeBlocked = false): PluginSubmissionOccurrence | null {
	return activeProblemCallOf(messages, includeBlocked)?.occurrence ?? null;
}

type AssistantVerdict = { done: false } | { done: true; call: ActiveProblemCall | null };

/** One assistant message's say, newest block first: a clean conclude frees,
 * a clean pose activates; errored/dangling calls did not go through. */
function activeProblemVerdict(messages: readonly LhMessage[], mi: number, assistant: AssistantRecord, clean: ReadonlySet<string>, includeBlocked: boolean): AssistantVerdict {
	for (let bi = assistant.content.length - 1; bi >= 0; bi--) {
		const block = assistant.content[bi]!;
		if (block.type !== "toolCall") continue;
		if (block.name === PRACTICE_CONCLUDE_TOOL) {
			if (clean.has(block.id)) return { done: true, call: null }; // a CLEAN conclude frees
			continue; // errored/dangling conclude: the free never happened
		}
		const occurrence = { messageId: assistant.id, contentIndex: bi, toolCallId: block.id, toolName: block.name };
		const problem = practiceProblemForCall(messages, occurrence);
		if (!problem || !clean.has(block.id)) continue; // errored/dangling pose — it did not go through; keep scanning
		const blocked = !includeBlocked && nativePoseBlocked(assistant, messages.slice(mi + 1));
		return { done: true, call: blocked ? null : { occurrence, ...problem } };
	}
	return { done: false };
}

function activeProblemCallOf(messages: readonly LhMessage[], includeBlocked = false): ActiveProblemCall | null {
	// HONEST ACTIVATION (owner ruling, 2026-10-05 — the BKT incident):
	// calls count only through their RESULTS — a problem activates on its
	// clean ack, a conclude frees on its clean ack; errored and dangling
	// calls are skipped ("either it goes through or it doesn't").
	const clean = cleanToolCallIds(messages);
	for (let mi = messages.length - 1; mi >= 0; mi--) {
		const m = messages[mi]!;
		if (m.role === "custom" && m.customType === "problem-dismissed") return null;
		if (m.role !== "assistant") continue;
		const verdict = activeProblemVerdict(messages, mi, m, clean, includeBlocked);
		if (verdict.done) return verdict.call;
	}
	return null;
}

/** Does this assistant message settle a pending dismissal? A CLEAN conclude
 * does; so does any CLEAN native/plugin pose (it supersedes the dismissal).
 * Errored/dangling calls never happened. */
function settlesDismissal(messages: readonly LhMessage[], assistant: AssistantRecord, clean: ReadonlySet<string>): boolean {
	return assistant.content.some((block, contentIndex) =>
		block.type === "toolCall" && clean.has(block.id) && (block.name === PRACTICE_CONCLUDE_TOOL ||
			practiceProblemForCall(messages, { messageId: assistant.id, contentIndex, toolCallId: block.id, toolName: block.name }) !== null));
}

/** Is a problem-dismissal marker waiting for its conclude synthesis? The
 *  text/continue appends read this: the pair rides the user's next input
 *  (input-events). Newest-marker-wins scan: the first dismissal marker or
 *  conclude call from the end decides. */
export function pendingProblemDismissalOf(messages: readonly LhMessage[]): string | null {
	const clean = cleanToolCallIds(messages);
	for (let mi = messages.length - 1; mi >= 0; mi--) {
		const m = messages[mi]!;
		if (m.role === "custom" && m.customType === "problem-dismissed") {
			return (m.details as { problemCallId?: unknown }).problemCallId as string;
		}
		if (m.role === "assistant" && settlesDismissal(messages, m, clean)) return null;
	}
	return null;
}
