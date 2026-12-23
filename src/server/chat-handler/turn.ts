import { providerEventNote } from "../../agent/provider-events.ts";
import { ChatInputError } from "../../core/input-events.ts";
import type { LhMessage } from "../../core/native-messages.ts";
import { applyParkedDismissal } from "../dismissal-park.ts";
import { registerLiveAgent, unregisterLiveAgent } from "../jobs.ts";
import { collectToolCallIds } from "../pi/call-ids.ts";
import { runPiTurn } from "../pi/ui-stream.ts";
import { refreshConnectionCatalog } from "../model-catalog.ts";
import { reconcilePluginQuestionCompatibility } from "../plugin-questions.ts";
import { getPluginAgentContributions, getPluginHost } from "../plugins.ts";
import { stores } from "../stores.ts";
import { isTurnRunning } from "../turn-liveness.ts";
import { clearForegroundTurnRequirement, registerTurn, rememberTurnFailure } from "../turn-runs.ts";
import {
	beginTurnGate,
	deferParallelAnswer,
	finishGraded,
	foregroundGate,
	planInput,
	recheckRetry,
	staleSubmission,
	submissionIsCurrent,
	writeAhead,
} from "./admission.ts";
import { constructTurnAgent, contextUpdates } from "./agent.ts";
import { inputErrorResponse, isAutomaticTurn, isPluginSubmission, liveAgent, releaseOwnership, unknownChat, type TurnCtx, type TurnRun } from "./context.ts";
import {
	buildEngines,
	compactionGate,
	needsCatalogRefresh,
	newTurnCtx,
	openingGate,
	pluginUnavailable,
	providerRefusal,
	resolveModel,
	retryRefusal,
	startImagePreparation,
	submissionResolvers,
	type SubmissionResolvers,
	type TurnParams,
} from "./gates.ts";
import { submissionImagePolicyKey } from "../submission-images.ts";
import { settlementHooks } from "./settlement.ts";

/** Final admission seam: no await from here until the save-only write or
 * beginTurn/write-ahead below. */
function finalAdmission(ctx: TurnCtx): Response | undefined {
	// Compaction appends its marker: re-read the record before admitting.
	const compactedRecord = stores.chatStore.getChat(ctx.chatId);
	if (!compactedRecord) return unknownChat();
	ctx.record = compactedRecord;
	if (!submissionIsCurrent(ctx)) return staleSubmission();
	return recheckRetry(ctx);
}

/** THE TURN AS A BACKGROUND OBJECT (owner ruling, 2026-09-25):
 * runPiTurn executes decoupled from this response — the POST stream
 * is just the FIRST subscriber (a view). A client disconnect can no
 * longer abort the turn; the remote kill is the abort channel, and
 * late views reattach via GET /api/chats/[id]/stream. */
