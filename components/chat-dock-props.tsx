import { activeProblemOccurrenceOf, activeProblemOf, cliContextWindowOf, lastWidgetAnswerOf, nativeSubmissionDraftKey, type Phase3 } from "@/src/core";
import { visibleQueuedSteers } from "@/components/session-core";
import type { useChatSession } from "@/components/session";
import type { DockOverlayProps as Dock } from "./dock-overlay-props";
import type { useSubmissionPreparers, useSubmissionRuntime } from "./use-chat-submissions";
import type { usePlugins } from "./plugins";
import type { usePageSurfaceBoundary } from "./plugin-surfaces";
import type { useReadingThinking } from "./use-reading-thinking";
import type { usePluginDockState } from "./use-chat-turn-state";

type Session = ReturnType<typeof useChatSession>;
type PluginDock = ReturnType<typeof usePluginDockState>;

/** Everything the dock's props are derived from, as the Chat component owns it. */
export interface DockInputs {
	chatId: string;
	session: Session;
	phases: Phase3[];
	preparers: ReturnType<typeof useSubmissionPreparers>;
	runtime: ReturnType<typeof useSubmissionRuntime>;
	surfaceTarget: ReturnType<typeof usePageSurfaceBoundary>;
	reading: ReturnType<typeof useReadingThinking>;
	pluginManager: ReturnType<typeof usePlugins>["manager"];
	pending: Dock["pending"];
	pendingPlugin: PluginDock["pendingPlugin"];
	unreadablePlugin: PluginDock["unreadablePlugin"];
	activeProblem: ReturnType<typeof activeProblemOf>;
	activeProblemOccurrence: ReturnType<typeof activeProblemOccurrenceOf>;
	requiresReveal: boolean;
	busy: boolean;
	compacting: boolean;
	replyRunning: boolean;
	pendingThinkingInput: boolean;
	practiceSubmissions: number;
	hasPlan: boolean;
	workingRef: Dock["workingRef"];
	turns: Dock["turns"];
	pricing: Dock["pricing"];
	plan: Dock["plan"];
	statsPortalHostRef: Dock["statsPortalHostRef"];
	dismissPending: () => void;
	onReserve: Dock["onReserve"];
	onModelChange: Dock["onModelChange"];
	onPluginMicAvailable: Dock["onPluginMicAvailable"];
	onOpenPlan: () => void;
	dictationCancel: Dock["dictationCancel"];
	dictationSlot: Dock["dictationSlot"];
	setupCta: Dock["setupCta"];
	composer: Dock["composer"];
}

const isReady = (i: DockInputs) => !i.busy && !i.compacting && i.session.reconciliation === "ready";

/** The pending native question: its dock, the answer lane (the answer IS the question call's
 *  tool result — one input event, one turn, the optimistic graded result shows at once), the
 *  reading-thinking draft that rides along, and the image/form drafts. */
function answerProps(i: DockInputs): Pick<Dock, "pending" | "requiresReveal" | "onPrepareBuiltin" | "onBuiltinPendingInput" | "answerImageDraft" | "initialQuestionDraft" | "onSaveQuestionDraft" | "readingThinking" | "readingThinkingRevision" | "onReadingThinking" | "onSkipQuestion" | "onSubmitAnswer"> {
	const { pending, session, reading, preparers } = i;
	const onSubmitAnswer: Dock["onSubmitAnswer"] = (output) => {
		if (!pending) return;
		session.saveQuestionDraft(pending.key, { readingThinking: reading.readingThinkingRef.current });
		const text = reading.readingThinkingRef.current.trim() || undefined;
		// Never wait for the helper: the server atomically appends new raw side updates with this answer.
		void session.submitAnswer(pending.tool, pending.toolCallId, text ? { ...output, readingThinking: text } : output, pending.key);
	};
	const hasPendingInput = (question: Parameters<Dock["onBuiltinPendingInput"]>[0]) => {
		const target = preparers.builtinTarget(question);
		return !!target && !!i.pluginManager?.hasPendingSubmissionInput(target);
	};
	return {
		pending, requiresReveal: i.requiresReveal, onPrepareBuiltin: preparers.prepareBuiltin, onBuiltinPendingInput: hasPendingInput,
		answerImageDraft: pending ? session.questionImageDraft(pending.key) : undefined,
		initialQuestionDraft: pending ? session.questionDraft(pending.key)?.form : undefined,
		onSaveQuestionDraft: (form) => { if (pending) session.saveQuestionDraft(pending.key, { form }); },
		readingThinking: reading.readingThinkingSeed.value, readingThinkingRevision: reading.readingThinkingSeed.revision,
		onReadingThinking: reading.onReadingThinking, onSkipQuestion: i.dismissPending, onSubmitAnswer,
	};
}

function dismissPluginQuestionOf(i: DockInputs): Dock["onPluginDismiss"] {
	const { pendingPlugin, unreadablePlugin, session } = i;
	return async () => {
		if (pendingPlugin) return session.dismissPluginQuestion(pendingPlugin.occurrence, pendingPlugin.questionId);
		const annotation = unreadablePlugin?.annotation;
		if (unreadablePlugin) return session.dismissPluginQuestion(unreadablePlugin.occurrence, annotation?.status === "unreadable" ? annotation.identity?.questionId : undefined);
	};
}

