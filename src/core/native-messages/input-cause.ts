/**
 * Who caused the newest model request: the learner (foreground) or an
 * automatic delivery (background). Native causes only — flattened user
 * roles, IDs' prefixes and prose confer no permission.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import { QUESTION_TOOLS } from "../pending.ts";
import type { QuestionAnswerData } from "../question-core.ts";
import { readPluginQuestionAnswer, readPluginQuestionCancellation } from "../plugin-questions.ts";
import type { LhMessage } from "../native-messages.ts";
import { pluginQuestionCallsOf, pluginQuestionResultMatches, questionCallsOf } from "./question-calls.ts";

export type RequestCause = "foreground" | "background";
export type ReconstructedCause = RequestCause | "ambiguous";
export type NativeInputCause = "learner" | "automatic" | "neutral" | "unrecognizable";
/** Native causes only: flattened user roles, IDs' prefixes and prose confer no permission. */
const CUSTOM_CAUSES = new Map<string, NativeInputCause>([
	["probe-handoff", "automatic"],
	["subagent-steer", "automatic"],
	["subagent-abort", "automatic"],
	["practice-thinking", "learner"],
	["plugin-problem-submission", "learner"],
	["practice-next", "learner"],
	["graph-context", "neutral"],
	["plan-block", "neutral"],
	["problem-dismissed", "neutral"],
	["compaction", "neutral"],
	["side-question", "neutral"],
	["side-question-told", "neutral"],
	["check-continuation", "neutral"],
	["topic-seed", "neutral"],
]);

function hasAnswerShape(details: Partial<QuestionAnswerData>): boolean {
	const fields = typeof details.questionText === "string" && typeof details.dontKnow === "boolean";
	return ["quiz", "ask", "explain", "widget"].includes(details.kind ?? "") && fields && Array.isArray(details.answers) && typeof details.answeredAt === "string";
}

function questionAnswerCause(message: ToolResultMessage, history: readonly AgentMessage[]): NativeInputCause {
	if (!(QUESTION_TOOLS as readonly string[]).includes(message.toolName) || message.isError) return "neutral";
	if (message.details == null || (message.details as { dismissed?: boolean }).dismissed) return "neutral";
	const details = message.details as Partial<QuestionAnswerData>;
	if (!hasAnswerShape(details)) return "unrecognizable";
	const calls = history.flatMap((m) => m.role === "assistant" ? m.content.filter((b) => b.type === "toolCall" && b.id === message.toolCallId) : []);
	return calls.length === 1 && calls[0]?.type === "toolCall" && calls[0].name === message.toolName ? "learner" : "unrecognizable";
}

function toolResultCause(message: ToolResultMessage, history: readonly AgentMessage[]): NativeInputCause {
	if (readPluginQuestionAnswer(message.details)) {
		return pluginQuestionCallsOf(history as readonly LhMessage[]).some(call => call.annotation.status === "posed" && pluginQuestionResultMatches(message as LhMessage, call.occurrence, call.annotation)) ? "learner" : "unrecognizable";
	}
	if (readPluginQuestionCancellation(message.details)) return "neutral";
	if (message.isError && (message.details as { questionRecovery?: unknown } | null)?.questionRecovery === true) {
		return questionCallsOf(history as readonly LhMessage[]).some(call => call.status === "malformed" && call.toolCallId === message.toolCallId && call.tool === message.toolName) ? "learner" : "unrecognizable";
	}
	return questionAnswerCause(message, history);
}

export function nativeInputCause(message: AgentMessage, history: readonly AgentMessage[]): NativeInputCause {
	if (message.role === "toolResult") return toolResultCause(message, history);
	if (message.role === "custom") return CUSTOM_CAUSES.get(message.customType) ?? "unrecognizable";
	if (message.role === "user") return "learner";
	return message.role === "system" || message.role === "assistant" ? "neutral" : "unrecognizable";
}

function resolveCause(triggers: readonly NativeInputCause[], inherited: ReconstructedCause): ReconstructedCause {
	if (triggers.includes("unrecognizable")) return "ambiguous";
	const lastLearner = triggers.lastIndexOf("learner"), lastAutomatic = triggers.lastIndexOf("automatic");
	if (lastLearner < 0 && lastAutomatic < 0) return inherited;
	if (lastAutomatic < 0) return "foreground";
	return lastLearner < lastAutomatic ? "background" : "ambiguous";
}

/** The synthesized conclude of a dismissal rides the user's next input; it
 * is not a generation boundary. */
function isSyntheticDismissalConclude(message: AssistantMessage): boolean {
	return message.provider === "synthetic" && message.api === "faux" && message.model === "synthetic-conclude" &&
		message.content.some((b) => b.type === "toolCall" && b.name === "conclude" && b.arguments?.outcome === "dismissed");
}

/** Identity law: a replayed id must be byte-identical (then it is skipped);
 * a diverging replay, or a causal message without an id, is unrecognizable. */
function admitByIdentity(message: AgentMessage, cause: NativeInputCause, seen: Map<string, string>, triggers: NativeInputCause[]): boolean {
	const id = (message as { id?: string }).id;
	if (!id) {
		if (cause !== "neutral") triggers.push("unrecognizable");
		return true;
	}
	const value = JSON.stringify(message);
	if (!seen.has(id)) {
		seen.set(id, value);
		return true;
	}
	if (seen.get(id) !== value) triggers.push("unrecognizable");
	return false;
}

/** Full persisted native record, including pre-compaction causes. Never guessed foreground. */
export function reconstructRequestCause(messages: readonly LhMessage[]): ReconstructedCause {
	let inherited: ReconstructedCause = "ambiguous";
	let triggers: NativeInputCause[] = [];
	const seen = new Map<string, string>();
	const history: AgentMessage[] = [];
	for (const message of messages) {
		const cause = nativeInputCause(message, history);
		if (!admitByIdentity(message, cause, seen, triggers)) continue;
		if (message.role === "assistant" && !isSyntheticDismissalConclude(message)) {
			inherited = resolveCause(triggers, inherited); triggers = [];
		} else if (cause !== "neutral") triggers.push(cause);
		history.push(message);
	}
	return resolveCause(triggers, inherited);
}