function launchTurn(ctx: TurnCtx, run: TurnRun): Response | Promise<boolean> {
	const { chatId, input } = ctx;
	const agent = liveAgent(run);
	try {
		// Wave C (owner correction, 2026-09-26 — steering): register the live
		// agent BEFORE runPiTurn — the loop's start steering-poll drains the
		// queue SYNCHRONOUSLY inside that call, so a later registration would
		// miss it. Registration also steers any pending registry markers into
		// this run: a marker parked behind a just-answered quiz rides THIS
		// run's first LLM call (the native replacement for continuation
		// coalescing). Settlement still cannot beat the flow below: it needs
		// a streamed response, which never happens inside the constructor.
		registerLiveAgent(chatId, agent, !isAutomaticTurn(input),
			input.type === "steers" ? new Set(run.appends.map((message) => message.id)) : undefined);
		// Debug recorder run marker (owner, 2026-10-04): correlates the
		// JSONL event stream with the record's turns; no-op unless
		// LH_PROVIDER_EVENTS=1.
		providerEventNote(chatId, "turn", `run start (base: ${run.agentMessages.length} messages)`);
		const { requestCycle } = ctx.dispatch;
		const handle = runPiTurn({
			agent,
			requestCycle,
			// The next-turn SDK hook covers internal calls. The steering poll
			// supplies the same fresh cargo on the first/recovery call, with
			// normal lifecycle events and no extra provider request.
			beforeCycle: () => {
				for (const message of contextUpdates(ctx, run, agent.state.messages)) agent.steer(message);
			},
			// The coalescing window seam (COMPACTION LAW, 2026-10-09): tests
			// tighten it via LH_UPDATE_FLUSH_MS; production rides the 100ms
			// default in ui-stream.
			...(process.env.LH_UPDATE_FLUSH_MS ? { updateFlushMs: Number(process.env.LH_UPDATE_FLUSH_MS) } : {}),
			// THE LACAN FIX (2026-10-04): seed the uniquifier with every
			// tool-call id the record already holds — a provider that resets
			// ids per response (DeepSeek) then gets fresh unique ids for this
			// turn's calls at the wire boundary, on the wire, in the record,
			// and in the next turn's context alike.
			usedToolCallIds: new Set(collectToolCallIds(run.merged)),
			...settlementHooks(ctx, run),
		});
		// The turn is now a live background object: register it so any view
		// can reattach (GET /api/chats/[id]/stream) or remotely abort it
		// (POST /api/activity/abort, kind "turn"). Registration after the
		// runPiTurn call is race-free: the agent loop only ticks in later
		// microtasks, so settle (and thus unregister) cannot beat us here.
		if (ctx.preparation) ctx.preparation.handoff(handle);
		else registerTurn(chatId, handle);
		if (!isAutomaticTurn(input) && isTurnRunning(chatId)) clearForegroundTurnRequirement(chatId);
		ctx.handedOff = true;
		// CONNECTION DIET B (owner, 2026-10-10 — the parallel-session freeze
		// postmortem): the POST no longer holds the turn's SSE stream open for
		// its whole duration. It acknowledges acceptance and CLOSES; the
		// submitter attaches through GET /api/chats/[id]/stream — the same
		// universal reattach wire a returning visitor uses. The browser's
		// 6-connections-per-origin pool is the scarce resource. A graded
		// submission is the explicit exception: its POST stays open through
		// grading and the canonical save, then closes before teacher output. The
		// turn itself is a server-side process (ruling 2026-09-25) — it never
		// needed this connection, only a view did.
		if (run.stagedAutomatic && requestCycle) return requestCycle.admission;
		return Response.json({ ok: true });
	} catch (err) {
		return startFailure(ctx, err);
	}
}

/** A launch failure before or during admission; `ownedTurn`'s finally
 * releases an unhanded claim. */
function startFailure(ctx: TurnCtx, err: unknown): Response {
	console.error(`[chat ${ctx.chatId}] turn failed to start:`, err);
	if (ctx.preparation && ctx.inputSaved) {
		// The answer and outcome are already durable. Report the later
		// teacher failure through the existing retained stream notice.
		rememberTurnFailure(ctx.chatId, "Failed to start the turn");
		return Response.json({ ok: true });
	}
	return Response.json({ error: "Failed to start the turn" }, { status: 500 });
}

/** A failure anywhere in the owned region, before the turn was handed off. */
function ownedFailure(ctx: TurnCtx, err: unknown): Response {
	const { chatId, preparation } = ctx;
	if (preparation && ctx.inputSaved) {
		console.error(`[chat ${chatId}] accepted answer continuation failed:`, err);
		rememberTurnFailure(chatId, "Failed to start the turn");
		return Response.json({ ok: true });
	}
	if (err instanceof ChatInputError) return Response.json({ error: err.message }, { status: 400 });
	if (preparation?.signal.aborted) {
		return Response.json({ error: preparation.signal.reason instanceof Error ? preparation.signal.reason.message : "Question unavailable" }, { status: 409 });
	}
	if (ctx.turnClaimed) {
		console.error(`[chat ${chatId}] turn failed to start:`, err);
		return Response.json({ error: "Failed to start the turn" }, { status: 500 });
	}
	throw err;
}

/** Every pre-handoff exit closes waiting views and releases its own claim. */
function releaseUnhandedClaim(ctx: TurnCtx): void {
	if (!ctx.turnClaimed || ctx.handedOff) return;
	const { chatId, preparation } = ctx;
	try {
		if (!preparation || preparation.isCurrent()) applyParkedDismissal(stores.chatStore, chatId, ctx.writeOptions);
	} catch (err) { console.error(`[chat ${chatId}] parked dismissal failed:`, err); }
	finally {
		if (!preparation || preparation.isCurrent()) unregisterLiveAgent(chatId);
		releaseOwnership(ctx);
	}
}

