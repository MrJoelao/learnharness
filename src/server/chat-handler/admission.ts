import { piEngineForSpec } from "../../agent/models.ts";
import { isSubscriptionProvider } from "../../agent/subscription-connections.ts";
import { closeLiveAcpSession } from "../../agent/antigravity/acp-agent.ts";
import { ANTIGRAVITY_PROVIDER } from "../../core/contracts/antigravity.ts";
import { emit } from "../../core/events.ts";
import { assertPluginQuestionInputAllowed, failedResponseAtEnd, inputAppends, retryDrops } from "../../core/input-events.ts";
import { buildProbeHandoffSteer, steerDelivered } from "../../core/contracts.ts";
import { hasUnresolvedQuestion, topicSeedMarker, type LhMessage } from "../../core/native-messages.ts";
import { resolveConversationSpec } from "../../core/settings-resolution.ts";
import { sideConversationEntries } from "../../core/side-chat.ts";
import { FROM_ZERO_ASSESSMENT, pendingSeedTurn } from "../../core/topic-split.ts";
import { courseLessonsByChat } from "../courses.ts";
import { compactionInFlight } from "../compaction.ts";
import { noteSteersDurable } from "../jobs.ts";
import { preparePluginProblemSubmission, type PreparedPluginProblemSubmission } from "../plugin-problems.ts";
import { preparePluginQuestionSubmission, type PreparedPluginQuestionSubmission } from "../plugin-questions.ts";
import { rememberLastTeachingStyle, teachingStyleRefFor } from "../teaching-styles.ts";
import { topicSeedMessages } from "../topic-split.ts";
import { sideBudgetRetryDrops } from "../side-context-budget.ts";
import { effectiveSettings, stores } from "../stores.ts";
import { recordChatMemory } from "../memory.ts";
import { submissionImagePolicyKey } from "../submission-images.ts";
import { beginTurn, endTurn, isTurnRunning } from "../turn-liveness.ts";
import { claimPreparingTurn, type TurnPreparation } from "../turn-preparation.ts";
import { settledTurnResponse, turnFailure, turnRequiresForeground } from "../turn-runs.ts";
import {
	alreadyRunning,
	assertInputTarget,
	unknownChat,
	inputErrorResponse,
	isAutomaticTurn,
	isPluginSubmission,
	poseAdmission,
	retentionForSlot,
	type PluginSubmissionInput,
	type TurnCtx,
	type TurnRun,
} from "./context.ts";
import { fitsSideContext, sideBudgetError } from "./agent.ts";

// FINAL ADMISSION: every function here is synchronous on purpose. Once the
// image/preflight/compaction awaits are over, no await may intervene between
// the seam below and the save-only write or beginTurn/write-ahead.

export function staleSubmission(): Response {
	return Response.json({ code: "submission-stale", error: "The submission target or selected model changed. Your input has been kept." }, { status: 412 });
}

function modelStillCurrent(ctx: TurnCtx): boolean {
	const spec = resolveConversationSpec(ctx.record.settings, effectiveSettings().models.strong);
	if (!spec || JSON.stringify(spec) !== ctx.capturedConversation) return false;
	const checked = piEngineForSpec(spec, () => ctx.callPurpose.background, ctx.dispatch.lifecycle, retentionForSlot("strong"));
	return submissionImagePolicyKey(checked) === ctx.capturedPolicy && checked.level === ctx.conversationEngine.level;
}

/** Final admission seam: every image/preflight await is over. Resolve via
 * the SAME conversation chain, never a parallel role catalog. No await
 * may intervene before the save-only write or beginTurn/write below. */
export function submissionIsCurrent(ctx: TurnCtx, checkModel = true): boolean {
	if (!ctx.freshSubmission) return true;
	const { record } = ctx;
	if (record.createdAt !== ctx.capturedSession.createdAt || record.kind !== ctx.capturedSession.kind || poseAdmission(ctx.freshSubmission, record)) return false;
	try {
		if (checkModel && !modelStillCurrent(ctx)) return false;
		assertInputTarget(record, ctx.input);
	} catch { return false; }
	return true;
}

/** Recompute Retry eligibility on current truth, still before beginTurn.
 * A compaction marker or another writer may have landed during awaits.
 * These omissions affect ONLY the agent context, never the saved record. */
export function recheckRetry(ctx: TurnCtx): Response | undefined {
	if (ctx.input.type !== "retry") return;
	try {
		ctx.retryOmissions = sideBudgetRetryDrops(ctx.beforeCompaction, ctx.record.messages) ?? retryDrops(ctx.record.messages);
	} catch (err) { return inputErrorResponse(err); }
}

