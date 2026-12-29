import fs from "node:fs";
import type { Usage } from "@earendil-works/pi-ai";
import {
	createPracticeAgent,
	createProberAgent,
	createTeacherAgent,
	type AgentBuildOptions,
	type TeachingAgent,
} from "../../agent/teacher-agent.ts";
import { verifyAcpResumePrefix } from "../../agent/antigravity/acp-agent.ts";
import { connectionScopeCurrent, isSubscriptionProvider } from "../../agent/subscription-connections.ts";
import { SubscriptionRequestCycle } from "../../agent/subscription-request-cycle.ts";
import { checkOwed } from "../../agent/teaching-check.ts";
import { COMPACTION_RESERVE_TOKENS } from "../../core/compaction.ts";
import { ANTIGRAVITY_PROVIDER } from "../../core/contracts/antigravity.ts";
import { CLAUDE_CODE_PROVIDER } from "../../core/contracts/claude-code.ts";
import type { TurnInput } from "../../core/input-events.ts";
import {
	asAgentMessages,
	hasProbeDone,
	hasUnresolvedQuestion,
	isNeutralTailMarker,
	pluginQuestionResultMatches,
	pendingPluginQuestionOf,
	questionCallsOf,
	type LhMessage,
} from "../../core/native-messages.ts";
import { QUESTION_TOOLS } from "../../core/pending.ts";
import { readPluginQuestionMessageAnnotation, samePluginQuestionOccurrence, type PluginQuestionOccurrence } from "../../core/plugin-questions.ts";
import { effectiveMaxTopics } from "../../core/settings.ts";
import { graphToolsEnabled } from "../../core/settings-resolution.ts";
import { sideConversationEntries } from "../../core/side-chat.ts";
import { courseLessonsByChat, readCourseSnapshot } from "../courses.ts";
import { projectedContextTokens } from "../compaction.ts";
import { deliverJobResult, noteSteersDurable, restoreUncommittedAutomatic } from "../jobs.ts";
import { NativeConfirmedInputs } from "../pi/native-confirmed-inputs.ts";
import { searchAvailable } from "../search.ts";
import { savedSessionMemory } from "../session-query/evidence.ts";
import { materialPathFor } from "../session-documents.ts";
import { ANTIGRAVITY_SIDE_CONTEXT_BUDGET_ERROR, SIDE_CONTEXT_BUDGET_ERROR, nativeSideBudget, sideContextWindow } from "../side-context-budget.ts";
import { stores } from "../stores.ts";
import { requireForegroundTurn } from "../turn-runs.ts";
import { teachingStyleBodyForRecord, teachingStyleRequiresQuestion } from "../teaching-styles.ts";
import { liveAgent, type TurnCtx, type TurnRun } from "./context.ts";

function collectUsage(run: TurnRun, usage: Usage): void {
	run.steps.push({
		inputTokens: usage.input,
		outputTokens: usage.output,
		cacheReadTokens: usage.cacheRead,
		cacheWriteTokens: usage.cacheWrite,
		cacheWrite1hTokens: usage.cacheWrite1h ?? 0,
		// Optional in pi's Usage — persisted as 0, never dropped.
		reasoningTokens: usage.reasoning ?? 0,
	});
}

function openRequestCycle(ctx: TurnCtx, run: TurnRun): void {
	const { chatId } = ctx;
	if (!isSubscriptionProvider(ctx.conversation.provider)) return;
	ctx.dispatch.requestCycle = new SubscriptionRequestCycle({
		initialMessages: asAgentMessages(run.agentMessages),
		staged: run.stagedAutomatic ? asAgentMessages(run.appends) : undefined,
		foregroundOwed: !ctx.callPurpose.background,
		purpose: ctx.callPurpose,
		scopeCurrent: (scope) => connectionScopeCurrent(ctx.conversation.provider, scope),
		commitStaged: () => {
			stores.chatStore.saveMessages(chatId, run.merged, ctx.writeOptions);
			run.persistBaseCount = run.merged.length;
			noteSteersDurable(chatId, run.merged);
		},
		restoreAutomatic: (automaticIds, retainedIds) => restoreUncommittedAutomatic(chatId, liveAgent(run), automaticIds, retainedIds),
	});
}

