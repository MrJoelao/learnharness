import type { AgentBuildOptions } from "../../agent/teacher-agent.ts";
import { verifyAcpResumePrefix } from "../../agent/antigravity/acp-agent.ts";
import { CLAUDE_CODE_PROVIDER } from "../../core/contracts/claude-code.ts";
import { ANTIGRAVITY_PROVIDER } from "../../core/contracts/antigravity.ts";
import { COMPACTION_RESERVE_TOKENS } from "../../core/compaction.ts";
import type { TurnInput } from "../../core/input-events.ts";
import {
	asAgentMessages,
	hasUnresolvedQuestion,
	isNeutralTailMarker,
	pluginQuestionResultMatches,
	pendingPluginQuestionOf,
	questionCallsOf,
	type LhMessage,
} from "../../core/native-messages.ts";
import { QUESTION_TOOLS } from "../../core/pending.ts";
import { readPluginQuestionMessageAnnotation, samePluginQuestionOccurrence, type PluginQuestionOccurrence } from "../../core/plugin-questions.ts";
import { sideConversationEntries } from "../../core/side-chat.ts";
import { projectedContextTokens } from "../compaction.ts";
import { ANTIGRAVITY_SIDE_CONTEXT_BUDGET_ERROR, SIDE_CONTEXT_BUDGET_ERROR, nativeSideBudget, sideContextWindow } from "../side-context-budget.ts";
import { stores } from "../stores.ts";
import { liveAgent, type TurnCtx, type TurnRun } from "./context.ts";

function nativeBudget(ctx: TurnCtx, messages: readonly LhMessage[]) {
	const live = messages.filter(message => (message as { role: string }).role !== "system");
	const reference = ctx.record.antigravityResume;
	const modelId = ctx.conversationEngine.model.id;
	// A retained ref is only a hint. In particular, the native budget's
	// delta estimator does not count intervening other-provider responses.
	if (ctx.nativePromptAdmitted || !reference || live.slice(reference.messageCount).some(message => message.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted"))
		return nativeSideBudget(live, modelId, 0, ctx.nativePromptAdmitted);
	const proved = verifyAcpResumePrefix({ owner: ctx.chatId, reference, messages: live.slice(0, reference.messageCount), modelId, thinkingLevel: ctx.conversationEngine.level ?? "off" });
	return nativeSideBudget(live, modelId, proved ? reference.messageCount : 0, false);
}

export function fitsSideContext(ctx: TurnCtx, messages: readonly LhMessage[]): boolean {
	if (ctx.nativeConversation) return nativeBudget(ctx, messages) === "fits";
	const live = messages.filter((message) => (message as { role: string }).role !== "system");
	// Hard admission is not the compaction trigger. CLI capacity comes from
	// this request's latest matching session report, never catalog placeholders.
	// Re-resolve at every gate: new responses/compaction can invalidate it.
	// Retry's transient SDK prefix omits ALL tail failures. Keep the saved
	// history in the metadata-only view so omission cannot revive a report
	// invalidated by a genuine provider failure. New live responses win.
	const saved = (ctx.conversation.provider === CLAUDE_CODE_PROVIDER || ctx.conversation.provider === ANTIGRAVITY_PROVIDER) ? stores.chatStore.getChat(ctx.chatId)?.messages ?? [] : [];
	const savedIds = new Set(saved.map((message) => message.id));
	const reportHistory = saved.length ? [...saved, ...live.filter((message) => !savedIds.has(message.id))] : live;
	const window = sideContextWindow(reportHistory, ctx.conversationEngine.model, ctx.contextWindow, ctx.input.type === "retry");
	const budget = window === undefined ? ctx.thresholdTokens : Math.max(1, window - Math.min(COMPACTION_RESERVE_TOKENS, ctx.conversationEngine.model.maxTokens));
	return projectedContextTokens(live, ctx.systemPromptTokens, ctx.estimateModel) <= budget;
}

export function sideBudgetError(ctx: TurnCtx): Error {
	return new Error(ctx.nativeConversation ? ANTIGRAVITY_SIDE_CONTEXT_BUDGET_ERROR : SIDE_CONTEXT_BUDGET_ERROR);
}

type ContextMessages = Parameters<NonNullable<AgentBuildOptions["validateContext"]>>[0];

/** This is the SDK's ACTUAL request, after both prepared references
 * and already-drained steering have joined it. A pre-queue estimate
 * cannot authorize this combined payload. */
export function validateContext(ctx: TurnCtx, run: TurnRun, messages: ContextMessages): void {
	const { dispatch } = ctx;
	dispatch.prepared = new Set(messages.map((message) => (message as LhMessage).id).filter((id) => dispatch.tentative.has(id)));
	if (run.pendingSideBudgetError || (dispatch.prepared.size > 0 && !fitsSideContext(ctx, messages as readonly LhMessage[]))) {
		run.pendingSideBudgetError = sideBudgetError(ctx);
		const rejected = new Set([...dispatch.tentative].filter((id) => !dispatch.admitted.has(id)));
		// Only unadmitted reference entries are withdrawn from transient
		// loop state. No saved prefix, learner steer or completed tool is removed.
		const agent = liveAgent(run);
		agent.state.messages = agent.state.messages.filter((message) => !rejected.has((message as LhMessage).id));
		dispatch.requestCycle?.rejectLocalRequest(rejected);
		throw run.pendingSideBudgetError;
	}
	// Native ACP confirms actual prompt dispatch separately. The
	// ordinary BYOK paths have no subscription admission gate.
	if (!dispatch.requestCycle && !ctx.nativeConversation) dispatch.admit();
}

/** Only unsaved null-detail SDK acknowledgements are placeholders;
 * real graded answers and legacy saved null results still resolve. */
function liveMessages(messages: Parameters<NonNullable<AgentBuildOptions["contextUpdates"]>>[0], saved: ReadonlySet<string>): LhMessage[] {
	return messages.filter((message) => message.role !== "toolResult" || message.isError || message.details !== null ||
		saved.has((message as LhMessage).id) || !(QUESTION_TOOLS as readonly string[]).includes(message.toolName)) as LhMessage[];
}

export function contextUpdates(ctx: TurnCtx, run: TurnRun, messages: Parameters<NonNullable<AgentBuildOptions["contextUpdates"]>>[0]) {
	run.pendingSideBudgetError = undefined;
	const current = stores.chatStore.getChat(ctx.chatId);
	if (!current) return [];
	const saved = new Set(current.messages.map((message) => message.id));
	const live = liveMessages(messages, saved);
	if (hasUnresolvedQuestion(live)) return [];
	// Include the loop's already-injected entries, but don't fold saved
	// suffixes twice. Full disk history keeps the pre-compaction ledger.
	const pending = live.filter((message) => message.role === "custom" && message.customType === "side-question" && !saved.has(message.id));
	const history = [...current.messages, ...pending];
	const updates = sideConversationEntries({ messages: history, sideChats: ctx.sideContext.snapshot(ctx.chatId) });
	// No genuine matching native report yet: defer optional exchanges,
	// without blocking the learner's own native task or inventing a
	// catalogue capacity/host compaction target.
	if (updates.length && ctx.nativeConversation && nativeBudget(ctx, [...live, ...updates]) === "unknown") return [];
	if (updates.length && !fitsSideContext(ctx, [...live, ...updates])) {
		run.pendingSideBudgetError = sideBudgetError(ctx);
		return []; // no delivery watermark for exchanges the model cannot receive
	}
	for (const update of updates) ctx.dispatch.tentative.add(update.id);
	return asAgentMessages(updates);
}
