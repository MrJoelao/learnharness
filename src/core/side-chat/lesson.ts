import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { LhMarkerMessage, LhMessage } from "../native-messages.ts";
import {
	activeProblemOf,
	activeProblemOccurrenceOf,
	failedOutputCallIds,
	nativePoseBlocked,
	PRACTICE_CONCLUDE_TOOL,
	PRACTICE_PROBLEM_TOOL,
	questionCallsOf,
	userFacingTextOf,
} from "../native-messages.ts";
import { activeCompactionOf, keptIndexFor } from "../compaction.ts";
import { messageMarkdown } from "../session-markdown.ts";
import { pluginProblemForCall } from "../plugin-problems.ts";
import { topicSeedMarkdown } from "../topic-split.ts";
import { isQuestionTool, sidePluginQuestions, sidePluginSubmission, type SidePluginQuestion } from "./segments.ts";
import { answeredQuestionMarkdown, openQuestionMarkdown, practiceThinkingMarkdown, problemMarkdown, sidePluginQuestionMarkdown } from "./lesson-markdown.ts";

export interface LessonBlock { index: number; text: string; assessment?: boolean }
type Add = (index: number, text: string, assessment?: boolean) => void;
type CallInfo = { name: string; args: Record<string, unknown> | undefined };
type PluginProblem = NonNullable<ReturnType<typeof pluginProblemForCall>>;

interface LessonContext {
	messages: readonly LhMessage[];
	calls: Map<string, CallInfo>;
	answeredInputs: Map<ToolResultMessage, Record<string, unknown>>;
	problemInputs: Map<ToolResultMessage, Record<string, unknown>>;
	pluginQuestions: SidePluginQuestion[];
	pluginResults: Map<LhMessage, SidePluginQuestion>;
	pluginProblems: Map<LhMessage, PluginProblem>;
	openQuestions: Map<string, { blocked: boolean; active: boolean }>;
	activeResult: LhMessage | null;
	blockedProblem: boolean;
	failedOutputs: ReadonlySet<string>;
}

const questionOccurrenceKey = (id: string, index: number) => JSON.stringify([id, index]);

/** Where the retained tail starts, and the notice standing in for the cut head. */
function compactionStart(messages: readonly LhMessage[], conservativeCut: boolean): { start: number; notice: string | null } {
	const marker = activeCompactionOf(messages);
	if (!marker) return { start: 0, notice: null };
	const kept = keptIndexFor(messages, marker);
	if (kept < 0 && !conservativeCut) return { start: 0, notice: null };
	return {
		start: kept >= 0 ? kept : messages.indexOf(marker) + 1,
		// A model-private summary may contain the open assessment's key.
		notice: "### Earlier session history\n\nEarlier history is omitted after compaction; its private summary is not supplied to the helper.",
	};
}

function indexToolCalls(messages: readonly LhMessage[]) {
	const calls = new Map<string, CallInfo>();
	const answeredInputs = new Map<ToolResultMessage, Record<string, unknown>>();
	const problemInputs = new Map<ToolResultMessage, Record<string, unknown>>();
	for (const m of messages) {
		if (m.role === "assistant") {
			for (const block of (m as AssistantMessage).content) {
				if (block.type === "toolCall") calls.set(block.id, { name: block.name, args: block.arguments as Record<string, unknown> | undefined });
			}
		} else if (m.role === "toolResult" && !m.isError) {
			// Like the transcript, pair the answer with the preceding call,
			// not the last reuse of its ID in the whole session. The call can
			// predate the compaction cut even when the answer is retained.
			const call = calls.get(m.toolCallId);
			if (call?.name !== m.toolName || !call.args) continue;
			if (isQuestionTool(m.toolName)) answeredInputs.set(m, call.args);
			else if (m.toolName === PRACTICE_PROBLEM_TOOL) problemInputs.set(m, call.args);
		}
	}
	return { calls, answeredInputs, problemInputs };
}

