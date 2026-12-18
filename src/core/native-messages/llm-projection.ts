/**
 * AgentMessage[] → the provider wire: the agent's convertToLlm, the ONE
 * place model-facing decisions live (see the header of ../native-messages.ts).
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ImageContent, Message, TextContent, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { readPluginProblemSubmission } from "../plugin-problems.ts";
import { readPluginQuestionMessageAnnotation } from "../plugin-questions.ts";
import { activeCompactionOf, keptIndexFor } from "../compaction.ts";
import { expandCitationsForModel } from "../citations.ts";
import type { LhMarkerMessage, LhMessage } from "../native-messages.ts";
import { nativeAnswerContent, resultIdsFrom } from "./record-primitives.ts";
import { pluginQuestionResultMatches } from "./question-calls.ts";

/** The hard-invariant wording for an aborted turn's unanswered calls —
 *  carried over verbatim from the pre-native era so the model's view
 *  never drifted. */
export const INTERRUPTED_TEXT =
	"The question was interrupted — the learner never answered; continue without holding a result for it.";

function expandUserCitations(message: UserMessage): UserMessage {
	if (typeof message.content === "string") return { ...message, content: expandCitationsForModel(message.content) };
	return { ...message, content: message.content.map((block) => (block.type === "text" ? { ...block, text: expandCitationsForModel(block.text) } : block)) };
}

/** THE COMPACTION CUT (owner round 14, 2026-10-05): the ACTIVE marker
 * (the newest — chained compactions rule last) names the first kept
 * message; everything before it is replaced by the marker's content
 * (header + summary) rendered ONCE, up top. All compaction markers
 * in the retained tail are then skipped, including older summaries
 * whose stored positions still lie after the cut. A cut naming a
 * missing id degrades honestly (everything renders — never throw). */
function compactionCut(lhMessages: readonly LhMessage[]): { start: number; head: Message | null } {
	const active = activeCompactionOf(lhMessages);
	if (!active) return { start: 0, head: null };
	const kept = keptIndexFor(lhMessages, active);
	if (kept <= 0) return { start: 0, head: null };
	return {
		start: kept,
		head: { role: "user", content: [{ type: "text", text: active.content }], timestamp: active.timestamp },
	};
}

/** THE LEADING SYSTEM MESSAGE IS REQUEST CHROME, NEVER COMPACTABLE
 * PAYLOAD (the OpenRouter no-tools incident, owner 2026-10-05):
 * pi-agent-core's Agent seeds a SystemMessage carrying the system
 * prompt AND the tool declarations at state.messages[0]
 * (createInitialSystemMessage — "messages declare the provider-visible
 * loadout"). The record never persists it (ui-stream's settleWith
 * filters the role), so RECORD-path callers never see it — but the
 * Agent's convertToLlm DOES. The cut slices the RECORD's history;
 * when [0] is the chrome it must carry through AHEAD of the
 * compaction head, exactly as pi's own prepareRequest re-applies
 * context.systemPrompt + context.tools around its projection. */
function leadingSystemMessage(messages: readonly AgentMessage[]): Message | null {
	return (messages[0] as { role?: string } | undefined)?.role === "system" ? (messages[0] as Message) : null;
}

/** UI-only markers: plan blocks, and problem dismissals (the
 * synthesized conclude pair carries the model's face).
 * Empty side markers carry no model-facing exchange.
 * The head supersedes every compaction marker, not only its own
 * stored position. Without a resolved head, preserve the existing
 * full-history fallback, including the summary text. */
function isModelHiddenMarker(marker: LhMarkerMessage, head: Message | null): boolean {
	if (marker.customType === "plan-block" || marker.customType === "problem-dismissed") return true;
	if (marker.customType === "side-question" && !marker.content) return true;
	return marker.customType === "compaction" && head !== null;
}

