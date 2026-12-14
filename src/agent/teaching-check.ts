import type { AgentMessage, AgentTurnContext } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, TranscriptContext } from "@earendil-works/pi-ai";
import { SEND_TO_USER_TOOL, userFacingTextOf } from "../core/native-messages.ts";
import { parseQuestionInput } from "../core/tool-parts.ts";

/** "feedback" answers a question whose outcome is still unknown; "wrong" is a certain miss or don't-know. */
export type TeachingCheck = "lesson" | "feedback" | "wrong" | "worked-example";
export type CheckTool = "quiz" | "explain";

export const CHECK_FAILED_MESSAGE = "The model ended the lesson without posing its check question. Use Retry, or send a new message to continue.";

/** Both styles reserve a final labeled blockquote, localized by the model. */
const CHECK_HANDOFF = /^>[ \t]*\*\*[^*\n]+[:：]\*\*[ \t]*\S/;
const PLAIN_TAKEAWAY = /^\*\*(?:takeaway|key takeaway|da ricordare)[:：]\*\*[ \t]*\S/i;
const QUESTION = /[?？؟]$/;
const HEADING = /^#{1,6}[ \t]+\S[^\n]*$/;
const NON_DECLARATIVE_TAIL = /^(?:\*\*[^*\n]+(?:[:：]\*\*|\*\*[:：])|[-*+][ \t]|\d+[.)][ \t]|>|```|#)/;

/** True when the explanation ended where its check should have been called. */
export function missingTeachingCheck(turn: AgentTurnContext, kind: TeachingCheck): boolean {
	if (turn.message.stopReason !== "stop" || turn.toolResults.length > 0) return false;
	if (turn.newMessages.some(m => m.role === "toolResult" && m.toolName === "plan_init")) return false;
	const paragraphs = deliveredText(turn).split(/\r?\n[ \t]*\r?\n/).map(p => p.trim()).filter(Boolean);
	if (kind === "worked-example") return CHECK_HANDOFF.test(paragraphs.at(-1) ?? "");
	const endedWithQuestion = QUESTION.test(paragraphs.at(-1) ?? "");
	let promised = false;
	if (endedWithQuestion && paragraphs.length > 1) paragraphs.pop();
	if (HEADING.test(paragraphs.at(-1) ?? "")) { paragraphs.pop(); promised = true; }
	const last = paragraphs.at(-1) ?? "";
	if (paragraphs.length > 1 && (CHECK_HANDOFF.test(last) || PLAIN_TAKEAWAY.test(last))) return true;
	if (kind === "lesson" || paragraphs.length === 0) return false;
	// After an answer, a correction that announces the check instead of calling it.
	if (promised || (!endedWithQuestion && /[:：]$/.test(last))) return true;
	return kind === "wrong" && !endedWithQuestion && paragraphs.length > 1 &&
		last.length <= 160 && !/\r?\n/.test(last) && /[.。!！]$/.test(last) && !NON_DECLARATIVE_TAIL.test(last);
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

/** The provider copy of this request alone: only the active grading tool and
 * a trailing transient reminder (a user turn, so no provider sees an
 * assistant prefill once system messages are collapsed to the front). */
export function checkRequest(context: TranscriptContext, tool: CheckTool): TranscriptContext {
	const messages: TranscriptContext["messages"] = context.messages.map(m => m.role === "system"
		? { ...m, toolsAdded: m.toolsAdded?.filter(t => t.name === tool) }
		: m);
	messages.push({
		role: "user", timestamp: Date.now(),
		content: `[Automatic reminder, not from the learner] The learner has already received the explanation. Call \`${tool}\` now with type "check" and a valid plan nodeId for that idea. If the explanation handed off an incomplete example, include the problem and its worked steps in the question and ask for the missing step. Return exactly one tool call and no prose.`,
	});
	return { ...context, messages };
}

/** Do not stream a second explanation, stray tools or duplicate questions.
 * The selected call still goes through the normal tool execution boundary. */
export function checkResponse(message: AssistantMessage, tool: CheckTool, nodeExists?: (id: string) => boolean): AssistantMessage {
	if (message.stopReason === "aborted" || message.stopReason === "error") return { ...message, content: [] };
	const check = message.content.find(block => block.type === "toolCall" && block.name === tool &&
		!block.argumentsError && block.arguments.type === "check" && typeof block.arguments.nodeId === "string" &&
		(!nodeExists || nodeExists(block.arguments.nodeId)) && parseQuestionInput(tool, block.arguments));
	if (!check || message.stopReason === "length") return checkFailure(message);
	return { ...message, content: message.content.filter(block => block.type === "thinking" || block === check) };
}

/** A recovery that posed nothing ends the turn as a retryable failure. */
export function checkFailure(message: AssistantMessage): AssistantMessage {
	return { ...message, content: [], stopReason: "error", errorMessage: CHECK_FAILED_MESSAGE };
}
