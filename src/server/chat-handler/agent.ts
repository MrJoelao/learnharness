import fs from "node:fs";
import type { Usage } from "@earendil-works/pi-ai";
import {
	createPracticeAgent,
	createProberAgent,
	createTeacherAgent,
	type AgentBuildOptions,
	type TeachingAgent,
} from "../../agent/teacher-agent.ts";
import { connectionScopeCurrent, isSubscriptionProvider } from "../../agent/subscription-connections.ts";
import { SubscriptionRequestCycle } from "../../agent/subscription-request-cycle.ts";
import { checkOwed } from "../../agent/teaching-check.ts";
import { graphToolsEnabled } from "../../core/settings-resolution.ts";
import { asAgentMessages, hasProbeDone, type LhMessage } from "../../core/native-messages.ts";
import { deliverJobResult, noteSteersDurable, restoreUncommittedAutomatic } from "../jobs.ts";
import { NativeConfirmedInputs } from "../pi/native-confirmed-inputs.ts";
import { searchAvailable } from "../search.ts";
import { materialPathFor } from "../session-documents.ts";
import { stores } from "../stores.ts";
import { teachingStyleBodyForRecord, teachingStyleRequiresQuestion } from "../teaching-styles.ts";
import { liveAgent, type TurnCtx, type TurnRun } from "./context.ts";
import { nativeAnswerBatch } from "./answer-batch.ts";
import { contextUpdates, validateContext } from "./side-context.ts";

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
			stores.chatStore.saveMessages(chatId, run.merged);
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
			historyHandoff: { inputStart: nativeInputStart(ctx, run), requiredBatch },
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

function sourceDocuments(ctx: TurnCtx) {
	return (ctx.record.sourceDocuments ?? []).map((doc) => {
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
 * user: quiz/ask/fs/plan/probe_done are always-on). */
function agentOptions(ctx: TurnCtx, run: TurnRun, teaching: boolean): AgentBuildOptions {
	const { record, effective } = ctx;
	return {
		pluginContributions: ctx.pluginContributions,
		engine: ctx.conversationEngine,
		callPurpose: ctx.callPurpose,
		requestCycle: ctx.dispatch.requestCycle,
		...nativeOptions(ctx, run),
		messages: asAgentMessages(run.agentMessages),
		references: record.references ?? [],
		sourceDocuments: sourceDocuments(ctx),
		validateContext: (messages) => validateContext(ctx, run, messages),
		contextUpdates: (messages) => contextUpdates(ctx, run, messages),
		onUsage: (usage) => collectUsage(run, usage),
		toolToggles: effective.agent.tools,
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