type GradeWork = NonNullable<PreparedPluginQuestionSubmission["grade"] | PreparedPluginProblemSubmission["process"]>;

/** A plugin submission whose grading/processing must be awaited by the
 * caller (the await stays in the turn body, right where it always was). */
export interface GradePlan {
	readonly submission: PreparedPluginQuestionSubmission | PreparedPluginProblemSubmission;
	readonly work: GradeWork;
	readonly preparation: TurnPreparation;
}

export type InputPlan = Response | { readonly appends: LhMessage[] } | GradePlan;

function planPluginSubmission(ctx: TurnCtx, input: PluginSubmissionInput): InputPlan {
	const { chatId, record } = ctx;
	const questionSubmission = input.type === "plugin-question-answer" ? preparePluginQuestionSubmission({ id: chatId, messages: record.messages }, input, ctx.questionResolver!) : undefined;
	const problemSubmission = input.type === "plugin-problem-submission" ? preparePluginProblemSubmission(record, input, ctx.problemResolver!) : undefined;
	const submission = questionSubmission ?? problemSubmission!;
	const work = questionSubmission?.grade ?? problemSubmission?.process;
	if (!work) return { appends: submission.finish({ id: chatId, kind: record.kind, messages: record.messages }) };
	const preparation = claimPreparingTurn(chatId);
	if (!preparation) return alreadyRunning();
	ctx.preparation = preparation;
	ctx.turnClaimed = true;
	return { submission, work, preparation };
}

function alreadyStarted(error = "The lesson has already been started."): Response {
	return Response.json({ code: "already-started", error }, { status: 409 });
}

/** THE START OF A TOPIC CHAT: validate mode/styleId before modifying the record,
 *  atomically seed the dormant transcript together with teachingStyle and pendingStart
 *  removal, then launch either the Prober (1-message topic-seed) or the Teacher
 *  (3-message synthetic probe_done + handoff steer). If the process was interrupted
 *  after seeding and before the first turn completed, a subsequent start-lesson
 *  resumes the exact accepted mode without duplicating the seed or overwriting style. */
function planStartLesson(ctx: TurnCtx): InputPlan {
	const { chatId, record, input } = ctx;
	if (input.type !== "start-lesson") return alreadyStarted();
	if (isTurnRunning(chatId)) return alreadyStarted();
	const selectedStyle = input.styleId !== undefined ? teachingStyleRefFor(input.styleId) : undefined;
	if (input.styleId !== undefined && !selectedStyle) {
		return Response.json({ error: "Unknown teaching style." }, { status: 400 });
	}
	if (!record.pendingStart) {
		const seededMode = pendingSeedTurn(chatId, record.messages);
		if (seededMode === null) return alreadyStarted();
		if ((input.mode === "probe" && seededMode !== "probe") || (input.mode === "from-zero" && seededMode !== "teacher")) {
			return alreadyStarted("The lesson has already been started in a different mode.");
		}
		if (seededMode === "teacher") {
			const steer = buildProbeHandoffSteer(chatId);
			return { appends: steerDelivered(record.messages, steer.id) ? [] : [steer] };
		}
		return { appends: [] };
	}
	const assessment = input.mode === "from-zero"
		? FROM_ZERO_ASSESSMENT
		: input.mode === "probe"
			? undefined
			: record.pendingStart.assessment;
	const useTeacher = assessment !== undefined;
	const lesson = courseLessonsByChat(stores.organizationV2Store.readSnapshot()).get(chatId)?.lesson;
	const pending = lesson ? {
		...record.pendingStart, topicTitle: lesson.title, goal: lesson.goal || lesson.title,
	} : record.pendingStart;
	const seed = useTeacher
		? topicSeedMessages(chatId, { ...pending, assessment })
		: [topicSeedMarker(chatId, pending)];
	const seedStatus = stores.chatStore.seedPendingChat(chatId, seed, selectedStyle ? { teachingStyle: selectedStyle } : undefined);
	if (seedStatus === "missing") return unknownChat();
	if (seedStatus !== "seeded") return alreadyStarted();
	if (selectedStyle) {
		try { rememberLastTeachingStyle(selectedStyle.id); }
		catch (error) { console.error(`[chat ${chatId}] remembering the last teaching style failed:`, error); }
	}
	const seeded = stores.chatStore.getChat(chatId);
	if (!seeded) return unknownChat();
	ctx.record = seeded;
	return { appends: useTeacher ? [buildProbeHandoffSteer(chatId)] : [] };
}

