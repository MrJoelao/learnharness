import { piEngineForSpec, type PiEngine } from "../../agent/models.ts";
import { isSubscriptionProvider } from "../../agent/subscription-connections.ts";
import { nativeSubscriptionError } from "../../agent/subscription-stream.ts";
import { chatGPTStreamError } from "../../agent/chatgpt-stream.ts";
import { steerDelivered } from "../../core/contracts.ts";
import { ANTIGRAVITY_PROVIDER } from "../../core/contracts/antigravity.ts";
import {
	hasProbeDone,
	hasUnresolvedQuestion,
	pluginQuestionCallsOf,
	questionCallsOf,
	reconstructRequestCause,
	type LhMessage,
} from "../../core/native-messages.ts";
import { ChatInputError, inputAppends, questionRecoveryAppends, retryDrops, type TurnInput } from "../../core/input-events.ts";
import { samePluginQuestionOccurrence, type PluginQuestionOccurrence } from "../../core/plugin-questions.ts";
import { resolveConversationSpec } from "../../core/settings-resolution.ts";
import { modelsNotConfigured, providerKeyMissing as providerKeyMissingEnvelope } from "../../core/settings.ts";
import { QUERY_SESSIONS_TOOL } from "../../core/pending.ts";
import { sideConversationEntries } from "../../core/side-chat.ts";
import { isSealed, pendingSeedTurn } from "../../core/topic-split.ts";
import { effectiveThresholdTokens, ensureCompacted, kickCompaction } from "../compaction.ts";
import { providerKeyPresent } from "../keys.ts";
import { catalogContextLimits } from "../model-catalog.ts";
import { reconcilePluginQuestionCompatibility, type QuestionTypeResolver } from "../plugin-questions.ts";
import { requirePluginProblemTarget, type ProblemTypeResolver } from "../plugin-problems.ts";
import { getPluginHost } from "../plugins.ts";
import { effectiveSettings, stores } from "../stores.ts";
import { submissionImagePolicyKey, prepareProblemSubmissionImageChannels, prepareSubmissionImageChannels, prepareSubmissionImages } from "../submission-images.ts";
import { teachingStyleRefFor } from "../teaching-styles.ts";
import { isTurnRunning } from "../turn-liveness.ts";
import {
	DispatchState,
	alreadyRunning,
	assertInputTarget,
	connectionBackgroundAllowed,
	inputErrorResponse,
	isFreshSubmission,
	isPluginSubmission,
	matchingPendingQuestion,
	poseAdmission,
	refuseTurn,
	retentionForSlot,
	systemPromptFor,
	unknownChat,
	type BuildAgent,
	type ChatDeps,
	type PluginSubmissionInput,
	type SideContextSource,
	type StoredChat,
	type TurnCtx,
} from "./context.ts";

export interface TurnParams {
	readonly chatId: string;
	readonly input: TurnInput;
	readonly buildAgent: BuildAgent | undefined;
	readonly sideContext: SideContextSource;
	readonly deps: ChatDeps;
}

export interface SubmissionResolvers {
	questionResolver?: QuestionTypeResolver;
	problemResolver?: ProblemTypeResolver;
}

function alreadyStarted(error = "The lesson has already been started."): Response {
	return Response.json({ code: "already-started", error }, { status: 409 });
}

/** A sealed chat (dormant, or its split not yet retired) takes no turns; the one
 * way out of dormancy is start-lesson, which also resumes an interrupted accepted
 * seed before its first turn without duplicating the seed. */
export function sealedRefusal(record: StoredChat, input: TurnInput): Response | undefined {
	if (input.type === "start-lesson") {
		if (record.pendingStart) return undefined;
		if (pendingSeedTurn(record.id, record.messages) !== null && !isTurnRunning(record.id)) return undefined;
		return alreadyStarted();
	}
	if (isSealed(record)) return Response.json({ code: "sealed", error: "This session is waiting to be started or replaced." }, { status: 409 });
}

/** The saved record and whether the input is a fresh submission. */
export interface Opening {
	readonly record: StoredChat;
	readonly freshSubmission: boolean;
}

/** Sync refusals on the saved record: pose settlement, input target, a turn
 * already running for a plugin submission. */
