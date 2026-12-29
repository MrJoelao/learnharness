/**
 * Native question scans: which question tool calls (builtin and plugin) the
 * record still owes the learner an answer for, and why a call is or is not
 * answerable. Pure reads over the record — nothing here appends.
 */

import type { AssistantMessage, ToolCall } from "@earendil-works/pi-ai";
import { ImmutableReadCache } from "../immutable-data.ts";
import { QUESTION_TOOLS, type PendingQuestion } from "../pending.ts";
import { ANTIGRAVITY_PROVIDER, ANTIGRAVITY_POSE_UNSYNCHRONIZED, ANTIGRAVITY_POSE_METADATA_UNAVAILABLE, antigravityPoseErrorId } from "../contracts/antigravity.ts";
import { parseQuestionInput } from "../tool-parts.ts";
import { readPluginQuestionMessageAnnotation, readPluginQuestionAnswer, readPluginQuestionCancellation, samePluginQuestionOccurrence, type PluginQuestionAnnotationRead, type PluginQuestionOccurrence, type PluginQuestionSnapshot } from "../plugin-questions.ts";
import type { PluginSubmissionOccurrence } from "../plugin-submissions.ts";
import type { LhMessage } from "../native-messages.ts";

/** Match host results to the exact occurrence. Neither a reused native id,
 * a temporary ack nor an arbitrary result grants answer authority. */
export function pluginQuestionResultMatches(
	message: LhMessage,
	occurrence: PluginQuestionOccurrence,
	annotation: PluginQuestionAnnotationRead,
): boolean {
	if (message.role !== "toolResult" || message.isError || message.toolCallId !== occurrence.toolCallId || message.toolName !== occurrence.toolName) return false;
	const cancellation = readPluginQuestionCancellation(message.details, annotation.status === "posed" ? annotation.snapshot : undefined);
	if (cancellation && samePluginQuestionOccurrence(cancellation.occurrence, occurrence)) {
		return annotation.status !== "unreadable" || !annotation.identity || cancellation.questionId === annotation.identity.questionId;
	}
	if (annotation.status !== "posed" || !message.lhQuestionOccurrence || !samePluginQuestionOccurrence(message.lhQuestionOccurrence, occurrence)) return false;
	return readPluginQuestionAnswer(message.details, annotation.snapshot) !== null;
}

export interface PluginQuestionCall {
	occurrence: PluginQuestionOccurrence;
	annotation: Exclude<PluginQuestionAnnotationRead, { status: "absent" }>;
	status: "answerable" | "unreadable" | "attempt" | "failed" | "streaming";
	/** Present only when canonical saved authority parsed successfully. */
	snapshot?: PluginQuestionSnapshot;
}

/** A host terminal error is bound to the exact AGY assistant occurrence,
 * never an arbitrary later assistant or an unrelated provider's question. */
export function nativePoseErrorSnapshot(entry: LhMessage): boolean {
	return entry.role === "assistant" && entry.provider === ANTIGRAVITY_PROVIDER && entry.stopReason === "error" && (entry.errorMessage === ANTIGRAVITY_POSE_UNSYNCHRONIZED || entry.errorMessage === ANTIGRAVITY_POSE_METADATA_UNAVAILABLE);
}
export function nativePoseBlocked(message: LhMessage, tail: readonly LhMessage[]): boolean {
	if (message.role !== "assistant" || message.provider !== ANTIGRAVITY_PROVIDER) return false;
	const errorId = antigravityPoseErrorId(message.id);
	return tail.some(entry => nativePoseErrorSnapshot(entry) && entry.id === errorId);
}

function nativePoseBlockedAfter(message: LhMessage, messages: readonly LhMessage[], startIndex: number): boolean {
	if (message.role !== "assistant" || message.provider !== ANTIGRAVITY_PROVIDER) return false;
	const errorId = antigravityPoseErrorId(message.id);
	for (let i = startIndex; i < messages.length; i++) {
		const entry = messages[i]!;
		if (entry.id === errorId && nativePoseErrorSnapshot(entry)) return true;
	}
	return false;
}

function pluginCallStatus(message: LhMessage & AssistantMessage, annotation: PluginQuestionCall["annotation"], blocked: boolean): PluginQuestionCall["status"] {
	if (blocked) return "failed";
	if (annotation.status === "posed") return "answerable";
	if (annotation.status === "unreadable") return "unreadable";
	if (message.stopReason === "error" || message.stopReason === "aborted") return "failed";
	return message.stopReason === "pending" ? "streaming" : "attempt";
}