function pluginQuestionProps(i: DockInputs): Pick<Dock, "onPreparePluginQuestion" | "pluginQuestion" | "pluginDraft" | "pluginAvailable" | "pluginReady" | "onPluginMicAvailable" | "onPluginSend" | "onPluginDismiss" | "unreadablePlugin" | "unavailableOccurrence" | "reconciliation" | "onRetrySync"> {
	const { pendingPlugin, session } = i;
	const availability = session.pluginQuestionAvailability;
	return {
		onPreparePluginQuestion: i.preparers.preparePluginQuestion,
		pluginQuestion: pendingPlugin ?? undefined,
		pluginDraft: pendingPlugin ? session.pluginQuestionDraft(pendingPlugin) : undefined,
		pluginAvailable: !!pendingPlugin && availability?.questionId === pendingPlugin.questionId && availability.status === "available",
		pluginReady: isReady(i), onPluginMicAvailable: i.onPluginMicAvailable, onPluginSend: session.send, onPluginDismiss: dismissPluginQuestionOf(i),
		unreadablePlugin: !!i.unreadablePlugin, unavailableOccurrence: i.unreadablePlugin?.occurrence,
		reconciliation: session.reconciliation, onRetrySync: () => { void session.reconcile(); },
	};
}

function pluginPracticeOf(i: DockInputs): Dock["pluginPractice"] {
	const { activeProblem, activeProblemOccurrence, session } = i;
	const snapshot = activeProblem?.pluginProblem;
	if (!snapshot || !activeProblemOccurrence) return undefined;
	const availability = session.pluginProblemAvailability;
	const canonicalProblem = activeProblemOf(session.canonicalMessages)?.pluginProblem;
	return {
		snapshot, occurrence: activeProblemOccurrence, chatId: i.chatId, draft: session.pluginProblemDraft(snapshot),
		available: availability?.problemId === snapshot.problemId && availability.status === "available",
		ready: isReady(i), reconciliation: canonicalProblem?.problemId === snapshot.problemId ? session.reconciliation : "syncing",
		prepareSubmission: i.preparers.preparePluginProblem, send: session.send, preparing: i.runtime.submissionRunner.occupied,
		compactionRunning: i.compacting, onEscape: i.dictationCancel,
	};
}

/** The practice dock's send (ONE lane): POSTs the thinking against the ACTIVE problem — whether
 *  it claims an answer is read from the text by the agent, not declared here. */
function submitThinkingOf(i: DockInputs): Dock["onSubmitThinking"] {
	const problem = i.activeProblem;
	return (text, widgetAnswer) => {
		if (problem) void i.session.send({ type: "thinking", problemCallId: problem.toolCallId, text, ...(widgetAnswer ? { widgetAnswer } : {}) });
	};
}

/** The active practice problem: the same dock-ownership rule as a pending question. */
function practiceProps(i: DockInputs): Pick<Dock, "practice" | "pluginPractice" | "practiceDraftKey" | "practiceWidgetAnswer" | "practiceSubmissions" | "replyRunning" | "onSubmitThinking" | "onPrepareThinking" | "pendingThinkingInput" | "workingRef"> {
	const { activeProblem, activeProblemOccurrence, session } = i;
	const nativeMessages = session.nativeMessages;
	return {
		practice: activeProblem, pluginPractice: pluginPracticeOf(i),
		practiceDraftKey: activeProblemOccurrence ? nativeSubmissionDraftKey(nativeMessages, activeProblemOccurrence) : undefined,
		practiceWidgetAnswer: activeProblem ? lastWidgetAnswerOf(nativeMessages, activeProblem.toolCallId) : undefined,
		practiceSubmissions: i.practiceSubmissions, replyRunning: i.replyRunning, onSubmitThinking: submitThinkingOf(i),
		onPrepareThinking: i.preparers.prepareThinking, pendingThinkingInput: i.pendingThinkingInput, workingRef: i.workingRef,
	};
}

/** The plugin surface's view of the dock: one target per input variant. */
function viewProps(i: DockInputs): Pick<Dock, "viewReader" | "viewTargets"> {
	const { preparers, runtime } = i;
	return {
		viewReader: runtime.inputViewReader,
		viewTargets: i.surfaceTarget ? { text: runtime.textTarget()!, answer: preparers.builtinTarget, thinking: preparers.thinkingTarget(), pluginQuestion: preparers.pluginQuestionTarget(), pluginProblem: preparers.pluginProblemTarget() } : undefined,
	};
}

export function dockPropsOf(i: DockInputs): Dock {
	const { session } = i;
	return {
		...viewProps(i), ...answerProps(i), ...pluginQuestionProps(i), ...practiceProps(i),
		statsPortalHostRef: i.statsPortalHostRef, preparing: i.runtime.submissionRunner.occupied,
		preparationStatus: i.runtime.preparationError && <p role="alert" className="px-4 py-2 text-sm text-destructive">{i.runtime.preparationError}</p>,
		compactionRunning: i.compacting, chatId: i.chatId, onModelChange: i.onModelChange,
		plan: i.plan, onOpenPlan: i.onOpenPlan, phase: i.phases.at(-1) ?? "probe", turns: i.turns, contextTokens: session.contextTokens,
		cliContextWindow: cliContextWindowOf(session.nativeMessages), pricing: i.pricing, onReserve: i.onReserve,
		dictationSlot: i.dictationSlot, dictationCancel: i.dictationCancel, queuedSteers: visibleQueuedSteers(session.steerQueue, session.nativeMessages),
		setupCta: i.setupCta, composer: i.composer,
	};
}
