import type { createJobRunner } from "../../agent/subagents/runner.ts";
import type { createExtractionPipeline } from "../../agent/subagents/extraction.ts";
import type { PiEngine } from "../../agent/models.ts";
import { composeInstructions, type AgentBuildOptions, type TeachingAgent } from "../../agent/teacher-agent.ts";
import { readPersonalInstructions } from "../../agent/prompt-segments.ts";
import { connectionBackgroundAllowed as subscriptionBackgroundAllowed } from "../../agent/subscription-connections.ts";
import type { SubscriptionDispatchLifecycle, SubscriptionRequestCycle } from "../../agent/subscription-request-cycle.ts";
import { CLAUDE_CODE_PROVIDER } from "../../core/contracts/claude-code.ts";
import { ANTIGRAVITY_PROVIDER } from "../../core/contracts/antigravity.ts";
import type { CallUsage, ChatRecord } from "../../core/contracts.ts";
import {
	ChatInputError,
	assertNativeSubmissionTarget,
	assertPluginQuestionInputAllowed,
	type TurnInput,
} from "../../core/input-events.ts";
import { pendingPluginQuestionOf, type LhMessage } from "../../core/native-messages.ts";
import { samePluginQuestionOccurrence } from "../../core/plugin-questions.ts";
import { resolveConversationSpec } from "../../core/settings-resolution.ts";
import type { ModelSlotName, ProviderKeyMissing, ModelsNotConfigured } from "../../core/settings.ts";
import { nativePoseError } from "../antigravity-pose.ts";
import { providerKeyPresent } from "../keys.ts";
import type { NativeConfirmedInputs } from "../pi/native-confirmed-inputs.ts";
import { requirePluginProblemTarget, type ProblemTypeResolver } from "../plugin-problems.ts";
import type { QuestionTypeResolver } from "../plugin-questions.ts";
import type { SideChatService } from "../side-chat.ts";
import type { ChatWriteOptions } from "../../core/ports.ts";
import { effectiveSettings, stores } from "../stores.ts";
import { catalogContextLimits } from "../model-catalog.ts";
import { submissionImagePolicyKey } from "../submission-images.ts";
import { teachingStyleBodyForRecord } from "../teaching-styles.ts";
import type { WidgetService } from "../widgets.ts";
import { endTurn } from "../turn-liveness.ts";
import type { TurnPreparation } from "../turn-preparation.ts";
import { unregisterTurn } from "../turn-runs.ts";

/** What the chat store returns for one chat. */
export type StoredChat = NonNullable<ReturnType<typeof stores.chatStore.getChat>>;
export type BuildAgent = (opts: AgentBuildOptions & { teaching: boolean }) => TeachingAgent;
export type SideContextSource = Pick<SideChatService, "snapshot">;

/** The module-level services chat-handler.ts owns; handed to every turn. */
export interface ChatDeps {
	readonly jobRunner: ReturnType<typeof createJobRunner>;
	readonly widgets: WidgetService;
	readonly extraction: ReturnType<typeof createExtractionPipeline>;
}

export type PluginSubmissionInput = Extract<TurnInput, { type: "plugin-question-answer" | "plugin-problem-submission" }>;
export type PluginQuestionInput = Extract<TurnInput, { type: "plugin-question-answer" }>;

export function isPluginSubmission(input: TurnInput): input is PluginSubmissionInput {
	return input.type === "plugin-question-answer" || input.type === "plugin-problem-submission";
}

/** Job wakes and browser continuations: no learner action started them. */
export function isAutomaticTurn(input: TurnInput): boolean {
	return input.type === "steers" || input.type === "continue";
}

export function isFreshSubmission(input: TurnInput): boolean {
	return input.type === "text" || input.type === "thinking" || input.type === "answer" || isPluginSubmission(input);
}

/** Which side-chat exchanges a subscription request has dispatched, and the
 * request cycle (created later in the turn) that owns the dispatch lifecycle. */
export class DispatchState {
	requestCycle: SubscriptionRequestCycle | undefined;
	readonly tentative = new Set<string>();
	readonly admitted = new Set<string>();
	prepared = new Set<string>();
	admit(): void {
		for (const id of this.prepared) this.admitted.add(id);
	}
	readonly lifecycle: SubscriptionDispatchLifecycle = {
		captured: (scope) => this.requestCycle?.captured(scope),
		beforeDispatch: (scope) => { this.requestCycle?.beforeDispatch(scope); this.admit(); },
		noDispatch: (kind) => this.requestCycle?.noDispatch(kind),
	};
}

/** Everything one admitted request shares across its phases. Fields marked
 * mutable are reassigned by later phases exactly where the old closure
 * variables were; every phase reads them at call time. */
