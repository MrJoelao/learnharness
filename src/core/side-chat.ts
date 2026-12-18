/**
 * SIDE QUESTIONS: #487's durable threads and quoted visible-lesson model
 * context, combined with #451's shared floating companion and selection.
 *
 * One explanation and its associated question share a tool-less helper
 * conversation. UI history lives in `ChatRecord.sideChats`; main requests
 * append every thread's newly observed exchanges to native history. Published
 * text never changes; later replies and continuations arrive as new entries.
 *
 * This module is the pure half: input validation, thread lookup, and the
 * side model's view of the lesson. The lesson is handed over as a QUOTED
 * DOCUMENT inside the first user turn, never as the model's own history —
 * a forked transcript reads the teacher's words as its own and gets
 * role-confused (the 2026-09-27 side-chat ideation finding).
 *
 * SPOILER RULE (owner, 2026-11-02): the open check (an answerable question
 * call with no result) and the active practice problem appear WITHOUT their
 * hidden half — no answer key, explanation, committed answer or model
 * solution. Answered checks and concluded problems appear in full.
 *
 * Browser-safe: pure logic + types, no node builtins.
 */

import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { SideChatAnchor, SideChatMessage, SideChatThread } from "./contracts/chat.ts";
import type { LhMessage } from "./native-messages.ts";
import { callProse, failedOutputCallIds, newMessageId } from "./native-messages.ts";
import { randomHex } from "./random-id.ts";
import { citationsToReadableText } from "./citations.ts";
import { projectSideChatLesson } from "./side-chat/lesson.ts";

export { sideSegmentId, sideEntryPoints } from "./side-chat/segments.ts";
export { sideConversationEntries } from "./side-chat/ledger.ts";
export {
	SIDE_QUESTION_MAX_CHARS,
	SIDE_QUOTES_MAX,
	SIDE_QUOTE_MAX_CHARS,
	SideChatInputError,
	parseSideAnchor,
	parseSideAskInput,
	parseSideOpenInput,
	type SideAskInput,
} from "./side-chat/input.ts";

// ─── threads ─────────────────────────────────────────────────────────────────

export function newSideThreadId(): string {
	return `side_${Date.now().toString(36)}_${randomHex(4)}`;
}

export function newSideThread(anchor: SideChatAnchor, at = new Date().toISOString()): SideChatThread {
	return { id: `side_${anchor.messageId}`, anchor, open: true, createdAt: at, messages: [] };
}

export function newSideQuestion(text: string, quotes: readonly string[], at = new Date().toISOString()): SideChatMessage {
	return { id: newMessageId(), role: "user", text, ...(quotes.length > 0 ? { quotes: [...quotes] } : {}), at };
}

/** Is `partId` real, settled teacher prose in this record? The anchor's
 *  message must be a non-failed assistant message with that text part. */
export function anchorPointsAtProse(messages: readonly LhMessage[], anchor: SideChatAnchor): boolean {
	const message = messages.find((m) => m.id === anchor.messageId);
	if (!message || message.role !== "assistant") return false;
	const assistant = message as AssistantMessage;
	if (assistant.stopReason === "pending") return false;
	const suffix = anchor.partId.slice(`${anchor.messageId}-t`.length);
	if (!/^\d+$/.test(suffix)) return false;
	return Number(suffix) < textPartCount(assistant, failedOutputCallIds(messages));
}

/** How many `-t<n>` text parts projectView mints for this message: every
 *  text block (empty ones too), plus delivered call prose (send_to_user,
 *  question lessons) — the exact numbering rule of view.ts, so anchors agree
 *  with the rendering. */
function textPartCount(assistant: AssistantMessage, failedOutputs: ReadonlySet<string>): number {
	let n = 0;
	for (const block of assistant.content) {
		if (block.type === "text") n++;
		else if (block.type === "toolCall" && !failedOutputs.has(block.id) && callProse(block) !== undefined) n++;
	}
	return n;
}

// ─── the lesson document (the side model's view of the session) ─────────────

export function sideChatLessonDocument(messages: readonly LhMessage[]): string {
	return citationsToReadableText(projectSideChatLesson(messages).blocks.map(block => block.text).join("\n\n"));
}

/** Separate just the safe live assessment state from evictable archived prose. */
export function sideChatLessonHandoff(messages: readonly LhMessage[]) {
	const { start, blocks } = projectSideChatLesson(messages, true);
	return {
		start,
		assessment: citationsToReadableText(blocks.filter(block => block.assessment).map(block => block.text).join("\n\n")),
		archive: blocks.flatMap(block => !block.assessment && block.index >= start ? [{ index: block.index, text: citationsToReadableText(block.text) }] : []),
	};
}

// ─── the model turns ─────────────────────────────────────────────────────────

/** One text turn for the side model (the agent layer maps these onto
 *  native user/assistant messages). */
export interface SideModelTurn {
	role: "user" | "assistant";
	text: string;
}

function quoteBlocks(quotes: readonly string[] | undefined): string {
	return (quotes ?? []).map((q) => `<quote>\n${q}\n</quote>`).join("\n\n");
}

export function sideQuestionText(message: SideChatMessage): string {
	const quotes = quoteBlocks(message.quotes);
	return [quotes ? `The learner highlighted:\n\n${quotes}` : "", `Side question: ${message.text}`].filter(Boolean).join("\n\n");
}

export function sideAnchorContext(thread: SideChatThread): string {
	return `The learner opened this side question on the following passage of the lesson:\n\n<passage>\n${thread.anchor.blockText}\n</passage>`;
}

export function sideInitialContext(thread: SideChatThread, lessonDocument: string): string {
	return [`<lesson>\n${lessonDocument || "(The session has no teaching content yet.)"}\n</lesson>`, sideAnchorContext(thread)].join("\n\n");
}

/**
 * The full turn list for answering the thread's LAST (unanswered) user
 * message. The lesson document and the anchor passage ride the first
 * user turn; earlier answers replay as assistant turns (a failed or
 * stopped answer keeps its partial text plus a note, so roles alternate).
 */
export function sideChatModelTurns(thread: SideChatThread, lessonDocument: string): SideModelTurn[] {
	return thread.messages.map((message, i): SideModelTurn => {
		if (message.role === "user") {
			const context = i === 0 ? [sideInitialContext(thread, lessonDocument)] : [];
			return { role: "user", text: [...context, sideQuestionText(message)].join("\n\n") };
		}
		const notes = [
			...(message.stopped ? ["(The learner stopped this answer here.)"] : []),
			...(message.error ? ["(This answer failed before it finished.)"] : []),
		];
		const text = [message.text.trim(), ...notes].filter(Boolean).join("\n\n");
		return { role: "assistant", text: text || "(No answer was produced.)" };
	});
}

/** Does the thread end in a question still waiting for an answer? */
export function sideThreadAwaitsAnswer(thread: SideChatThread): boolean {
	return thread.messages.at(-1)?.role === "user";
}