function nativeInputStart(ctx: TurnCtx, run: TurnRun): number {
	const { agentMessages, appends } = run;
	const savedCount = agentMessages.length - appends.length;
	// A deferred practice dismissal can append a synthetic conclude call.
	// Render its call in the handoff and keep the result with current input.
	const generatedCall = appends.findLastIndex(message => message.role === "assistant");
	// Retry/Continue already have their runnable input on disk. Keep the
	// restored tail, including its whole tool-result batch, in current input.
	const boundary = generatedCall >= 0 ? savedCount + generatedCall + 1
		: ctx.input.type === "retry" || ctx.input.type === "continue" ? agentMessages.findLastIndex(message => message.role === "assistant") + 1
		: savedCount;
	return agentMessages.slice(0, boundary).filter(message => (message as { role: string }).role !== "system").length;
}

function nativeOptions(ctx: TurnCtx, run: TurnRun): Pick<AgentBuildOptions, "acpResume" | "onNativePromptDispatched"> {
	if (!ctx.nativeConversation) return {};
	const { chatId } = ctx;
	const requiredBatch = nativeAnswerBatch(ctx.record.messages, ctx.input, run.appends);
	return {
		acpResume: {
			resume: stores.chatStore.getChat(chatId)?.antigravityResume,
			invalidateResume: () => stores.chatStore.saveAntigravityResume(chatId),
			historyHandoff: {
				inputStart: nativeInputStart(ctx, run), tutoringReplay: true, requiredBatch,
				onReplayRefused: () => requireForegroundTurn(chatId),
			},
		},
		onNativePromptDispatched: (messages) => {
			// Each actual ACP prompt admits its own snapshot, including
			// overlapping native steering prompts. A failed setup or local
			// context refusal must leave undelivered references pending.
			ctx.nativePromptAdmitted = true;
			run.nativeInputs?.notePrompt(messages);
			for (const message of messages) {
				const id = (message as LhMessage).id;
				if (ctx.dispatch.tentative.has(id)) ctx.dispatch.admitted.add(id);
			}
		},
	};
}

function sourceDocuments(ctx: TurnCtx, keepSplitMaterial: boolean) {
	return (ctx.record.sourceDocuments ?? []).filter((doc) => keepSplitMaterial || !doc.origin).map((doc) => {
		const candidate = materialPathFor(doc.sourceId);
		return fs.existsSync(candidate) ? { ...doc, path: candidate } : doc;
	});
}

function teachingOptions(ctx: TurnCtx, teaching: boolean): Pick<AgentBuildOptions, "teachingStyleBody" | "checkOwed"> {
	const { record, effective } = ctx;
	return {
		// Only the teacher is styled (read per turn from the record); the
		// prober and practitioner ignore this field.
		...(record.kind !== "practice" && teaching ? { teachingStyleBody: teachingStyleBodyForRecord(record, effective.agent.prompts) } : {}),
		...(teaching && teachingStyleRequiresQuestion(record.teachingStyle) && record.tree?.nodes.length &&
			checkOwed(record.messages, record.tree, ctx.input) ? { checkOwed: true } : {}),
	};
}

/** CROSS-STREAM SEAM (P2 reconciliation, 2026-09-19): `toolToggles`
 * rides the build opts as the user-level DELTA map (absent key =
 * enabled). The definitive toggleable set is TOGGLEABLE_TOOLS — the
 * sub-agent JOB tools (research/demo/visual/pdf; adjudicated with the
 * user: quiz/ask/fs/plan/probe_done are always-on). The main-session query
 * port is injected here, never in the side-chat or background composition
 * paths. */