export interface TurnCtx {
	readonly chatId: string;
	input: TurnInput;
	record: StoredChat;
	readonly buildAgent: BuildAgent | undefined;
	readonly sideContext: SideContextSource;
	readonly deps: ChatDeps;
	readonly capturedSession: { readonly createdAt: ChatRecord["createdAt"]; readonly kind: ChatRecord["kind"] };
	readonly freshSubmission: boolean;
	readonly questionResolver: QuestionTypeResolver | undefined;
	readonly problemResolver: ProblemTypeResolver | undefined;
	readonly effective: ReturnType<typeof effectiveSettings>;
	readonly conversation: NonNullable<ReturnType<typeof resolveConversationSpec>>;
	readonly callPurpose: { background: boolean };
	readonly dispatch: DispatchState;
	readonly conversationEngine: PiEngine;
	readonly compactionEngine: PiEngine;
	readonly capturedPolicy: ReturnType<typeof submissionImagePolicyKey>;
	readonly capturedConversation: string;
	readonly modelIdForCompaction: string;
	readonly contextWindow: ReturnType<ReturnType<typeof catalogContextLimits>["get"]>;
	readonly thresholdTokens: number;
	readonly systemPromptTokens: number;
	readonly estimateModel: PiEngine["model"] | undefined;
	readonly nativeConversation: boolean;
	/** Native turns make every input and settlement write atomic. */
	readonly writeOptions: ChatWriteOptions | undefined;
	nativePromptAdmitted: boolean;
	readonly beforeCompaction: ChatRecord["messages"];
	pluginContributions: AgentBuildOptions["pluginContributions"];
	retryOmissions: Set<string>;
	preparation: TurnPreparation | undefined;
	turnClaimed: boolean;
	handedOff: boolean;
	inputSaved: boolean;
}

/** Per-turn state born at write-ahead persistence. */
export interface TurnRun {
	readonly appends: LhMessage[];
	readonly merged: ChatRecord["messages"];
	readonly agentMessages: ChatRecord["messages"];
	readonly stagedAutomatic: boolean;
	persistBaseCount: number;
	readonly steps: CallUsage[];
	readonly turnUsageId: string;
	/** Provider-qualified model stamp for the usage log, captured before the agent is built. */
	readonly usageModel: string;
	pendingSideBudgetError: Error | undefined;
	nativeInputs: NativeConfirmedInputs | undefined;
	stamped: readonly LhMessage[];
	agent: TeachingAgent | undefined;
}

export function liveAgent(run: TurnRun): TeachingAgent {
	if (!run.agent) throw new Error("The turn agent is not constructed yet.");
	return run.agent;
}

/** Full system prompt string used for token-budget / compaction estimates. */
export function systemPromptFor(
	record: Pick<ChatRecord, "kind" | "teachingStyle">,
	switches: Record<string, boolean>,
	hasSessionMemory = false,
): string {
	const kind = record.kind === "practice" ? "practice" : "teacher";
	const builtinPrompt = composeInstructions(
		kind,
		switches,
		{ hasSessionMemory, ...(kind === "practice" ? {} : { styleBody: teachingStyleBodyForRecord(record, switches) }) },
	);
	const personal = readPersonalInstructions();
	return personal ? `${builtinPrompt}\n\n---\n\n${personal}` : builtinPrompt;
}

/** Fresh check only at new background-run admission; never cancel a run
 * already in progress when the opt-in is switched off. */
export function connectionBackgroundAllowed(provider: string): boolean {
	return subscriptionBackgroundAllowed(provider) && ((provider !== CLAUDE_CODE_PROVIDER && provider !== ANTIGRAVITY_PROVIDER) || providerKeyPresent(provider));
}

/** Slot policy is independent of model overrides. Read fresh per operation,
 * including parked conversations, background loops and compaction.
 * Defaults to "short" so prompt caching stays active unless the user
 * explicitly picks "none" or "long". */
export function retentionForSlot(slot: ModelSlotName) {
	return () => stores.settingsStore.readSettings()?.models?.[slot]?.cacheRetention ?? "short";
}

export function poseAdmission(freshSubmission: boolean, candidate: StoredChat) {
	if (!freshSubmission) return;
	return nativePoseError(candidate);
}

export function unknownChat(): Response {
	return Response.json({ error: "Unknown chat" }, { status: 404 });
}

export function alreadyRunning(): Response {
	return Response.json({ error: "A turn is already running for this session" }, { status: 409 });
}

export function refuseTurn(chatId: string, envelope: ProviderKeyMissing | ModelsNotConfigured): Response {
	console.info(`[chat ${chatId}] turn refused — ${JSON.stringify(envelope)}`);
	return Response.json(envelope, { status: 503 });
}

/** A ChatInputError is the honest 400; anything else is not ours to swallow. */
export function inputErrorResponse(err: unknown): Response {
	if (err instanceof ChatInputError) return Response.json({ error: err.message }, { status: 400 });
	throw err;
}

export function matchingPendingQuestion(messages: readonly LhMessage[], input: PluginQuestionInput) {
	const pending = pendingPluginQuestionOf(messages);
	return pending && pending.questionId === input.questionId && samePluginQuestionOccurrence(pending.occurrence, input.occurrence) ? pending : undefined;
}

/** Throws ChatInputError when the input no longer targets the saved record. */
export function assertInputTarget(record: StoredChat, input: TurnInput): void {
	assertPluginQuestionInputAllowed(record.messages, input);
	if (input.type !== "steers") assertNativeSubmissionTarget(record.messages, input);
	if (input.type === "plugin-problem-submission") requirePluginProblemTarget(record, input);
	if (input.type === "plugin-question-answer" && !matchingPendingQuestion(record.messages, input))
		throw new ChatInputError("This question is no longer pending. Sync the saved session before trying again.");
}

export function releaseOwnership(ctx: TurnCtx): void {
	if (ctx.preparation) ctx.preparation.finish();
	else { endTurn(ctx.chatId); unregisterTurn(ctx.chatId); }
}
