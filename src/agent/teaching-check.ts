import type { AgentMessage, AgentTurnContext } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { SEND_TO_USER_TOOL, userFacingTextOf } from "../core/native-messages.ts";

/** "feedback" answers a question whose outcome is still unknown; "wrong" is a certain miss or don't-know. */
export type TeachingCheck = "lesson" | "feedback" | "wrong" | "worked-example";

export const CHECK_FAILED_MESSAGE = "The model ended the lesson without posing its check question. Use Retry, or send a new message to continue.";

/** Both styles reserve a final labeled blockquote, localized by the model. */
const CHECK_HANDOFF = /^>[ \t]*\*\*[^*\n]+[:：]\*\*[ \t]*\S/;
const PLAIN_TAKEAWAY = /^\*\*(?:takeaway|key takeaway|da ricordare)[:：]\*\*[ \t]*\S/i;
const QUESTION = /[?？؟]$/;
const HEADING = /^#{1,6}[ \t]+\S[^\n]*$/;

/** True when the explanation ended where its check should have been called. */
export function missingTeachingCheck(turn: AgentTurnContext, kind: TeachingCheck): boolean {
	if (turn.message.stopReason !== "stop" || turn.toolResults.length > 0) return false;
	if (turn.newMessages.some(m => m.role === "toolResult" && m.toolName === "plan_init")) return false;
	const paragraphs = deliveredText(turn).split(/\r?\n[ \t]*\r?\n/).map(p => p.trim()).filter(Boolean);
	if (kind === "worked-example") return CHECK_HANDOFF.test(paragraphs.at(-1) ?? "");
	const endedWithQuestion = QUESTION.test(paragraphs.at(-1) ?? "");
	// After a miss or "I don't know" the style forbids moving on without a new check.
	if (kind === "wrong") return paragraphs.length > 0 && !endedWithQuestion;
	let promised = false;
	if (endedWithQuestion && paragraphs.length > 1) paragraphs.pop();
	if (HEADING.test(paragraphs.at(-1) ?? "")) { paragraphs.pop(); promised = true; }
	const last = paragraphs.at(-1) ?? "";
	if (paragraphs.length > 1 && (CHECK_HANDOFF.test(last) || PLAIN_TAKEAWAY.test(last))) return true;
	if (kind === "lesson" || paragraphs.length === 0) return false;
	// After an answer, a correction that announces the check instead of calling it.
	if (promised || (!endedWithQuestion && /[:：]$/.test(last))) return true;
	return false;
}

/** The final text, or, when it is empty, the prose the previous response
 * delivered through successful `send_to_user` calls only. */
function deliveredText(turn: AgentTurnContext): string {
	const own = userFacingTextOf(turn.message.content).join("\n\n").trim();
	if (own) return own;
	const end = turn.newMessages.lastIndexOf(turn.message);
	let start = end - 1;
	while (start >= 0 && turn.newMessages[start]!.role === "toolResult") start--;
	const owner = turn.newMessages[start];
	if (owner?.role !== "assistant") return "";
	const results = turn.newMessages.slice(start + 1, end) as AgentMessage[];
	const calls = owner.content.filter(block => block.type === "toolCall");
	const delivered = calls.length > 0 && calls.every(call => call.name === SEND_TO_USER_TOOL &&
		results.some(r => r.role === "toolResult" && r.toolCallId === call.id && !r.isError));
	return delivered ? userFacingTextOf(owner.content).join("\n\n").trim() : "";
}

/** The turn ended where its check should have been: a retryable error the
 * learner sees, keeping the prose already delivered. */
export function checkFailure(message: AssistantMessage): AssistantMessage {
	return { ...message, stopReason: "error", errorMessage: CHECK_FAILED_MESSAGE };
}