function markerContent(marker: LhMarkerMessage): string | (TextContent | ImageContent)[] {
	const problemSubmission = marker.customType === "plugin-problem-submission" ? readPluginProblemSubmission(marker.details) : null;
	if (problemSubmission) return nativeAnswerContent(marker.content, { answer: problemSubmission.images?.submission, thinking: problemSubmission.images?.thinking });
	const text = marker.customType === "practice-thinking" || marker.customType === "side-question" ? expandCitationsForModel(marker.content) : marker.content;
	const images = marker.customType === "practice-thinking" ? (marker.details as { images?: ImageContent[] } | null)?.images ?? [] : [];
	return [{ type: "text", text }, ...images];
}

/** Strip app-only id/CLI context metadata: the wire carries the native shape only.
 * Learner citations are links in the record; the wire carries them
 * expanded (core/citations.ts) — the one model-facing rewrite. */
function wireMessage(m: AgentMessage): Message {
	const { id: _id, cliContextWindow: _cliContextWindow, cliContextUsed: _cliContextUsed, lhQuestions: _lhQuestions, lhQuestionOccurrence: _lhQuestionOccurrence, ...native } = m as LhMessage;
	return native.role === "user" ? expandUserCitations(native as UserMessage) : (native as Message);
}

/** Repair unanswered calls from completed generations, not calls in
 * failed generations. Pi filters error/aborted assistants itself;
 * adding results for their unexecuted calls would leave orphans. */
function interruptedResultsFor(messages: readonly AgentMessage[], index: number): ToolResultMessage[] {
	const m = messages[index]!;
	const assistant = m as AssistantMessage;
	if (assistant.stopReason === "error" || assistant.stopReason === "aborted") return [];
	const calls = assistant.content.filter((b) => b.type === "toolCall");
	if (calls.length === 0) return [];
	const tail = messages.slice(index + 1);
	const answered = resultIdsFrom(tail);
	const results: ToolResultMessage[] = [];
	for (const call of calls) {
		const contentIndex = assistant.content.indexOf(call);
		const annotation = readPluginQuestionMessageAnnotation(m, contentIndex);
		const occurrence = { messageId: (m as LhMessage).id, contentIndex, toolCallId: call.id, toolName: call.name };
		const isAnswered = annotation.status === "absent" || annotation.status === "attempt"
			? answered.has(call.id)
			: tail.some(result => pluginQuestionResultMatches(result as LhMessage, occurrence, annotation));
		if (isAnswered) continue;
		results.push({
			role: "toolResult",
			toolCallId: call.id,
			toolName: call.name,
			content: [{ type: "text", text: INTERRUPTED_TEXT }],
			isError: false,
			timestamp: assistant.timestamp,
		});
	}
	return results;
}

/**
 * AgentMessage[] → the provider wire (the agent's convertToLlm — required
 * by pi-agent-core's loop config, the ONE place model-facing decisions
 * live):
 *
 * - user / assistant / toolResult pass through VERBATIM — signatures,
 *   usage, provider stamps all native — minus our record-`id` field.
 * - markers flatten to a user message carrying their content (the
 *   canonical text single-sourced in core/contracts); plan blocks are
 *   UI-only and filtered.
 * - dangling calls from successfully generated assistant messages (for
 *   example, an unanswered question) get a synthesized interrupted result.
 *   Error/aborted generations do not: Pi drops those assistant messages,
 *   so manufacturing their results would leave orphan results on the wire.
 *
 * Contract (pi-agent-core): never throws — an unknown shape passes
 * through untouched rather than killing the loop.
 */
export function toLlmMessages(messages: readonly AgentMessage[]): Message[] {
	const { start, head } = compactionCut(messages as readonly LhMessage[]);
	const leading = leadingSystemMessage(messages);
	const out: Message[] = [];
	if (leading) out.push(leading);
	if (head) out.push(head);
	for (let i = leading ? Math.max(start, 1) : start; i < messages.length; i++) {
		const m = messages[i]!;
		const role = (m as { role?: string }).role;
		if (role === "custom") {
			const marker = m as LhMarkerMessage;
			if (!isModelHiddenMarker(marker, head)) out.push({ role: "user", content: markerContent(marker), timestamp: marker.timestamp });
			continue;
		}
		out.push(wireMessage(m));
		if (role === "assistant") out.push(...interruptedResultsFor(messages, i));
	}
	return out;
}
