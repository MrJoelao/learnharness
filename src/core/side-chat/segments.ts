import type { LhMessage } from "../native-messages.ts";
import type { LhViewMessage, LhViewPart } from "../view.ts";
import { activeProblemOf, nativePoseBlocked, pluginQuestionResultMatches } from "../native-messages.ts";
import { QUESTION_TOOLS } from "../pending.ts";
import { readPluginQuestionMessageAnnotation } from "../plugin-questions.ts";
import { readPluginProblemSubmission } from "../plugin-problems.ts";

export function isQuestionTool(name: string): boolean {
	return (QUESTION_TOOLS as readonly string[]).includes(name);
}

/** Saved occurrence authority, never a current plugin/tool-name guess. This
 * also prevents reused native IDs and unauthenticated results from splitting
 * the helper conversation or supplying another question's Thinking. */
export function sidePluginQuestions(messages: readonly LhMessage[]) {
	return messages.flatMap((message, messageIndex) => message.role !== "assistant" ? [] : message.content.flatMap((block, contentIndex) => {
		if (block.type !== "toolCall") return [];
		const annotation = readPluginQuestionMessageAnnotation(message, contentIndex);
		if (annotation.status === "absent") return [];
		const occurrence = { messageId: message.id, contentIndex, toolCallId: block.id, toolName: block.name };
		const result = messages.slice(messageIndex + 1).find(result => pluginQuestionResultMatches(result, occurrence, annotation));
		return [{ annotation, occurrence, result, blocked: nativePoseBlocked(message, messages.slice(messageIndex + 1)) }];
	}));
}

export type SidePluginQuestion = ReturnType<typeof sidePluginQuestions>[number];

/** Only a submission of the then-active saved plugin problem supplies common
 * Thinking. Opaque payload/submission/processing data is never rendered. */
export function sidePluginSubmission(messages: readonly LhMessage[], index: number) {
	const message = messages[index]!;
	if (message.role !== "custom" || message.customType !== "plugin-problem-submission") return null;
	const submission = readPluginProblemSubmission(message.details);
	if (!submission) return null;
	const problem = activeProblemOf(messages.slice(0, index))?.pluginProblem;
	if (!problem) return null;
	const sameProblem = submission.problemId === problem.problemId && submission.pluginId === problem.pluginId;
	const sameContract = submission.typeId === problem.typeId && submission.contractVersion === problem.contractVersion;
	return sameProblem && sameContract ? submission : null;
}

const PRACTICE_BREAK_MARKERS = ["practice-thinking", "practice-next"];

function endsSegment(messages: readonly LhMessage[], index: number, pluginResults: ReadonlySet<LhMessage>): boolean {
	const message = messages[index]!;
	if (message.role === "user" || pluginResults.has(message)) return true;
	if (message.role === "toolResult") return isQuestionTool(message.toolName) && !message.isError;
	if (message.role === "custom") return PRACTICE_BREAK_MARKERS.includes(message.customType) || sidePluginSubmission(messages, index) !== null;
	return false;
}

function scanSideSegments(messages: readonly LhMessage[]) {
	const pluginResults = new Set(sidePluginQuestions(messages).flatMap(question => question.result ? [question.result] : []));
	let segment: string | null = null;
	const byMessage = new Map<string, string | null>();
	for (const [index, message] of messages.entries()) {
		if (endsSegment(messages, index, pluginResults)) segment = null;
		else if (message.role === "assistant") segment ??= message.id;
		byMessage.set(message.id, segment);
	}
	return { byMessage, current: segment };
}

export function sideSegmentId(messages: readonly LhMessage[], sourceMessageId?: string): string | null {
	const segments = scanSideSegments(messages);
	return sourceMessageId ? segments.byMessage.get(sourceMessageId) ?? null : segments.current;
}

function partIsVisible(part: LhViewPart): boolean {
	if (part.type === "text" && part.text?.trim()) return true;
	if (part.pluginQuestion || part.pluginProblem || part.type === "tool-problem") return true;
	return part.type.startsWith("tool-") && isQuestionTool(part.type.slice(5));
}

function entryPointsForParts(byMessage: ReadonlyMap<string, string | null>, parts: readonly LhViewPart[]): Map<number, string> {
	const entries = new Map<number, string>();
	let source: string | null = null;
	let visible = false;
	const flush = (at: number) => {
		if (source && visible && !source.startsWith("c_")) entries.set(at, source);
	};
	for (const [index, part] of parts.entries()) {
		if (part.type === "step-start") {
			const next = byMessage.get(part.sourceMessageId ?? "") ?? null;
			if (next !== source) {
				flush(index);
				source = next;
				visible = false;
			}
		}
		visible ||= partIsVisible(part);
	}
	flush(parts.length);
	return entries;
}

/** Native answer results do not break the continuous assistant view group.
 * Put one quiet entry at each segment boundary within that group, not merely
 * one at the group's end. The final entry is keyed by parts.length. */
export function sideEntryPoints(messages: readonly LhMessage[], view: readonly LhViewMessage[]): ReadonlyMap<string, ReadonlyMap<number, string>> {
	const { byMessage } = scanSideSegments(messages);
	return new Map(view.filter((message) => message.role === "assistant").map((message) => [message.id, entryPointsForParts(byMessage, message.parts)]));
}