function agentOptions(ctx: TurnCtx, run: TurnRun, teaching: boolean): AgentBuildOptions {
	const { record, effective } = ctx;
	const organization = readCourseSnapshot(stores.organizationV2Store, stores.chatStore);
	const membership = courseLessonsByChat(organization).get(ctx.chatId);
	const { course, lesson } = membership ?? {};
	const sources = (course?.sources ?? []).flatMap((source) => {
		const path = materialPathFor(source.sourceId);
		const ranges = lesson?.material?.filter((range) => range.sourceId === source.sourceId) ?? [];
		return fs.existsSync(path) ? [{ name: source.name, path, ranges }] : [];
	});
	const keepSplitMaterial = !lesson?.materialEdited && !lesson?.material?.some(
		(range) => !course?.sources.some((source) => source.sourceId === range.sourceId),
	);
	return {
		pluginContributions: ctx.pluginContributions,
		engine: ctx.conversationEngine,
		callPurpose: ctx.callPurpose,
		requestCycle: ctx.dispatch.requestCycle,
		...nativeOptions(ctx, run),
		messages: asAgentMessages(run.agentMessages),
		references: record.references ?? [],
		sourceDocuments: sourceDocuments(ctx, keepSplitMaterial),
		...(course && lesson ? { courseLesson: { title: lesson.title, goal: lesson.goal, instructions: course.instructions, sources } } : {}),
		maxTopics: effectiveMaxTopics(stores.settingsStore.readSettings() ?? undefined),
		validateContext: (messages) => validateContext(ctx, run, messages),
		contextUpdates: (messages) => contextUpdates(ctx, run, messages),
		onUsage: (usage) => collectUsage(run, usage),
		toolToggles: effective.agent.tools,
		sessionMemory: savedSessionMemory,
		// Debug (owner, 2026-10-04): teacher/prober raw provider events under
		// LH_PROVIDER_EVENTS=1 (provider-events.ts); no-op otherwise.
		chatId: ctx.chatId,
		// The prompt-override switches (P2, 2026-09-19): same resolution
		// point as the tool delta — the agent layer composes the system
		// prompt fresh per turn, swapping in any enabled override segments.
		promptSwitches: effective.agent.prompts,
		...teachingOptions(ctx, teaching),
	};
}

function practiceAgent(ctx: TurnCtx, agentOpts: AgentBuildOptions): TeachingAgent {
	const { chatId, effective, deps } = ctx;
	return createPracticeAgent(
		{
			chatId,
			chatStore: stores.chatStore,
			// TARGET VALIDATION (owner round 9): the practice tools read the
			// WHOLE graph fresh per pose — targets validate against every
			// proposition, not just the session's picks (pickless sessions
			// and future graph-tools poses stay valid).
			graphNodes: () => stores.graphStore.readNodes(),
			// THE RARELY-NEEDED SET (owner round 10): research + pdf jobs
			// (same runner/gating as the teacher's — research honestly
			// absent when no engine is live) and the map readers behind
			// the SAME settings gate as the prober's.
			jobs: {
				chatId,
				jobStore: stores.jobStore,
				spawn: (job, input) => void deps.jobRunner.runJob(job.id, input),
				searchAvailable,
			},
			...(graphToolsEnabled(effective) ? { graph: { chatStore: stores.chatStore, graphStore: stores.graphStore } } : {}),
		},
		agentOpts,
	);
}

function teacherAgent(ctx: TurnCtx, agentOpts: AgentBuildOptions): TeachingAgent {
	const { chatId, deps } = ctx;
	return createTeacherAgent(
		{
			chatId,
			chatStore: stores.chatStore,
			jobStore: stores.jobStore,
			spawn: (job, input) => void deps.jobRunner.runJob(job.id, input),
			// The registry drop's signal (2026-09-20): no live engine
			// = no research tool in the teacher's registry.
			searchAvailable,
		},
		agentOpts,
	);
}