/** Parallel-question deferral, the foreground and one-turn-per-chat gates, then write-ahead
 * persistence. Synchronous: no await may intervene. */
function admitRun(ctx: TurnCtx, appends: LhMessage[]): Response | TurnRun {
	const early = deferParallelAnswer(ctx, appends) ?? foregroundGate(ctx) ?? beginTurnGate(ctx);
	if (early) return early;
	ctx.turnClaimed = true;
	return writeAhead(ctx, appends);
}

/** The entire owned region includes grading, persistence and construction.
 * Its finally is the one terminal: claim and restore write admission release
 * in the same continuation that produced the response. */
async function ownedTurn(ctx: TurnCtx, releaseWrite: () => void): Promise<Response> {
	try {
		let appends: LhMessage[];
		const plan = planInput(ctx);
		if (plan instanceof Response) return plan;
		if ("appends" in plan) appends = plan.appends;
		else {
			const outcome = await plan.work(plan.preparation.signal);
			const finished = finishGraded(ctx, plan, outcome);
			if (finished instanceof Response) return finished;
			appends = finished;
		}
		const run = admitRun(ctx, appends);
		if (run instanceof Response) return run;
		constructTurnAgent(ctx, run);
		const launched = launchTurn(ctx, run);
		if (launched instanceof Response) return launched;
		try {
			return await launched
				? Response.json({ ok: true })
				: Response.json({ error: "Automatic follow-up remains deferred in its queue." }, { status: 403 });
		} catch (err) { return startFailure(ctx, err); }
	} catch (err) {
		return ownedFailure(ctx, err);
	} finally {
		try { releaseUnhandedClaim(ctx); }
		finally { releaseWrite(); }
	}
}

/** The turn composition: gates, compaction, final admission, then the owned
 * region (write-ahead persistence → agent → background turn). Every await
 * sits here, directly on the promise the original awaited, so scheduling
 * matches the pre-split handler; the write admission is released in the
 * continuation that decides the response (here, or in ownedTurn). */
export async function runChatTurn(params: TurnParams, releaseWrite: () => void): Promise<Response> {
	const { chatId, buildAgent } = params;
	let input = params.input;
	let owned = false;
	try {
		await reconcilePluginQuestionCompatibility(stores.chatStore, chatId);
		const opening = openingGate(chatId, input);
		if (opening instanceof Response) return opening;
		let resolvers: SubmissionResolvers = {};
		if (isPluginSubmission(input)) {
			let host: Awaited<ReturnType<typeof getPluginHost>>;
			try { host = await getPluginHost(); }
			catch { return pluginUnavailable(input); }
			resolvers = submissionResolvers(input, host);
		}
		const retry = retryRefusal(opening.record, input);
		if (retry) return retry;
		const gate = resolveModel(chatId, opening.record);
		if (gate instanceof Response) return gate;
		const { provider } = gate.conversation;
		if (needsCatalogRefresh(provider)) await refreshConnectionCatalog(provider);
		const refusal = providerRefusal(chatId, input, opening.freshSubmission, provider);
		if (refusal) return refusal;
		const engines = buildEngines(opening.record, input, gate.conversation);
		if (engines instanceof Response) return engines;
		const capturedPolicy = submissionImagePolicyKey(engines.conversationEngine);
		try {
			const images = startImagePreparation(input, engines.conversationEngine);
			if (images) input = images.merge(await images.pending);
		} catch (err) { return inputErrorResponse(err); }
		const ctx = newTurnCtx(params, input, { ...opening, resolvers, gate, engines, capturedPolicy });
		await compactionGate(ctx);
		if (!buildAgent) {
			try { ctx.pluginContributions = await getPluginAgentContributions(); }
			catch (error) {
				// Plugin startup failures must not make the native lesson unusable.
				console.error("[plugins] Agent contributions unavailable:", error);
			}
		}
		const stale = finalAdmission(ctx);
		if (stale) return stale;
		owned = true;
		return ownedTurn(ctx, releaseWrite);
	} finally {
		if (!owned) releaseWrite();
	}
}
