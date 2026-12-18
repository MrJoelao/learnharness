import { piEngineForSpec, type PiEngine } from "../../agent/models.ts";
import { steerDelivered } from "../../core/contracts.ts";
import { ANTIGRAVITY_PROVIDER } from "../../core/contracts/antigravity.ts";
import { ChatInputError, inputAppends, retryDrops } from "../../core/input-events.ts";
import {
	hasProbeDone,
	hasUnresolvedQuestion,
	pluginQuestionCallsOf,
	questionCallsOf,
	type LhMessage,
} from "../../core/native-messages.ts";
import { samePluginQuestionOccurrence, type PluginQuestionOccurrence } from "../../core/plugin-questions.ts";
import { resolveConversationSpec } from "../../core/settings-resolution.ts";
import { sideConversationEntries } from "../../core/side-chat.ts";
import { effectiveThresholdTokens, ensureCompacted, kickCompaction } from "../compaction.ts";
import { catalogContextLimits } from "../model-catalog.ts";
import { requirePluginProblemTarget } from "../plugin-problems.ts";
import { effectiveSettings, stores } from "../stores.ts";
import { isTurnRunning } from "../turn-liveness.ts";
import {
	connectionBackgroundAllowed,
	isPluginSubmission,
	matchingPendingQuestion,
	retentionForSlot,
	systemPromptFor,
	type PluginSubmissionInput,
	type StoredChat,
	type TurnCtx,
} from "./context.ts";

function compactionKind(record: StoredChat): "practice" | "teach" | "probe" {
	return record.kind === "practice" ? "practice" : hasProbeDone(record.messages) ? "teach" : "probe";
}

/** Another open question call besides the one being answered. */
function hasOtherOpenQuestion(messages: readonly LhMessage[], answering: PluginQuestionOccurrence): boolean {
	return questionCallsOf(messages).length > 0 || pluginQuestionCallsOf(messages).some(call =>
		(call.status === "answerable" || call.status === "unreadable") && !samePluginQuestionOccurrence(call.occurrence, answering));
}

/** The processed result does not exist yet. Count only saved
 * history + raw side cargo, never a guessed result or an early
 * plugin callback. The exact assembled request is checked later. */
function projectPluginSubmission(ctx: TurnCtx, input: PluginSubmissionInput, current: StoredChat) {
	if (input.type === "plugin-question-answer") {
		const pending = matchingPendingQuestion(current.messages, input);
		if (!pending || hasOtherOpenQuestion(current.messages, pending.occurrence)) return current.messages;
	} else {
		requirePluginProblemTarget(current, input);
		if (hasUnresolvedQuestion(current.messages)) return current.messages;
	}
	const updates = sideConversationEntries({ messages: current.messages, sideChats: ctx.sideContext.snapshot(ctx.chatId) });
	return updates.length ? [...current.messages, ...updates] : current.messages;
}

function projectInput(ctx: TurnCtx, current: StoredChat) {
	const { input } = ctx;
	const next = input.type === "steers" ? input.steers.filter((entry) => !steerDelivered(current.messages, entry.id)) : inputAppends(current, input);
	const after = [...current.messages, ...next];
	if (hasUnresolvedQuestion(after)) return current.messages;
	const updates = sideConversationEntries({ messages: current.messages, sideChats: ctx.sideContext.snapshot(ctx.chatId) }, after);
	if (!updates.length) return current.messages;
	const projected = [...current.messages, ...(input.type === "answer" || input.type === "retry-question" ? [...next, ...updates] : [...updates, ...next])];
	const omitted = input.type === "retry" ? retryDrops(current.messages) : new Set<string>();
	return projected.filter((message) => !omitted.has(message.id));
}

function projectCompactionMessages(ctx: TurnCtx, current: StoredChat) {
	try {
		return isPluginSubmission(ctx.input) ? projectPluginSubmission(ctx, ctx.input, current) : projectInput(ctx, current);
	} catch (error) {
		if (error instanceof ChatInputError) return current.messages; // normal input validation follows the gate
		throw error;
	}
}

/** THE COMPACTION GATE (owner round 14, 2026-10-05 — the structural
 * ruling: NOTHING model-facing for this chat interleaves with a
 * running compaction): await any in-flight compaction (the settle
 * kick usually finished inside the learner's answer pause), and if
 * the record is STILL over threshold, compact synchronously — this
 * request waits. Skipped under tests (the extraction precedent);
 * placement mirrors the BYOK/key gates — BEFORE appends and
 * beginTurn, no liveness effects — and the record re-reads after
 * because compaction appends the marker. */
export function compactionGate(ctx: TurnCtx): Promise<void> {
	return ensureCompacted(
		{
			chatStore: stores.chatStore,
			engine: ctx.compactionEngine,
			canStart: () => !isTurnRunning(ctx.chatId) && connectionBackgroundAllowed(ctx.conversation.provider),
			modelId: ctx.modelIdForCompaction,
			kind: compactionKind(ctx.record),
			includeReasoning: ctx.effective.compaction.includeReasoning,
			thresholdTokens: ctx.thresholdTokens,
			systemPromptTokens: ctx.systemPromptTokens,
			projectMessages: (current) => projectCompactionMessages(ctx, current),
		},
		ctx.chatId,
	);
}

/** The deps a background compaction kick would run with, read fresh; null
 * when there is no engine to run it. */
function kickDeps(chatId: string) {
	const fresh = effectiveSettings();
	const spec = resolveConversationSpec(stores.chatStore.getChat(chatId)?.settings, fresh.models.strong);
	if (!spec || spec.provider === ANTIGRAVITY_PROVIDER || !connectionBackgroundAllowed(spec.provider)) return null;
	let kickEngine: PiEngine;
	try { kickEngine = piEngineForSpec(spec, true, undefined, retentionForSlot("strong")); } catch { return null; }
	const kickModelId = `${kickEngine.model.provider}:${kickEngine.model.id}`;
	const freshRecord = stores.chatStore.getChat(chatId);
	if (!freshRecord) return null;
	return {
		chatStore: stores.chatStore,
		engine: kickEngine,
		canStart: () => !isTurnRunning(chatId) && connectionBackgroundAllowed(spec.provider),
		modelId: kickModelId,
		kind: compactionKind(freshRecord),
		includeReasoning: fresh.compaction.includeReasoning,
		thresholdTokens: effectiveThresholdTokens(
			fresh.compaction?.thresholdTokens,
			catalogContextLimits().get(kickModelId),
		),
		systemPromptTokens: Math.ceil(systemPromptFor(freshRecord, fresh.agent.prompts).length / 4),
	};
}

/** THE SETTLE KICK (owner round 14): the turn settled — if the
 * projection is now over threshold, the summary starts in the
 * background, INSIDE the learner's reading/answering pause
 * (question/problem poses end runs, so this moment is always a
 * between-runs window). The next turn's ensureCompacted gate
 * awaits whatever this leaves running; a lost engine or a
 * beneath-threshold record is a silent no-op. Skipped under
 * tests (the extraction precedent — scripted chats are
 * fixtures; the service itself is pinned directly). */
export function kickSettledCompaction(chatId: string): void {
	kickCompaction(() => kickDeps(chatId), chatId);
}
