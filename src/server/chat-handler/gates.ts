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

interface SubmissionResolvers {
	questionResolver?: QuestionTypeResolver;
	problemResolver?: ProblemTypeResolver;
}

/** Everything the early gates decide before any engine exists. */
interface Preflight {
	readonly record: StoredChat;
	readonly freshSubmission: boolean;
	readonly resolvers: SubmissionResolvers;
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

async function resolveSubmissionTypes(input: PluginSubmissionInput): Promise<SubmissionResolvers | Response> {
	if (input.type === "plugin-problem-submission") {
		try {
			const host = await getPluginHost();
			return { problemResolver: (pluginId, typeId, version) => host.resolveProblemType(pluginId, typeId, version) };
		} catch { return Response.json({ error: "Problem unavailable" }, { status: 400 }); }
	}
	try {
		const host = await getPluginHost();
		return { questionResolver: (pluginId, typeId, version) => host.resolveQuestionType(pluginId, typeId, version) };
	} catch { return Response.json({ error: "Question unavailable" }, { status: 400 }); }
}

/** Refuse an ineligible Retry before catalog refresh, compaction, or any
 * turn/write effects. Revalidate after the awaited gates below too. */
function retryRefusal(record: StoredChat, input: TurnInput): Response | undefined {
	try {
		if (input.type === "retry") retryDrops(record.messages);
		if (input.type === "retry-question") questionRecoveryAppends(record.messages, input);
	} catch (err) { return inputErrorResponse(err); }
}

async function preflight(chatId: string, input: TurnInput): Promise<Preflight | Response> {
	await reconcilePluginQuestionCompatibility(stores.chatStore, chatId);
	const record = stores.chatStore.getChat(chatId);
	if (!record) return unknownChat();
	const freshSubmission = isFreshSubmission(input);
	const refusal = targetRefusal(chatId, record, input, freshSubmission);
	if (refusal) return refusal;
	const resolvers = isPluginSubmission(input) ? await resolveSubmissionTypes(input) : {};
	if (resolvers instanceof Response) return resolvers;
	const retry = retryRefusal(record, input);
	if (retry) return retry;
	return { record, freshSubmission, resolvers };
}

function needsCatalogRefresh(provider: string): boolean {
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
function providerRefusal(chatId: string, input: TurnInput, freshSubmission: boolean, provider: string): Response | undefined {
	const refreshed = stores.chatStore.getChat(chatId);
	if (!refreshed) return unknownChat();
	const poseError = poseAdmission(freshSubmission, refreshed);
	if (poseError) return Response.json({ error: poseError }, { status: 409 });
	if (isSubscriptionProvider(provider) && input.type === "steers" && !connectionBackgroundAllowed(provider)) {
		return Response.json({ error: "Background use is off for this connection. Automatic follow-up remains deferred in its queue." }, { status: 403 });
	}
	if (!providerKeyPresent(provider)) return refuseTurn(chatId, providerKeyMissingEnvelope(provider, ["strong"]));
}

type Conversation = NonNullable<ReturnType<typeof resolveConversationSpec>>;

function modelCatalogUnavailable(conversation: Conversation): Response {
	const error = conversation.provider === "chatgpt" ? chatGPTStreamError("model catalog")
		: isSubscriptionProvider(conversation.provider) ? nativeSubscriptionError(conversation.provider, "model catalog")
		: "The selected model is unavailable.";
	return Response.json({ error }, { status: 503 });
}

function buildEngines(conversation: Conversation, callPurpose: { background: boolean }, dispatch: DispatchState) {
	try {
		const conversationEngine = piEngineForSpec(conversation, () => callPurpose.background, dispatch.lifecycle, retentionForSlot("strong"));
		const compactionEngine = conversation.provider === ANTIGRAVITY_PROVIDER ? conversationEngine : piEngineForSpec(conversation, true, undefined, retentionForSlot("strong"));
		return { conversationEngine, compactionEngine };
	}
	catch { return modelCatalogUnavailable(conversation); }
}

/** Starts the image preparation a fresh submission owes; other inputs have
 * none (and so, as before, no await). */
function imagePreparation(input: TurnInput, engine: PiEngine): Promise<TurnInput> | undefined {
	switch (input.type) {
		case "text": case "thinking":
			return prepareSubmissionImages(input.images, engine).then((images) => ({ ...input, images }));
		case "answer":
			return prepareSubmissionImageChannels(input.answer.images, engine).then((images) => ({ ...input, answer: { ...input.answer, images } }));
		case "plugin-problem-submission":
			return prepareProblemSubmissionImageChannels(input.images, engine).then((images) => ({ ...input, images }));
		case "plugin-question-answer":
			return prepareSubmissionImageChannels(input.images, engine).then((images) => ({ ...input, images }));
		default:
			return undefined;
	}
}

interface ModelGate {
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
async function admitModel(chatId: string, input: TurnInput, early: Preflight): Promise<ModelGate | Response> {
	const effective = effectiveSettings();
	const conversation = resolveConversationSpec(early.record.settings, effective.models.strong);
	if (!conversation) return refuseTurn(chatId, modelsNotConfigured(["strong"]));
	if (needsCatalogRefresh(conversation.provider)) await refreshConnectionCatalog(conversation.provider);
	const refusal = providerRefusal(chatId, input, early.freshSubmission, conversation.provider);
	if (refusal) return refusal;
	return { effective, conversation };
}

/** Run the early gates and build the per-request context: record, resolved
 * conversation, engines, prepared images and the compaction budget inputs. */
export async function openTurn(params: TurnParams): Promise<TurnCtx | Response> {
	const { chatId, buildAgent, sideContext, deps } = params;
	let input = params.input;
	const early = await preflight(chatId, input);
	if (early instanceof Response) return early;
	const { record, freshSubmission, resolvers } = early;
	const gate = await admitModel(chatId, input, early);
	if (gate instanceof Response) return gate;
	const { effective, conversation } = gate;

	const callPurpose = { background: input.type === "steers" || (input.type === "continue" && reconstructRequestCause(record.messages) !== "foreground") };
	const dispatch = new DispatchState();
	const engines = buildEngines(conversation, callPurpose, dispatch);
	if (engines instanceof Response) return engines;
	const { conversationEngine, compactionEngine } = engines;
	const capturedPolicy = submissionImagePolicyKey(conversationEngine);
	const capturedConversation = JSON.stringify(conversation);
	const pendingImages = imagePreparation(input, conversationEngine);
	if (pendingImages) {
		try { input = await pendingImages; }
		catch (err) { return inputErrorResponse(err); }
	}
	const modelIdForCompaction = `${conversationEngine.model.provider}:${conversationEngine.model.id}`;
	const contextWindow = catalogContextLimits().get(modelIdForCompaction);
	return {
		chatId, input, record, buildAgent, sideContext, deps,
		capturedSession: { createdAt: record.createdAt, kind: record.kind },
		freshSubmission,
		questionResolver: resolvers.questionResolver,
		problemResolver: resolvers.problemResolver,
		effective, conversation, callPurpose, dispatch,
		conversationEngine, compactionEngine, capturedPolicy, capturedConversation,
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
