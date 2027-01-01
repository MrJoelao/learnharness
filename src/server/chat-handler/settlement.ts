import { isSubscriptionProvider } from "../../agent/subscription-connections.ts";
import { nativeSubscriptionError } from "../../agent/subscription-stream.ts";
import { chatGPTStreamError } from "../../agent/chatgpt-stream.ts";
import { closeLiveAcpSession } from "../../agent/antigravity/acp-agent.ts";
import { extractionEnabled } from "../../core/settings-resolution.ts";
import type { LhMessage } from "../../core/native-messages.ts";
import { markUnsynchronizedNativePose, NativePoseSettlementError, settleNativeResume } from "../antigravity-pose.ts";
import { applyParkedDismissal } from "../dismissal-park.ts";
import { noteSteersDurable, reconcileUserSteers, settleSteers, unregisterLiveAgent } from "../jobs.ts";
import { runPiTurn } from "../pi/ui-stream.ts";
import { stores } from "../stores.ts";
import { recordChatMemory } from "../memory.ts";
import { rememberTurnFailure } from "../turn-runs.ts";
import { persistTurn, triggerExtraction, TurnPersistenceError } from "../turn-service.ts";
import { endsInCommittedSplit } from "../../core/topic-split.ts";
import { retireSetupChat } from "../topic-split.ts";
import { kickSettledCompaction } from "./gates.ts";
import { liveAgent, releaseOwnership, type TurnCtx, type TurnRun } from "./context.ts";

type SettlementHooks = Pick<Parameters<typeof runPiTurn>[0], "onError" | "onSettleError" | "onSettleFailure" | "onFinish">;

type TurnMessages = Parameters<NonNullable<SettlementHooks["onFinish"]>>[0];

function settlementErrorText(error: unknown): string {
	return error instanceof TurnPersistenceError || error instanceof NativePoseSettlementError ? error.message : "An error occurred.";
}

/** Stream-level failures are provider/transport internals — masked,
 * like the SDK defaults. Tool-input validation messages never
 * route through here: they ride the error-result path and reach the
 * transcript directly (the retry context the model saw). */
function streamErrorText(ctx: TurnCtx, error: unknown): string {
	const { provider } = ctx.conversation;
	if (provider === "chatgpt") return chatGPTStreamError(String(error));
	if (isSubscriptionProvider(provider)) return nativeSubscriptionError(provider, String(error));
	console.error(`[chat ${ctx.chatId}] turn error:`, error);
	return "An error occurred.";
}

function invalidateNativeResume(ctx: TurnCtx, run: TurnRun, error: unknown) {
	const { chatId } = ctx;
	void closeLiveAcpSession(chatId);
	try { stores.chatStore.saveAntigravityResume(chatId); }
	catch (cacheError) { console.error("Could not invalidate Antigravity resume cache", cacheError); }
	return error instanceof NativePoseSettlementError ? error.nativeFailures : markUnsynchronizedNativePose(stores.chatStore, chatId, run.stamped).nativeFailures;
}

function settleFailure(ctx: TurnCtx, run: TurnRun, error: unknown, reportedErrorText: string | undefined): void {
	const { chatId, preparation } = ctx;
	if (preparation && !preparation.isCurrent()) return;
	const nativeFailures = ctx.nativeConversation ? invalidateNativeResume(ctx, run, error) : undefined;
	// POST only acknowledges acceptance; the submitter may attach
	// after this turn has already failed and left the registry.
	rememberTurnFailure(chatId, reportedErrorText ?? settlementErrorText(error), nativeFailures);
	try { applyParkedDismissal(stores.chatStore, chatId, ctx.writeOptions); }
	catch (dismissalError) { console.error(`[chat ${chatId}] parked dismissal failed:`, dismissalError); }
	finally { releaseOwnership(ctx); unregisterLiveAgent(chatId); }
	// The canonical save may have succeeded before later bookkeeping
	// threw. Reconcile against actual durability, never replay input
	// merely because usage/extraction/other settlement work failed.
	const persisted = stores.chatStore.getChat(chatId)?.messages ?? [];
	reconcileUserSteers(chatId, persisted);
	settleSteers(chatId, persisted, true, liveAgent(run));
}

/** Unadmitted reference entries cannot become delivery watermarks
 * merely because a local/provider refusal settled the running turn. */
function admittedMessages(ctx: TurnCtx, run: TurnRun, turnMessages: TurnMessages) {
	return turnMessages.filter((message) => {
		const id = (message as LhMessage).id;
		if (ctx.dispatch.tentative.has(id) && !ctx.dispatch.admitted.has(id)) return false;
		// If native steering never dispatched, leave its live registry
		// entry pending rather than stamping it into the saved record.
		return run.nativeInputs?.retain(message) ?? true;
	});
}

/** Usage log append (idempotent per turn id) — the stats bar refolds this
 * on the client after the turn settles. The provenance message is the
 * turn's FIRST new assistant message. */