function pluginQuestionCallsOfMessage(messages: readonly LhMessage[], index: number, message: LhMessage & AssistantMessage): PluginQuestionCall[] {
	const calls: PluginQuestionCall[] = [];
	let blocked: boolean | undefined;
	for (const [contentIndex, block] of message.content.entries()) {
		if (block.type !== "toolCall") continue;
		const annotation = readPluginQuestionMessageAnnotation(message, contentIndex);
		if (annotation.status === "absent") continue;
		const occurrence = { messageId: message.id, contentIndex, toolCallId: block.id, toolName: block.name };
		let matched = false;
		for (let j = index + 1; j < messages.length; j++) {
			if (pluginQuestionResultMatches(messages[j]!, occurrence, annotation)) {
				matched = true;
				break;
			}
		}
		if (matched) continue;
		blocked ??= nativePoseBlockedAfter(message, messages, index + 1);
		calls.push({ occurrence, annotation, status: pluginCallStatus(message, annotation, blocked), ...(annotation.status === "posed" ? { snapshot: annotation.snapshot } : {}) });
	}
	return calls;
}

function scanPluginQuestionCalls(messages: readonly LhMessage[]): PluginQuestionCall[] {
	const calls: PluginQuestionCall[] = [];
	for (let mi = messages.length - 1; mi >= 0; mi--) {
		const message = messages[mi]!;
		if (message.role === "assistant") calls.push(...pluginQuestionCallsOfMessage(messages, mi, message));
	}
	return calls;
}

/** Unresolved saved questions and visibility-only attempts, newest message
 * first and siblings in source order. Answered/cancelled occurrences are
 * omitted. Attempts (including failed ones) NEVER grant pending authority.
 * Unlike builtin history, saved plugin authority survives later assistants. */
const pluginQuestionHistory = new ImmutableReadCache<PluginQuestionCall[]>();
export function pluginQuestionCallsOf(messages: readonly LhMessage[]): PluginQuestionCall[] {
	return pluginQuestionHistory.read(messages, undefined, () => scanPluginQuestionCalls(messages));
}

/** Saved authority only; no current registry/tool-name lookup or live ack. */
export function pendingPluginQuestionOf(messages: readonly LhMessage[]): PluginQuestionSnapshot | undefined {
	return pluginQuestionCallsOf(messages).find(call => call.status === "answerable")?.snapshot;
}
export const danglingPluginQuestionOf = pendingPluginQuestionOf;

/** The pending-question gate (findPendingToolCall's native twin): the
 *  NEWEST assistant message's FIRST answerable question-tool call with no
 *  result in the tail — never a failed generation or malformed fragment. */
export function danglingQuestionOf(
	messages: readonly LhMessage[],
): { toolCallId: string; tool: string; input: unknown } | null {
	const question = questionCallsOf(messages).find(call => call.status === "answerable");
	return question ? { toolCallId: question.toolCallId, tool: question.tool, input: question.input } : null;
}

/** Unique native call ids are stable even when a live message's local id is
 * replaced by its persisted stamp. Only colliding ids need an occurrence-
 * qualified draft/reset key; this never changes stored ids or the wire. */
export function nativeSubmissionDraftKey(messages: readonly LhMessage[], occurrence: Pick<PluginSubmissionOccurrence, "messageId" | "contentIndex" | "toolCallId">): string {
	let occurrences = 0;
	for (const message of messages) {
		// A streamed c_ assistant can temporarily coexist with its saved
		// copy during append-only adoption. New live calls are already
		// uniquified; only settled history establishes reuse.
		if (message.role !== "assistant" || message.id.startsWith("c_")) continue;
		for (const call of message.content) {
			if (call.type === "toolCall" && call.id === occurrence.toolCallId) occurrences++;
		}
	}
	return occurrences > 1 ? JSON.stringify([occurrence.messageId, occurrence.contentIndex, occurrence.toolCallId]) : occurrence.toolCallId;
}