function pluginProblemResults(messages: readonly LhMessage[]): Map<LhMessage, PluginProblem> {
	return new Map(messages.flatMap((message, messageIndex) => message.role !== "assistant" ? [] : message.content.flatMap((block, contentIndex) => {
		if (block.type !== "toolCall") return [];
		const snapshot = pluginProblemForCall(messages, { messageId: message.id, contentIndex, toolCallId: block.id, toolName: block.name });
		if (!snapshot) return [];
		const tail = messages.slice(messageIndex + 1);
		const nextAssistant = tail.findIndex(result => result.role === "assistant");
		const result = (nextAssistant < 0 ? tail : tail.slice(0, nextAssistant)).find(result => result.role === "toolResult" && !result.isError && result.toolCallId === block.id && result.toolName === block.name);
		return result ? [[result, snapshot] as const] : [];
	})));
}

function openQuestionStates(messages: readonly LhMessage[]) {
	const openQuestions = new Map<string, { blocked: boolean; active: boolean }>();
	for (const call of questionCallsOf(messages)) {
		const blocked = messages.some((message, index) => message.id === call.messageId && nativePoseBlocked(message, messages.slice(index + 1)));
		if (blocked || call.status === "answerable") openQuestions.set(questionOccurrenceKey(call.messageId, call.contentIndex), { blocked, active: call.status === "answerable" });
	}
	return openQuestions;
}

/** Identify the active result by message, not by call ID: a reused ID must
 * not mark an earlier problem's result as the open one.
 * A blocked native problem is not answerable, but its unsubmitted
 * solution remains private: host continuation failure is not a conclusion. */
function activeProblemResult(messages: readonly LhMessage[]) {
	const activeOccurrence = activeProblemOccurrenceOf(messages, true);
	const blockedProblem = activeOccurrence !== null && !activeProblemOf(messages);
	const activeAt = activeOccurrence ? messages.findIndex((m) => m.id === activeOccurrence.messageId) : -1;
	const activeResult = activeAt < 0 ? null : messages.slice(activeAt + 1).find((m) => m.role === "toolResult" && !m.isError && m.toolCallId === activeOccurrence!.toolCallId) ?? null;
	return { activeResult, blockedProblem };
}

function buildLessonContext(messages: readonly LhMessage[]): LessonContext {
	const pluginQuestions = sidePluginQuestions(messages);
	return {
		messages,
		...indexToolCalls(messages),
		pluginQuestions,
		pluginResults: new Map(pluginQuestions.flatMap(question => question.result ? [[question.result, question] as const] : [])),
		pluginProblems: pluginProblemResults(messages),
		openQuestions: openQuestionStates(messages),
		...activeProblemResult(messages),
		failedOutputs: failedOutputCallIds(messages),
	};
}

function addOpenQuestionCalls(ctx: LessonContext, m: AssistantMessage & { id: string }, source: number, add: Add) {
	for (const [index, block] of m.content.entries()) {
		const question = ctx.openQuestions.get(questionOccurrenceKey(m.id, index));
		if (block.type !== "toolCall" || !question) continue;
		const open = openQuestionMarkdown(block.name, block.arguments, block.id, question.blocked);
		if (open) add(source, open, question.active);
	}
}

/** An assessment can outlive the retained tail: keep its visible question
 * or statement without recovering the private summary or answer key. */
function addArchivedAssessments(ctx: LessonContext, start: number, add: Add) {
	for (const question of ctx.pluginQuestions) {
		const index = ctx.messages.findIndex(message => message.id === question.occurrence.messageId);
		if (question.result || index < 0 || index >= start) continue;
		const md = sidePluginQuestionMarkdown(question);
		if (md) add(index, md, !question.blocked);
	}
	for (const [source, m] of ctx.messages.slice(0, start).entries()) {
		if (m.role === "assistant") addOpenQuestionCalls(ctx, m, source, add);
		if (m !== ctx.activeResult) continue;
		const problem = problemMarkdown(ctx.pluginProblems.get(m)?.input ?? ctx.problemInputs.get(m as ToolResultMessage), true, ctx.blockedProblem);
		if (problem) add(source, problem, true);
	}
}

