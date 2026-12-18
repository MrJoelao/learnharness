import { piEngineForSpec, type PiEngine } from "../../agent/models.ts";
import { isSubscriptionProvider } from "../../agent/subscription-connections.ts";
import { nativeSubscriptionError } from "../../agent/subscription-stream.ts";
import { chatGPTStreamError } from "../../agent/chatgpt-stream.ts";
import { ANTIGRAVITY_PROVIDER } from "../../core/contracts/antigravity.ts";
import { reconstructRequestCause } from "../../core/native-messages.ts";
import { questionRecoveryAppends, retryDrops, type TurnInput } from "../../core/input-events.ts";
import { resolveConversationSpec } from "../../core/settings-resolution.ts";
import { modelsNotConfigured, providerKeyMissing as providerKeyMissingEnvelope } from "../../core/settings.ts";
import { effectiveThresholdTokens } from "../compaction.ts";
import { providerKeyPresent } from "../keys.ts";
import { catalogContextLimits, refreshConnectionCatalog } from "../model-catalog.ts";
import { reconcilePluginQuestionCompatibility, type QuestionTypeResolver } from "../plugin-questions.ts";
import type { ProblemTypeResolver } from "../plugin-problems.ts";
import { getPluginHost } from "../plugins.ts";
import { effectiveSettings, stores } from "../stores.ts";
import { prepareProblemSubmissionImageChannels, prepareSubmissionImageChannels, prepareSubmissionImages, submissionImagePolicyKey } from "../submission-images.ts";
import { isTurnRunning } from "../turn-liveness.ts";
import {
	DispatchState,
	alreadyRunning,
	assertInputTarget,
	connectionBackgroundAllowed,
	inputErrorResponse,
	isFreshSubmission,
	isPluginSubmission,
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

/** The saved record and whether the input is a fresh submission. */
export interface Opening {
	readonly record: StoredChat;
	readonly freshSubmission: boolean;
}

/** Sync refusals on the saved record: pose settlement, input target, a turn
 * already running for a plugin submission. */
function targetRefusal(chatId: string, record: StoredChat, input: TurnInput, freshSubmission: boolean): Response | undefined {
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

export function buildEngines(record: StoredChat, input: TurnInput, conversation: Conversation) {
	const callPurpose = { background: input.type === "steers" || (input.type === "continue" && reconstructRequestCause(record.messages) !== "foreground") };
	const dispatch = new DispatchState();
	try {
		const conversationEngine = piEngineForSpec(conversation, () => callPurpose.background, dispatch.lifecycle, retentionForSlot("strong"));
		const compactionEngine = conversation.provider === ANTIGRAVITY_PROVIDER ? conversationEngine : piEngineForSpec(conversation, true, undefined, retentionForSlot("strong"));
		return { callPurpose, dispatch, conversationEngine, compactionEngine };
	}
	catch { return modelCatalogUnavailable(conversation); }
}

/** An image preparation in flight. The caller awaits `pending` itself, so
 * the await costs exactly the one tick of the prepare promise; `prepared()`
 * then returns the input with the prepared images folded in. */
export interface ImagePreparation {
	readonly pending: Promise<unknown>;
	prepared(): TurnInput;
}

/** Starts the image preparation a fresh submission owes; other inputs have
 * none (and so, as before, no await). The fold-in reaction is registered
 * before the caller's await, so it runs first in the same tick. */
export function startImagePreparation(input: TurnInput, engine: PiEngine): ImagePreparation | undefined {
	let result = input;
	const fold = <T>(pending: Promise<T>, merge: (prepared: T) => TurnInput): ImagePreparation => {
		pending.then((prepared) => { result = merge(prepared); }, () => undefined);
		return { pending, prepared: () => result };
	};
	let preparation: ImagePreparation | undefined;
	switch (input.type) {
		case "text": case "thinking":
			preparation = fold(prepareSubmissionImages(input.images, engine), (images) => ({ ...input, images }));
			break;
		case "answer":
			preparation = fold(prepareSubmissionImageChannels(input.answer.images, engine), (images) => ({ ...input, answer: { ...input.answer, images } }));
			break;
		case "plugin-problem-submission":
			preparation = fold(prepareProblemSubmissionImageChannels(input.images, engine), (images) => ({ ...input, images }));
			break;
		case "plugin-question-answer":
			preparation = fold(prepareSubmissionImageChannels(input.images, engine), (images) => ({ ...input, images }));
			break;
	}
	return preparation;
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
}

/** The per-request context once every gate and image preparation has passed. */
export function newTurnCtx(params: TurnParams, input: TurnInput, opened: OpenedModel): TurnCtx {
	const { chatId, buildAgent, sideContext, deps } = params;
	const { record, freshSubmission, resolvers, gate: { effective, conversation }, engines } = opened;
	const { callPurpose, dispatch, conversationEngine, compactionEngine } = engines;
	const modelIdForCompaction = `${conversationEngine.model.provider}:${conversationEngine.model.id}`;
	const contextWindow = catalogContextLimits().get(modelIdForCompaction);
	return {
		chatId, input, record, buildAgent, sideContext, deps,
		capturedSession: { createdAt: record.createdAt, kind: record.kind },
		freshSubmission,
		questionResolver: resolvers.questionResolver,
		problemResolver: resolvers.problemResolver,
		effective, conversation, callPurpose, dispatch,
		conversationEngine, compactionEngine,
		capturedPolicy: submissionImagePolicyKey(conversationEngine),
		capturedConversation: JSON.stringify(conversation),
		modelIdForCompaction, contextWindow,
		thresholdTokens: effectiveThresholdTokens(effective.compaction?.thresholdTokens, contextWindow),
		systemPromptTokens: Math.ceil(systemPromptFor(record, effective.agent.prompts).length / 4),
		estimateModel: effective.compaction.includeReasoning ? conversationEngine.model : undefined,
		nativeConversation: !buildAgent && conversation.provider === ANTIGRAVITY_PROVIDER,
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