/** The input's native appends (pure; the honest 400 for an answer with no
 * pending question call). Computed BEFORE beginTurn so a refused input
 * leaves no liveness effects; read against the CURRENT record. Wave C:
 * the idle wake carries EVERY queued marker (steerDelivered filters a
 * re-fire of an already-landed one) - with claimSteers gone, this wake
 * input is the only steer appender; in-run delivery rides pi's own
 * follow-up queue and never builds an input event at all. */
export function planInput(ctx: TurnCtx): InputPlan {
	const { input, chatId, record } = ctx;
	assertPluginQuestionInputAllowed(record.messages, input);
	// A competing preflight can start compaction during the contribution
	// await above. No await separates this structural check from ownership
	// or the save-only sibling branch below.
	if (compactionInFlight(chatId)) return alreadyRunning();
	if (isPluginSubmission(input)) {
		if (isTurnRunning(chatId)) return alreadyRunning();
		return planPluginSubmission(ctx, input);
	}
	if (input.type === "start-lesson") return planStartLesson(ctx);
	return { appends: input.type === "steers" ? input.steers.filter((s) => !steerDelivered(record.messages, s.id)) : inputAppends(record, input) };
}

/** After asynchronous grading: no captured history may be written. */
export function finishGraded(ctx: TurnCtx, plan: GradePlan, outcome: Awaited<ReturnType<GradeWork>>): Response | LhMessage[] {
	// No captured history may be written after asynchronous plugin processing.
	const current = stores.chatStore.getChat(ctx.chatId);
	if (!current || !plan.preparation.isCurrent()) return staleSubmission();
	ctx.record = current;
	// Admission pins this submission's model/provider. Later picker
	// changes apply to the next request, not to this accepted work.
	if (!submissionIsCurrent(ctx, false)) return staleSubmission();
	plan.preparation.signal.throwIfAborted();
	return plan.submission.finish({ id: ctx.chatId, kind: ctx.record.kind, messages: ctx.record.messages }, outcome);
}

/** THE PARALLEL-QUESTION GATE (owner, 2026-10-03 — the deepseek parallel
 * batch incident): an answer that leaves a SIBLING question dangling
 * defers its wake. The dock advances to the next question (the client's
 * optimistic result + record-changed carry the view); the LAST answer
 * fires the one reaction turn with every result ADJACENT to its calling
 * assistant message — the provider shape law (a tool result appended
 * after an intervening assistant message is rejected, which stranded
 * the sibling question permanently pre-fix). Nothing else can generate
 * while a question dangles (job wakes wait, continuation folds refuse,
 * the composer gates), so adjacency holds by construction. */
export function deferParallelAnswer(ctx: TurnCtx, appends: readonly LhMessage[]): Response | undefined {
	const { chatId } = ctx;
	if (ctx.input.type !== "answer" && ctx.input.type !== "plugin-question-answer") return;
	if (!hasUnresolvedQuestion([...ctx.record.messages, ...appends])) return;
	const merged = [...ctx.record.messages, ...appends];
	try { stores.chatStore.saveMessages(chatId, merged, ctx.writeOptions); ctx.inputSaved = true; }
	catch (err) {
		console.error(`[chat ${chatId}] write-ahead persist failed:`, err);
		return new Response("Your input could not be saved. Please try again.", { status: 500 });
	}
	emit("record-changed", { chatId });
	try { recordChatMemory(chatId); } catch (err) { console.error(`[chat ${chatId}] memory update failed:`, err); }
	return settledTurnResponse(); // the cheap terminal — no beginTurn, no turn
}

/** A job wake or browser continuation may have entered preflight before an
 * overlapping lesson refused replay. Gate both at actual turn entry. */
export function foregroundGate(ctx: TurnCtx): Response | undefined {
	const { chatId, input } = ctx;
	if (!isAutomaticTurn(input) || !turnRequiresForeground(chatId)) return;
	if (input.type === "steers") return Response.json({ error: "Automatic follow-up remains deferred in its queue." }, { status: 403 });
	const saved = stores.chatStore.getChat(chatId);
	const refusal = saved && failedResponseAtEnd(saved.messages)?.errorMessage;
	return new Response(refusal ?? turnFailure(chatId) ?? "Switch this lesson to another provider to continue.", { status: 403 });
}

/** One turn per chat, ever. A second request while a turn runs means a
 * stale/remounted client raced a live one — letting it through would
 * double-run the teacher and clobber the first turn's persist. */
export function beginTurnGate(ctx: TurnCtx): Response | undefined {
	if (!ctx.preparation && !beginTurn(ctx.chatId)) {
		console.info(`[chat ${ctx.chatId}] turn already in flight — request rejected`);
		return alreadyRunning();
	}
}