/** The same authority, retaining native boundaries for the client dock. */
export function pendingQuestionOf(messages: readonly LhMessage[]): PendingQuestion | null {
	// turn_end includes the temporary questionResult acknowledgement. The
	// view ignores it too: it is NOT the learner's answer. Exclude it only
	// from client authority, leaving persisted/server result policy intact.
	const question = questionCallsOf(messages.filter(message => !isLiveQuestionPlaceholder(message))).find(call => call.status === "answerable");
	if (!question) return null;
	return {
		toolCallId: question.toolCallId, tool: question.tool, input: question.input,
		messageId: question.messageId, contentIndex: question.contentIndex,
		key: nativeSubmissionDraftKey(messages, question),
	};
}

/** Only the transient c_ result with the questionResult contract qualifies.
 * Real answers have details; errors/aborts remain resolving results. A saved
 * null result is not reinterpreted by this client-only compatibility seam. */
function isLiveQuestionPlaceholder(message: LhMessage): boolean {
	if (message.role !== "toolResult") return false;
	const transient = message.id.startsWith("c_") && !message.isError && message.details === null;
	return transient && (QUESTION_TOOLS as readonly string[]).includes(message.toolName);
}

export interface QuestionCall extends Omit<PendingQuestion, "key"> {
	status: "streaming" | "answerable" | "malformed" | "failed";
}

function questionCallStatus(assistant: LhMessage & AssistantMessage, block: ToolCall, blocked: boolean): QuestionCall["status"] {
	if (blocked || assistant.stopReason === "error" || assistant.stopReason === "aborted") return "failed";
	if (assistant.stopReason === "pending") return "streaming";
	return assistant.stopReason === "length" || block.argumentsError || !parseQuestionInput(block.name, block.arguments) ? "malformed" : "answerable";
}

function unansweredQuestionCalls(messages: readonly LhMessage[], index: number, assistant: LhMessage & AssistantMessage): QuestionCall[] {
	const answered = new Set<string>();
	for (let j = index + 1; j < messages.length; j++) {
		const m = messages[j]!;
		if (m.role === "toolResult") answered.add(m.toolCallId);
	}
	const calls: QuestionCall[] = [];
	let blocked: boolean | undefined;
	for (const [contentIndex, block] of assistant.content.entries()) {
		if (block.type !== "toolCall" || !(QUESTION_TOOLS as readonly string[]).includes(block.name) || answered.has(block.id)) continue;
		if (readPluginQuestionMessageAnnotation(assistant, contentIndex).status !== "absent") continue;
		blocked ??= nativePoseBlockedAfter(assistant, messages, index + 1);
		calls.push({ toolCallId: block.id, tool: block.name, input: block.arguments,
			messageId: assistant.id, contentIndex, status: questionCallStatus(assistant, block, blocked) });
	}
	return calls;
}

/** Newest native assistant only; siblings remain in call order. No result
 * alone is NOT proof of a posed question: failed generations never execute
 * their calls, and older records can contain truncated/unvalidated inputs. */
export function questionCallsOf(messages: readonly LhMessage[]): QuestionCall[] {
	for (let mi = messages.length - 1; mi >= 0; mi--) {
		const assistant = messages[mi]!;
		if (assistant.role !== "assistant") continue;
		// A host error closes only the historical native pose it names. It
		// must not suppress an unrelated newer assistant's question.
		if (nativePoseErrorSnapshot(assistant)) {
			let closesEarlierPose = false;
			for (let j = 0; j < mi; j++) {
				const owner = messages[j]!;
				if (owner.role === "assistant" && owner.provider === ANTIGRAVITY_PROVIDER && antigravityPoseErrorId(owner.id) === assistant.id) {
					closesEarlierPose = true;
					break;
				}
			}
			if (closesEarlierPose) continue;
		}
		return unansweredQuestionCalls(messages, mi, assistant); // never revive older calls, even when this message has none
	}
	return [];
}

/** Background wakes must still wait for an explicit learner action when a
 * question is unusable. Releasing the composer is not permission to retry. */
export function hasUnresolvedQuestion(messages: readonly LhMessage[]): boolean {
	return questionCallsOf(messages).length > 0 || pluginQuestionCallsOf(messages).some(call => call.status === "answerable" || call.status === "unreadable");
}

/** Client placeholders are loop acknowledgements, not learner answers. */
export function malformedQuestionsOf(messages: readonly LhMessage[]): QuestionCall[] {
	return questionCallsOf(messages.filter(message => !isLiveQuestionPlaceholder(message))).filter(call => call.status === "malformed");
}