function targetRefusal(chatId: string, record: StoredChat, input: TurnInput, freshSubmission: boolean): Response | undefined {
	if (input.type === "start-lesson") {
		if (input.styleId !== undefined && !teachingStyleRefFor(input.styleId)) {
			return Response.json({ error: "Unknown teaching style." }, { status: 400 });
		}
		if (!record.pendingStart) {
			const seededMode = pendingSeedTurn(chatId, record.messages);
			if (seededMode === null || isTurnRunning(chatId)) return alreadyStarted();
			if ((input.mode === "probe" && seededMode !== "probe") || (input.mode === "from-zero" && seededMode !== "teacher")) {
				return alreadyStarted("The lesson has already been started in a different mode.");
			}
		}
	}
	// A known settlement failure in this process must not reach a grader.
	// Cached CLI authority is not needed to answer a canonical pending pose.
	const preliminaryPoseError = poseAdmission(freshSubmission, record);
	if (preliminaryPoseError) return Response.json({ error: preliminaryPoseError }, { status: 409 });
	try { assertInputTarget(record, input); }
	catch (err) { return inputErrorResponse(err); }
	if (isPluginSubmission(input) && isTurnRunning(chatId)) return alreadyRunning();
}

type PluginHost = Awaited<ReturnType<typeof getPluginHost>>;

export function pluginUnavailable(input: PluginSubmissionInput): Response {
	return Response.json({ error: input.type === "plugin-problem-submission" ? "Problem unavailable" : "Question unavailable" }, { status: 400 });
}

export function submissionResolvers(input: PluginSubmissionInput, host: PluginHost): SubmissionResolvers {
	return input.type === "plugin-problem-submission"
		? { problemResolver: (pluginId, typeId, version) => host.resolveProblemType(pluginId, typeId, version) }
		: { questionResolver: (pluginId, typeId, version) => host.resolveQuestionType(pluginId, typeId, version) };
}

/** Refuse an ineligible Retry before catalog refresh, compaction, or any
 * turn/write effects. Revalidate after the awaited gates below too. */
export function retryRefusal(record: StoredChat, input: TurnInput): Response | undefined {
	try {
		if (input.type === "retry") retryDrops(record.messages);
		if (input.type === "retry-question") questionRecoveryAppends(record.messages, input);
	} catch (err) { return inputErrorResponse(err); }
}

/** The sync gates right after the compatibility reconcile: the saved record
 * and its target refusals. */
export function openingGate(chatId: string, input: TurnInput): Opening | Response {
	const record = stores.chatStore.getChat(chatId);
	if (!record) return unknownChat();
	const sealed = sealedRefusal(record, input);
	if (sealed) return sealed;
	const freshSubmission = isFreshSubmission(input);
	return targetRefusal(chatId, record, input, freshSubmission) ?? { record, freshSubmission };
}

export function needsCatalogRefresh(provider: string): boolean {
	return isSubscriptionProvider(provider) || provider === ANTIGRAVITY_PROVIDER;
}

/** THE KEY-PRESENCE GATE (provider-key interlude, owner, 2026-09-25): a
 * pinned model is not enough — its PROVIDER's key must be present, or
 * the turn dies mid-stream masked to a generic error. Truth is env-first
 * (providerKeyPresent reads what pi-ai would read at request time), so
 * an env-shadowed key passes. Same placement discipline as the models
 * gate: BEFORE beginTurn (no liveness effects) and the write-ahead
 * persist (nothing durable changes); wake-pipeline turns ride the same
 * path. The affected tier is strong — the conversation chain's own tier
 * (a chat.model override still resolves through it). */
export function providerRefusal(chatId: string, input: TurnInput, freshSubmission: boolean, provider: string): Response | undefined {
	const refreshed = stores.chatStore.getChat(chatId);
	if (!refreshed) return unknownChat();
	const poseError = poseAdmission(freshSubmission, refreshed);
	if (poseError) return Response.json({ error: poseError }, { status: 409 });
	if (isSubscriptionProvider(provider) && input.type === "steers" && !connectionBackgroundAllowed(provider)) {
		return Response.json({ error: "Background use is off for this connection. Automatic follow-up remains deferred in its queue." }, { status: 403 });
	}
	if (!providerKeyPresent(provider)) return refuseTurn(chatId, providerKeyMissingEnvelope(provider, ["strong"]));
}