/** Prospectively check new exchanges from ALL threads for early automatic
 * refusal. This snapshot does not authorize the final assembled request;
 * SDK preparation re-collects live text and validates queued steering too. */
function automaticSideContextRefusal(ctx: TurnCtx, appends: readonly LhMessage[]): Response | undefined {
	const { chatId, record, input } = ctx;
	const sideContextSnapshots = ctx.sideContext.snapshot(chatId);
	const afterInput = [...record.messages, ...appends];
	const sideQuestions = hasUnresolvedQuestion(afterInput) ? [] : sideConversationEntries({
		messages: record.messages, sideChats: sideContextSnapshots,
	}, afterInput);
	const withSideQuestions = input.type === "answer" || input.type === "retry-question" || input.type === "plugin-question-answer" ? [...appends, ...sideQuestions] : [...sideQuestions, ...appends];
	const prospective = [...record.messages, ...withSideQuestions].filter((message) => !ctx.retryOmissions.has(message.id));
	const sideContextBlocked = sideQuestions.length > 0 && !fitsSideContext(ctx, prospective);
	// An automatic batch has not been admitted; refuse it without persisting
	// its markers. Its existing caller retains/restores the queued work.
	if (sideContextBlocked && isSubscriptionProvider(ctx.conversation.provider) && input.type === "steers") {
		endTurn(chatId);
		return new Response(sideBudgetError(ctx).message, { status: 400 });
	}
}

/** Only the learner/automatic input is write-ahead. Raw exchanges are
 * already durable in sideChats; their delivery entries join the SDK
 * request at its preparation boundary, and publish only if admitted. */
function persistInput(ctx: TurnCtx, merged: TurnRun["merged"], stagedAutomatic: boolean): Response | undefined {
	const { chatId } = ctx;
	try {
		// Other providers append to the canonical record without mutating its
		// native session. Keep the saved hint; AGY re-proves it before reuse.
		if (!ctx.buildAgent && ctx.conversation.provider !== ANTIGRAVITY_PROVIDER) void closeLiveAcpSession(chatId);
		if (!stagedAutomatic) {
			stores.chatStore.saveMessages(chatId, merged, ctx.writeOptions);
			ctx.inputSaved = true;
		}
	} catch (err) {
		console.error(`[chat ${chatId}] write-ahead persist failed:`, err);
		return new Response("Your input could not be saved. Please try again.", { status: 500 });
	}
	// Visibility bookkeeping is not the canonical save. Its failure must
	// neither misreport a saved input as lost nor prevent the turn running.
	try {
		if (!stagedAutomatic) noteSteersDurable(chatId, merged);
		if (!stagedAutomatic && ctx.input.type === "answer") recordChatMemory(chatId);
	} catch (err) {
		console.error(`[chat ${chatId}] input visibility bookkeeping failed:`, err);
	}
}

/** Write-ahead persistence: the input's native appends go on disk BEFORE
 * the turn starts - the learner's answer is durable the instant the
 * request arrives, and any remount, second tab, or server crash reads
 * truth instead of the pre-answer record. (Wave C: the wake's markers
 * ride this same write-ahead - the pump de-queued them at fire, so this
 * is the ONLY copy ever appended.) */
export function writeAhead(ctx: TurnCtx, appends: LhMessage[]): Response | TurnRun {
	const refused = automaticSideContextRefusal(ctx, appends);
	if (refused) return refused;
	const merged = [...ctx.record.messages, ...appends];
	// Retry preserves every persisted attempt. Pi needs a non-assistant
	// tail to start continue(), so its temporary history omits the trailing
	// failures only. Count that SAME temporary prefix at settlement, or the
	// retained failures would make persistTurn skip genuinely new output.
	const agentMessages = ctx.input.type === "retry" ? merged.filter((m) => !ctx.retryOmissions.has(m.id)) : merged;
	const stagedAutomatic = isSubscriptionProvider(ctx.conversation.provider) && ctx.input.type === "steers";
	const persistBaseCount = stagedAutomatic ? ctx.record.messages.length : agentMessages.length;
	const failed = persistInput(ctx, merged, stagedAutomatic);
	if (failed) return failed;
	// MONEY CHANNEL (wave 4): one collector per request, fed by the agent's
	// message_end events. Every model call's usage lands in the chat record's
	// append-only turns log at onFinish — idempotent per turn id.
	return {
		appends, merged, agentMessages, stagedAutomatic, persistBaseCount,
		steps: [], turnUsageId: crypto.randomUUID(),
		usageModel: `${ctx.conversationEngine.model.provider}:${ctx.conversationEngine.model.id}`,
		pendingSideBudgetError: undefined, nativeInputs: undefined, stamped: [], agent: undefined,
	};
}