function proberAgent(ctx: TurnCtx, agentOpts: AgentBuildOptions): TeachingAgent {
	const { chatId, effective, deps } = ctx;
	return createProberAgent(
		{
			chatId,
			chatStore: stores.chatStore,
			deliver: (steer) => void deliverJobResult(steer),
			// Fix wave (2026-09-20): the prober carries research + pdf
			// dispatch (owner ruling — phase-omnipresent), so its ctx
			// needs the same job wiring as the teacher's.
			jobStore: stores.jobStore,
			spawn: (job, input) => void deps.jobRunner.runJob(job.id, input),
			searchAvailable,
			// The map reader (wave 7): the prober reads the learner's
			// knowledge graph through tools when the gate opens —
			// graph master switch AND the agent.graphTools toggle.
			...(graphToolsEnabled(effective) ? { graphStore: stores.graphStore } : {}),
		},
		agentOpts,
	);
}

/** Tests inject a factory: the agent is stateless per turn, so each
 * request builds a fresh one off the record — the factory mirrors that
 * seam exactly. Wave B: the record IS the agent state (native messages;
 * the record's id field strips at the wire in toLlmMessages).
 * PRACTICE BRANCH (owner design, 2026-10-04): a kind:"practice"
 * session builds the practitioner from turn 1 — no prober→teacher
 * split, no plan/question tools; problem + conclude and the practice
 * side-tool registry. buildAgent stays honored (the test seam is
 * uniform across kinds). */
function createAgentFor(ctx: TurnCtx, agentOpts: AgentBuildOptions, teaching: boolean): TeachingAgent {
	if (ctx.buildAgent) return ctx.buildAgent({ ...agentOpts, teaching });
	if (ctx.record.kind === "practice") return practiceAgent(ctx, agentOpts);
	return teaching ? teacherAgent(ctx, agentOpts) : proberAgent(ctx, agentOpts);
}

/** AGENT CONSTRUCTION BRANCH: the transcript
 * is the seam — a probe_done call in the record means the probe is
 * concluded: build the TEACHER (planning + the full toolset). Otherwise
 * the session is still probing: build the PROBER (quiz/ask + probe_done).
 * Both share this whole composition (write-ahead persist, liveness,
 * steers, usage, extraction) — only the agent differs.
 *
 * BYOK (owner, 2026-09-22): the conversation chain was resolved by the
 * turn gate (chat.model override → strong slot → refused) — the engine
 * build is pure from here; thinking levels clamp natively. (Built once
 * above the compaction gate; reused verbatim.) */
export function constructTurnAgent(ctx: TurnCtx, run: TurnRun): void {
	const teaching = hasProbeDone(run.agentMessages);
	openRequestCycle(ctx, run);
	run.nativeInputs = ctx.nativeConversation ? new NativeConfirmedInputs(run.agentMessages) : undefined;
	const agent = createAgentFor(ctx, agentOptions(ctx, run, teaching), teaching);
	run.agent = agent;
	// Inline widgets (plan D3/D6): teacher and practice turns only — the
	// prober has no widgets, so its fences stay plain code.
	if (teaching || ctx.record.kind === "practice") agent.subscribe((event) => ctx.deps.widgets.observe(ctx.chatId, event));
	// A test-injected agent gets no usage collector (tests assert the
	// transcript, not the money channel); when it's ours, usage flows through
	// the factory's subscription (wired above via onUsage).
}

type ToolResultMessage = Extract<LhMessage, { role: "toolResult" }>;
type AssistantMessage = Extract<LhMessage, { role: "assistant" }>;
type ToolCall = Extract<AssistantMessage["content"][number], { type: "toolCall" }>;
type QuestionAnnotation = ReturnType<typeof readPluginQuestionMessageAnnotation>;

/** The occurrence a final learner result answers, when the submitted result
 * really is that question's. */
function answeredOccurrence(messages: readonly LhMessage[], input: TurnInput, submitted: ToolResultMessage): PluginQuestionOccurrence | undefined {
	if (input.type === "answer") {
		const pending = questionCallsOf(messages).find(call => call.status === "answerable");
		if (pending?.toolCallId !== submitted.toolCallId || pending.tool !== submitted.toolName) return undefined;
		return { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool };
	}
	if (input.type !== "plugin-question-answer") return undefined;
	const target = pendingPluginQuestionOf(messages)?.occurrence;
	if (!target || !submitted.lhQuestionOccurrence || !samePluginQuestionOccurrence(target, submitted.lhQuestionOccurrence)) return undefined;
	return target;
}

