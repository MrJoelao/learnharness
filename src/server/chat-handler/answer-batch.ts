import type { TurnInput } from "../../core/input-events.ts";
import {
	isNeutralTailMarker,
	pluginQuestionResultMatches,
	pendingPluginQuestionOf,
	questionCallsOf,
	type LhMessage,
} from "../../core/native-messages.ts";
import { QUESTION_TOOLS } from "../../core/pending.ts";
import { readPluginQuestionMessageAnnotation, samePluginQuestionOccurrence, type PluginQuestionOccurrence } from "../../core/plugin-questions.ts";

type ToolResultMessage = Extract<LhMessage, { role: "toolResult" }>;
type AssistantMessage = Extract<LhMessage, { role: "assistant" }>;
type ToolCall = Extract<AssistantMessage["content"][number], { type: "toolCall" }>;
type QuestionAnnotation = ReturnType<typeof readPluginQuestionMessageAnnotation>;

/** The occurrence a final learner result answers, when the submitted result
 * really is that question's. */
function answeredOccurrence(messages: readonly LhMessage[], input: TurnInput, submitted: ToolResultMessage): PluginQuestionOccurrence | undefined {
	if (input.type === "answer") {
		const pending = questionCallsOf(messages).find(call => call.status === "answerable");
		if (pending?.toolCallId !== submitted.toolCallId || pending.tool !== submitted.toolName) return undefined;
		return { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool };
	}
	if (input.type !== "plugin-question-answer") return undefined;
	const target = pendingPluginQuestionOf(messages)?.occurrence;
	if (!target || !submitted.lhQuestionOccurrence || !samePluginQuestionOccurrence(target, submitted.lhQuestionOccurrence)) return undefined;
	return target;
}

/** Legacy results have no occurrence annotation; bind them by call id. */
function legacyResultMatches(result: LhMessage, call: ToolCall, annotation: QuestionAnnotation): boolean {
	return result.role === "toolResult" && result.toolCallId === call.id && result.toolName === call.name &&
		!result.lhQuestionOccurrence && (result.isError || (annotation.status === "absent" && (!(QUESTION_TOOLS as readonly string[]).includes(call.name) || result.details != null)));
}

function occurrenceOf(owner: AssistantMessage, contentIndex: number, call: ToolCall): PluginQuestionOccurrence {
	return { messageId: owner.id, contentIndex, toolCallId: call.id, toolName: call.name };
}

/** The one saved result of a sibling call in the batch, if it has exactly one. */
function siblingResult(owner: AssistantMessage, batch: { tail: readonly LhMessage[]; adjacent: readonly LhMessage[] }, contentIndex: number, call: ToolCall): LhMessage | undefined {
	const { tail, adjacent } = batch;
	const occurrence = occurrenceOf(owner, contentIndex, call);
	const annotation = readPluginQuestionMessageAnnotation(owner, contentIndex);
	const bound = annotation.status === "posed" || annotation.status === "unreadable";
	const results = bound ? tail.filter(result => pluginQuestionResultMatches(result, occurrence, annotation))
		: adjacent.filter(result => legacyResultMatches(result, call, annotation));
	if (results.length !== 1) return undefined;
	if (!bound && owner.content.some((other, index) => index !== contentIndex && other.type === "toolCall" && other.id === call.id && other.name === call.name)) return undefined;
	return results[0];
}

/** A final learner result can wake a whole tool batch, not just its call.
 * Supply exact source occurrences and already-saved results to ACP; the new
 * result stays in current input, outside the bounded historical handoff. */
export function nativeAnswerBatch(messages: readonly LhMessage[], input: TurnInput, appends: readonly LhMessage[]) {
	const submitted = appends[0];
	if (appends.length !== 1 || submitted?.role !== "toolResult") return;
	const target = answeredOccurrence(messages, input, submitted);
	if (!target) return;
	const ownerAt = messages.findIndex(message => message.id === target.messageId);
	const owner = messages[ownerAt];
	if (owner?.role !== "assistant") return;

	const tail = messages.slice(ownerAt + 1);
	// Legacy results have no occurrence annotation. Bind them only within
	// the adjacent batch, modulo the same neutral markers as continuation.
	const end = tail.findIndex(message => message.role !== "toolResult" && !isNeutralTailMarker(message));
	const adjacent = end < 0 ? tail : tail.slice(0, end);
	const calls: PluginQuestionOccurrence[] = [];
	const resultMessageIds: string[] = [];
	for (const [contentIndex, call] of owner.content.entries()) {
		if (call.type !== "toolCall") continue;
		const occurrence = occurrenceOf(owner, contentIndex, call);
		if (samePluginQuestionOccurrence(occurrence, target)) {
			calls.push(occurrence);
			continue;
		}
		const result = siblingResult(owner, { tail, adjacent }, contentIndex, call);
		if (!result) continue;
		calls.push(occurrence);
		resultMessageIds.push(result.id);
	}
	return { calls, resultMessageIds };
}