export type Conversation = NonNullable<ReturnType<typeof resolveConversationSpec>>;

function modelCatalogUnavailable(conversation: Conversation): Response {
	const error = conversation.provider === "chatgpt" ? chatGPTStreamError("model catalog")
		: isSubscriptionProvider(conversation.provider) ? nativeSubscriptionError(conversation.provider, "model catalog")
		: "The selected model is unavailable.";
	return Response.json({ error }, { status: 503 });
}

function tryCheapCompactionEngine(cheap: ReturnType<typeof effectiveSettings>["models"]["cheap"]): PiEngine | undefined {
	if (!cheap || cheap.provider === ANTIGRAVITY_PROVIDER) return undefined;
	if (!providerKeyPresent(cheap.provider) || !connectionBackgroundAllowed(cheap.provider)) return undefined;
	try {
		return piEngineForSpec(cheap, true, undefined, retentionForSlot("cheap"));
	} catch {
		return undefined;
	}
}

export function buildEngines(record: StoredChat, input: TurnInput, conversation: Conversation) {
	const callPurpose = { background: input.type === "steers" || (input.type === "continue" && reconstructRequestCause(record.messages) !== "foreground") };
	const dispatch = new DispatchState();
	try {
		const conversationEngine = piEngineForSpec(conversation, () => callPurpose.background, dispatch.lifecycle, retentionForSlot("strong"));
		const compactionEngine = conversation.provider === ANTIGRAVITY_PROVIDER
			? conversationEngine
			: tryCheapCompactionEngine(effectiveSettings().models.cheap) ?? piEngineForSpec(conversation, true, undefined, retentionForSlot("strong"));
		return { callPurpose, dispatch, conversationEngine, compactionEngine };
	}
	catch { return modelCatalogUnavailable(conversation); }
}

/** An image preparation in flight over a snapshot of the submission taken
 * when it started. The caller awaits `pending` itself (one await on the raw
 * promise) and hands the result to `merge`. */
export interface ImagePreparation<T = unknown> {
	readonly pending: Promise<T>;
	merge(prepared: T): TurnInput;
}

function preparation<T>(pending: Promise<T>, merge: (prepared: T) => TurnInput): ImagePreparation {
	return { pending, merge };
}

/** Starts the image preparation a fresh submission owes; other inputs have
 * none (and so no await). The input is copied before the preparation
 * starts, so later edits to the caller's object cannot change what is saved. */
export function startImagePreparation(input: TurnInput, engine: PiEngine): ImagePreparation | undefined {
	switch (input.type) {
		case "text": case "thinking": {
			const snapshot = { ...input };
			return preparation(prepareSubmissionImages(snapshot.images, engine), (images) => ({ ...snapshot, images }));
		}
		case "answer": {
			const snapshot = { ...input, answer: { ...input.answer } };
			return preparation(prepareSubmissionImageChannels(snapshot.answer.images, engine), (images) => ({ ...snapshot, answer: { ...snapshot.answer, images } }));
		}
		case "plugin-problem-submission": {
			const snapshot = { ...input };
			return preparation(prepareProblemSubmissionImageChannels(snapshot.images, engine), (images) => ({ ...snapshot, images }));
		}
		case "plugin-question-answer": {
			const snapshot = { ...input };
			return preparation(prepareSubmissionImageChannels(snapshot.images, engine), (images) => ({ ...snapshot, images }));
		}
		default:
			return undefined;
	}
}

export interface ModelGate {
	readonly effective: ReturnType<typeof effectiveSettings>;
	readonly conversation: Conversation;
}

/** THE UNIVERSAL TURN GATE (BYOK, owner, 2026-09-22): a turn needs the
 * CONVERSATION chain — the chat's own model override over the strong
 * slot — and there is no factory floor; when both are empty the turn
 * refuses honestly with the machine-readable 503 envelope (new sessions
 * and continuing ones alike — wake-pipeline turns ride this same path).
 * Placement is deliberate: BEFORE beginTurn (no liveness effects), the
 * write-ahead persist (nothing durable changes), and every downstream
 * resolution (jobs/extraction gate per-need on their own tiers). */