/** Legacy results have no occurrence annotation; bind them by call id. */
function legacyResultMatches(result: LhMessage, call: ToolCall, annotation: QuestionAnnotation): boolean {
	if (result.role !== "toolResult" || result.toolCallId !== call.id || result.toolName !== call.name || result.lhQuestionOccurrence) return false;
	if (result.isError) return true;
	return annotation.status === "absent" && (!(QUESTION_TOOLS as readonly string[]).includes(call.name) || result.details != null);
}

function occurrenceOf(owner: AssistantMessage, contentIndex: number, call: ToolCall): PluginQuestionOccurrence {
	return { messageId: owner.id, contentIndex, toolCallId: call.id, toolName: call.name };
}

/** The one saved result of a sibling call in the batch, if it has exactly one. */
function siblingResult(owner: AssistantMessage, batch: { tail: readonly LhMessage[]; adjacent: readonly LhMessage[] }, contentIndex: number, call: ToolCall): LhMessage | undefined {
	const { tail, adjacent } = batch;
	const occurrence = occurrenceOf(owner, contentIndex, call);
	const annotation = readPluginQuestionMessageAnnotation(owner, contentIndex);
	const bound = annotation.status === "posed" || annotation.status === "unreadable";
	const results = bound ? tail.filter(result => pluginQuestionResultMatches(result, occurrence, annotation))
		: adjacent.filter(result => legacyResultMatches(result, call, annotation));
	if (results.length !== 1) return undefined;
	const sameCallElsewhere = owner.content.some((other, index) => index !== contentIndex && other.type === "toolCall" && other.id === call.id && other.name === call.name);
	if (!bound && sameCallElsewhere) return undefined;
	return results[0];
}

/** A final learner result can wake a whole tool batch, not just its call.
 * Supply exact source occurrences and already-saved results to ACP; the new
 * result stays in current input, outside the bounded historical handoff. */
export function nativeAnswerBatch(messages: readonly LhMessage[], input: TurnInput, appends: readonly LhMessage[]) {
	const submitted = appends[0];
	if (appends.length !== 1 || submitted?.role !== "toolResult") return;
	const target = answeredOccurrence(messages, input, submitted);
	if (!target) return;
	const ownerAt = messages.findIndex(message => message.id === target.messageId);
	const owner = messages[ownerAt];
	if (owner?.role !== "assistant") return;

	const tail = messages.slice(ownerAt + 1);
	// Legacy results have no occurrence annotation. Bind them only within
	// the adjacent batch, modulo the same neutral markers as continuation.
	const end = tail.findIndex(message => message.role !== "toolResult" && !isNeutralTailMarker(message));
	const adjacent = end < 0 ? tail : tail.slice(0, end);
	const calls: PluginQuestionOccurrence[] = [];
	const resultMessageIds: string[] = [];
	for (const [contentIndex, call] of owner.content.entries()) {
		if (call.type !== "toolCall") continue;
		const occurrence = occurrenceOf(owner, contentIndex, call);
		if (samePluginQuestionOccurrence(occurrence, target)) {
			calls.push(occurrence);
			continue;
		}
		const result = siblingResult(owner, { tail, adjacent }, contentIndex, call);
		if (!result) continue;
		calls.push(occurrence);
		resultMessageIds.push(result.id);
	}
	return { calls, resultMessageIds };
}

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
	return messages.filter((message) => {
		const placeholder = message.role === "toolResult" && !message.isError && message.details === null
			&& !saved.has((message as LhMessage).id) && (QUESTION_TOOLS as readonly string[]).includes(message.toolName);
		return !placeholder;
	}) as LhMessage[];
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