function addAssistantBlocks(ctx: LessonContext, m: AssistantMessage & { id: string }, source: number, add: Add) {
	for (const text of userFacingTextOf(m.content, ctx.failedOutputs)) add(source, `### Teacher\n\n${text.trim()}`);
	for (const question of ctx.pluginQuestions.filter(question => question.occurrence.messageId === m.id && !question.result)) {
		const md = sidePluginQuestionMarkdown(question);
		if (md) add(source, md, !question.blocked);
	}
	addOpenQuestionCalls(ctx, m, source, add);
}

function addToolResultBlocks(ctx: LessonContext, m: LhMessage, source: number, add: Add) {
	const result = m as ToolResultMessage;
	if (result.isError) return;
	const pluginQuestion = ctx.pluginResults.get(m);
	const pluginProblem = ctx.pluginProblems.get(m);
	let md: string | null = null;
	let assessment = false;
	if (pluginQuestion) {
		md = sidePluginQuestionMarkdown(pluginQuestion);
	} else if (pluginProblem || result.toolName === PRACTICE_PROBLEM_TOOL) {
		assessment = m === ctx.activeResult;
		md = problemMarkdown(pluginProblem?.input ?? ctx.problemInputs.get(result), assessment, assessment && ctx.blockedProblem);
	} else if (isQuestionTool(result.toolName)) {
		md = answeredQuestionMarkdown(result, ctx.answeredInputs.get(result));
	} else if (result.toolName === PRACTICE_CONCLUDE_TOOL) {
		// Concluded: the shared engine reveals the committed solution.
		md = messageMarkdown(m, m.id, false, { messages: ctx.messages, calls: ctx.calls, failedOutputCalls: ctx.failedOutputs });
	}
	if (md) add(source, md, assessment);
}

function addCustomBlocks(ctx: LessonContext, marker: LhMarkerMessage, source: number, add: Add) {
	if (marker.customType === "plugin-problem-submission") {
		const submission = sidePluginSubmission(ctx.messages, source);
		if (submission?.thinking.trim()) add(source, `### Learner (notes on the problem)\n\n${submission.thinking.trim()}`);
	} else if (marker.customType === "practice-thinking") {
		const md = practiceThinkingMarkdown(marker.details);
		if (md) add(source, md);
	} else if (marker.customType === "topic-seed") {
		const md = topicSeedMarkdown(marker.details);
		if (md) add(source, md);
	}
}

function addTailMessage(ctx: LessonContext, m: LhMessage, source: number, add: Add) {
	if (m.role === "user") {
		for (const text of userFacingTextOf(m.content)) add(source, `### Learner\n\n${text.trim()}`);
	} else if (m.role === "assistant") {
		addAssistantBlocks(ctx, m as AssistantMessage & { id: string }, source, add);
	} else if (m.role === "toolResult") {
		addToolResultBlocks(ctx, m, source, add);
	} else if (m.role === "custom") {
		addCustomBlocks(ctx, m as LhMarkerMessage, source, add);
	}
}

/** The shared spoiler-safe lesson projection. Source indices let the native
 * transport budget whole turns without rescanning a cutoff slice for authority.
 * Only the visible state of a live assessment may cross the compaction cut. */
export function projectSideChatLesson(messages: readonly LhMessage[], conservativeCut = false) {
	const blocks: LessonBlock[] = [];
	const add: Add = (index, text, assessment = false) => { blocks.push({ index, text, assessment }); };
	const { start, notice } = compactionStart(messages, conservativeCut);
	if (notice) add(-1, notice);
	const ctx = buildLessonContext(messages);
	addArchivedAssessments(ctx, start, add);
	for (const [offset, m] of messages.slice(start).entries()) addTailMessage(ctx, m, start + offset, add);
	return { start, blocks };
}