export function resolveModel(chatId: string, record: StoredChat): ModelGate | Response {
	const effective = effectiveSettings();
	const conversation = resolveConversationSpec(record.settings, effective.models.strong);
	if (!conversation) return refuseTurn(chatId, modelsNotConfigured(["strong"]));
	return { effective, conversation };
}

export interface OpenedModel {
	readonly record: StoredChat;
	readonly freshSubmission: boolean;
	readonly resolvers: SubmissionResolvers;
	readonly gate: ModelGate;
	readonly engines: Exclude<ReturnType<typeof buildEngines>, Response>;
	/** Image policy of the engine as it was BEFORE image preparation awaited. */
	readonly capturedPolicy: ReturnType<typeof submissionImagePolicyKey>;
}

/** The per-request context once every gate and image preparation has passed. */
export function newTurnCtx(params: TurnParams, input: TurnInput, opened: OpenedModel): TurnCtx {
	const { chatId, buildAgent, sideContext, deps } = params;
	const { record, freshSubmission, resolvers, gate: { effective, conversation }, engines } = opened;
	const { callPurpose, dispatch, conversationEngine, compactionEngine } = engines;
	const modelIdForCompaction = `${conversationEngine.model.provider}:${conversationEngine.model.id}`;
	const contextWindow = catalogContextLimits().get(modelIdForCompaction);
	const nativeConversation = !buildAgent && conversation.provider === ANTIGRAVITY_PROVIDER;
	return {
		chatId, input, record, buildAgent, sideContext, deps,
		capturedSession: { createdAt: record.createdAt, kind: record.kind },
		freshSubmission,
		questionResolver: resolvers.questionResolver,
		problemResolver: resolvers.problemResolver,
		effective, conversation, callPurpose, dispatch,
		conversationEngine, compactionEngine,
		capturedPolicy: opened.capturedPolicy,
		capturedConversation: JSON.stringify(conversation),
		modelIdForCompaction, contextWindow,
		thresholdTokens: effectiveThresholdTokens(effective.compaction?.thresholdTokens, contextWindow),
		systemPromptTokens: Math.ceil(systemPromptFor(record, effective.agent.prompts, effective.agent.tools[QUERY_SESSIONS_TOOL] !== false).length / 4),
		estimateModel: effective.compaction.includeReasoning ? conversationEngine.model : undefined,
		nativeConversation,
		writeOptions: nativeConversation ? { nativeSettlement: true } : undefined,
		nativePromptAdmitted: false,
		beforeCompaction: record.messages,
		pluginContributions: undefined,
		retryOmissions: new Set<string>(),
		preparation: undefined,
		turnClaimed: false,
		handedOff: false,
		inputSaved: false,
	};
}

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
			canStart: () => !isTurnRunning(ctx.chatId) && connectionBackgroundAllowed(ctx.compactionEngine.model.provider),
			modelId: `${ctx.compactionEngine.model.provider}:${ctx.compactionEngine.model.id}`,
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
	if (!spec || spec.provider === ANTIGRAVITY_PROVIDER) return null;
	const cheapEngine = tryCheapCompactionEngine(fresh.models.cheap);
	if (!cheapEngine && !connectionBackgroundAllowed(spec.provider)) return null;
	let kickEngine: PiEngine;
	try { kickEngine = cheapEngine ?? piEngineForSpec(spec, true, undefined, retentionForSlot("strong")); } catch { return null; }
	const convModelId = `${spec.provider}:${spec.id}`;
	const kickModelId = `${kickEngine.model.provider}:${kickEngine.model.id}`;
	const freshRecord = stores.chatStore.getChat(chatId);
	if (!freshRecord) return null;
	return {
		chatStore: stores.chatStore,
		engine: kickEngine,
		canStart: () => !isTurnRunning(chatId) && connectionBackgroundAllowed(kickEngine.model.provider),
		modelId: kickModelId,
		kind: compactionKind(freshRecord),
		includeReasoning: fresh.compaction.includeReasoning,
		thresholdTokens: effectiveThresholdTokens(
			fresh.compaction?.thresholdTokens,
			catalogContextLimits().get(convModelId),
		),
		systemPromptTokens: Math.ceil(systemPromptFor(freshRecord, fresh.agent.prompts, fresh.agent.tools[QUERY_SESSIONS_TOOL] !== false).length / 4),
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