function appendUsage(ctx: TurnCtx, run: TurnRun, stamped: readonly LhMessage[]): void {
	const response = stamped.find((m) => (m as { role?: string }).role === "assistant");
	if (!response || run.steps.length === 0) return;
	stores.chatStore.appendTurnUsage(ctx.chatId, {
		id: run.turnUsageId,
		messageId: response.id,
		at: new Date().toISOString(),
		// Provider-qualified stamp (model slots wave): matches the price table's
		// provider:id keys.
		model: run.usageModel,
		steps: run.steps,
	}, ctx.writeOptions);
}

/** GRAPH GATE (settings-storage wave, 2026-09-19): the write channel —
 * extraction, its auditor — dies with the master switch.
 * PRACTICE (owner, 2026-10-04): practice sessions write nothing —
 * no extraction, no graph, no coverage (v1: the session itself
 * is the deliverable). */
function maybeExtract(ctx: TurnCtx): void {
	const { requestCycle } = ctx.dispatch;
	if ((!requestCycle || requestCycle.dispatched) && ctx.record.kind !== "practice" && extractionEnabled(ctx.effective.graph)) {
		// Fresh per-turn read of the graph section's chunk budget
		// (extraction-UX redesign, 2026-09-24): the trigger compares
		// against it and the pipeline's batches share it.
		triggerExtraction(stores, ctx.deps.extraction, ctx.chatId, ctx.effective.graph.extractionChunkTokens);
	}
}

function settleTurn(ctx: TurnCtx, run: TurnRun, turnMessages: TurnMessages, isAborted: boolean): void {
	const { chatId, preparation } = ctx;
	if (preparation && !preparation.isCurrent()) return;
	// Wave B: append only messages past the temporary agent prefix.
	// Retry's saved record still includes its earlier failed attempts.
	const stamped = persistTurn(stores.chatStore, chatId, run.persistBaseCount, admittedMessages(ctx, run, turnMessages), isAborted, ctx.writeOptions);
	run.stamped = stamped;
	const saved = stores.chatStore.getChat(chatId);
	try { recordChatMemory(chatId, saved); } catch (err) { console.error(`[chat ${chatId}] memory update failed:`, err); }
	noteSteersDurable(chatId, saved?.messages ?? stamped);
	appendUsage(ctx, run, stamped);
	// A saved split ends this chat: nothing downstream of the turn is worth running on it.
	const splitSaved = endsInCommittedSplit(saved?.messages ?? stamped);
	if (!splitSaved) maybeExtract(ctx);
	// PARKED DISMISSAL (owner, 2026-10-04): a dismissal that arrived
	// mid-turn was parked by the dismiss route (202); now that
	// persistTurn has landed the turn's messages, apply it against
	// real truth — BEFORE endTurn, so "turn-settled" guarantees a
	// subsequent fetch reads the dismissal already in the record
	// (the same ordering law as persistTurn itself).
	applyParkedDismissal(stores.chatStore, chatId, ctx.writeOptions);
	// A warm ACP session is only a cache of the canonical transcript.
	// Publish its verified identity after every durable settlement write
	// and before relinquishing turn ownership.
	if (ctx.nativeConversation) {
		settleNativeResume(stores.chatStore, chatId, { modelId: ctx.conversationEngine.model.id, thinkingLevel: ctx.conversationEngine.level ?? "off" }, isAborted, stamped);
	}
	// Any helper activity after the last model call stays pending;
	// settlement never injects it behind the agent's context.
	// LAST: a poller that sees not-in-flight must read an already-persisted
	// record — endTurn only after persistTurn has done its job.
	releaseOwnership(ctx);
	// Wave C steer settlement: the live agent is dead (no more
	// followUp handoffs) - reconcile the steer registry against
	// what this run actually persisted (in-run injections
	// resolve; stranded markers return to pending), then let
	// the pump take any stragglers down the idle wake.
	unregisterLiveAgent(chatId);
	settleSteers(chatId, stamped, false, liveAgent(run));
	// Composer steers (2026-10-03): delivered ids dropped, stranded
	// ones stay parked for the chat's next run (the registry is the
	// stranding safety net — the agent's undrained copy died above).
	reconcileUserSteers(chatId, stamped);
	if (splitSaved) void retireSetupChat(chatId);
	else if (process.env.NODE_ENV !== "test" && !run.pendingSideBudgetError && (!ctx.dispatch.requestCycle || ctx.dispatch.requestCycle.dispatched))
		kickSettledCompaction(chatId);
}

export function settlementHooks(ctx: TurnCtx, run: TurnRun): SettlementHooks {
	return {
		onError: (error) => streamErrorText(ctx, error),
		onSettleError: settlementErrorText,
		onSettleFailure: (error, reportedErrorText) => settleFailure(ctx, run, error, reportedErrorText),
		onFinish: (turnMessages, isAborted) => settleTurn(ctx, run, turnMessages, isAborted),
	};
}
