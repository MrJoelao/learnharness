"use client";

import { createContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { useChatSession } from "@/components/session";
import { usePlugins } from "./plugins";
import { restoreSubmittedText, type CaptureClipboardSubmission, type PrepareBuiltinSubmission, type PrepareThinkingSubmission, type PreparePluginQuestionSubmission } from "./plugin-submission-adapters";
import { ClipboardImageDraft } from "./clipboard-images";
import { afterPathInputComposition } from "./path-input";
import { ComposerModelDisplay } from "./model-picker";
import { parseSessionSeed } from "./session-seed";
import { useLearnerImageClipboard } from "./learner-image-clipboard";
import { usePageSurfaceBoundary, useSurfaceChromeStyle } from "./plugin-surfaces";
import { findSurfaceBoundary } from "./plugin-surface-targets";
import { RightPanelRegion, RightPanelRevealButton } from "./right-panel";
import { rightPanelOrigin } from "./right-panel-state";
import { scheduleOpeningSubmission } from "./plugin-submission-opening";
import { activeProblemOccurrenceOf, nativeSubmissionDraftKey, type QuestionData } from "@/src/core";
import { visibleQueuedSteers } from "@/components/session-core";
import { SetupDialog } from "@/components/setup-dialog";
import { Hint } from "@/components/ui/hint";
import { useModelSetup, openModelPicker } from "@/components/setup-cta";
import { useStickToBottomContext, type StickToBottomContext } from "use-stick-to-bottom";
import { Conversation, ConversationContent, ConversationEmptyState, ConversationScrollButton } from "@/components/ai-elements/conversation";
import { ChatSessionComposer } from "@/components/composer";
import { toolPayloadOwnsEnter, transcriptSummaryKeepsNativeEnter, useEnterSubmits } from "@/components/enter-submits";
import { dockStateKey } from "@/components/dock-state-key";
import { clearOpeningPrompt, readOpeningPromptEntry, stashOpeningPrompt, updateOpeningPromptAfterImageRemoval, OPENING_IMAGES_LOST, OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { forwardDockWheel, useDockHeight } from "@/components/dock-height";
import { createDockMorph, createDockWidthMorph } from "@/components/dock-morph";
import { dockContainerMax, layoutFontKey, questionCardGeometry, rootRem, type QuestionLayout } from "@/components/question-layout";
import { QueuedSteersBody, type QueuedSteerLine } from "@/components/queued-steers";
import { DictationBar, finishDictation } from "@/components/dictation";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { JobsContext, SavedDispatchReturnsContext, savedDispatchReturns } from "@/components/jobs-context";
import { StatsBar } from "@/components/stats-bar";
import { useServerEvent } from "@/components/server-events";
import { isProviderKeyRefusal, firstSourceTextParts, firstTeachingStepByNode, messageAnchorId, messageIdFromHash, cliContextWindowOf, sideEntryPoints, kbdEventForAction as kbdEventForChat, DISCLOSURE_KINDS, DISCLOSURES, type ChatInput, type LhMessage, type ModelSlotName, chatHasStarted, type PendingStart } from "@/src/core";
import { latestTree } from "@/components/plan-block";
import { PlanMarginalia, planExists } from "@/components/plan-window";
import { SessionMermaidContext } from "@/components/session-overlay";
import { ChatWidgetsContext } from "@/components/widgets/inline-widget";
import { AbortTurnDialog } from "@/components/abort-turn-dialog";
import type { DispatchJobStatus, SessionReference, SourceDocumentRef, WidgetRecord } from "@/src/core";
import { useAppearance } from "@/components/settings/appearance";
import { WidgetCheckDock } from "@/components/widgets/widget-check";
import { practiceFoldStep, type PracticeFoldEvent } from "@/components/practice-fold";
import { useStudyTracker } from "@/components/use-study-tracker";
import { QuestionDock } from "@/components/question-dock";
import { PluginQuestionDockContent } from "./plugin-question-dock";
import { pluginQuestionKeySuppressed, composingQuestionKey } from "./plugin-question-keys";
import { pendingPluginQuestionOf, pluginQuestionCallsOf } from "@/src/core";
import { pluginQuestionOccurrenceKey, type PluginQuestionSnapshot } from "@/src/core";
import type { PluginQuestionDraft } from "./session-core";
import { SessionFind } from "@/components/session-find";
import { SessionMessageNavigation } from "@/components/session-navigation";
import { selectionActionsFor } from "@/components/selection-action-registry";
import { CitationActionsContext } from "@/components/citation-chip";
import { useSafeRouter } from "@/components/use-safe-router";
import { BookOpenCheckIcon } from "lucide-react";
import { PracticeDock } from "@/components/practice-dock";
import { PluginProblemDockContent, type PluginProblemDockProps } from "./plugin-problem-dock";
import { practiceProblemForCall } from "@/src/core";
import { type PluginPageActionContext, type PluginSessionViewInput } from "@/src/core";
import type { SessionInputViewReader, SessionViewTargets, NativeQuestionViewState, ViewReaderRef } from "./session-view-readers";
import type { Phase3, QuestionAnswerData, QuestionFormDraft, TurnUsage, SessionPricing } from "@/src/core";
import { newestLearnerTurnFrom } from "./transcript-rows";
import { Button } from "@/components/ui/button";
import { activeProblemOf, lastWidgetAnswerOf, type WidgetAnswer, pendingQuestionOf, malformedQuestionsOf, endsInFailedTurn, failedResponseAtEnd, findPendingToolCall, phaseAt3, phaseTimeline, questionNeedsReveal } from "@/src/core";
import { ReadingThinkingField } from "@/components/reading-thinking";
import { toggleAllDisclosures } from "@/components/disclosure-store";
import { useArchivedChat } from "./use-archived-chat";
import { useChatTitle } from "./use-chat-title";
import { useChatOverlays } from "./use-chat-overlays";
import { useSubmissionRuntime, useSubmissionPreparers } from "./use-chat-submissions";
import { useMountRead, useRecordSync } from "./use-chat-record-sync";
import { useChatSideThread } from "./use-chat-side-thread";
import { useChatRewind } from "./use-chat-rewind";
import { useChatAbort } from "./use-chat-abort";
import { useChatDictation, useComposerFocusAfterDictation } from "./use-chat-dictation";
import { readChatDraft, writeChatDraft } from "./chat-draft";
import { useChatCitations } from "./use-chat-citations";
import { usePluginSessionActions } from "./use-plugin-session-actions";
import { ArchivedBanner } from "./archived-banner";
import { ChatHeading, FloatingTitleField } from "./chat-heading";
import { SessionTools } from "./session-tools";
import { SidebarToggle } from "./sidebar";
import { useChatKeepAliveActions } from "./chat-keep-alive";
import type { ReferencesSync } from "./sources-panel";
import { pendingSeedTurn } from "@/src/core";
import { useTeachingStyles, type TeachingStyleCard } from "./teaching-style-picker";
import { TopicStart, TopicStartDock, TopicStartResumeDock } from "./topic-start";
import { useStudyGroup } from "./study-group";
import { ChatMessages, StepActionButtons, imagesOfParts, useTranscriptPluginActions } from "./chat-messages";
import { chatTranscriptTail } from "./chat-transcript-tail";
import { SetupCta } from "./chat-setup-cta";
import { SideThreadPopoverView, SideThreadPanelView, ChatSurfaceOverlays } from "./chat-floating-views";
import { useSessionPlanOpening } from "./session-plan-opening";
import { useDockExitFloor } from "./use-dock-exit-floor";
import { TRANSCRIPT_QUIET_ACTION_INK, transcriptActionAnchor } from "./transcript-entry-actions";
import { MessageCircleQuestionIcon } from "lucide-react";

/**
 * Width tokens (wave-5 reskin, owner decision): the teaching PROSE spans the
 * full session width with a thin px-6 margin; the composer/question DOCK is
 * deliberately narrower (~46rem centered) per the reference. Same ELEMENT,
 * same place — width polish only.
 *
 * Transcript width (Appearance, session-appearance-layout): an optional cap
 * on the whole transcript, centered (globals.css .lh-transcript-column).
 * Full (unset) is exactly the full-bleed column above.
 */
const COLUMN = "lh-transcript-column mx-auto w-full";
const DOCK = "lh-chat-dock mx-auto w-full max-w-[46rem] px-4";
// The DOCK container's fixed width (46rem, questionCardGeometry at the
// root font size — with its horizontal chrome, px-4 + the shell's 1px
// borders: an adapted card's content width plus that chrome is the
// container's max width) and the plan marginalia's
// geometry (owner, plan-placement round): the bare diagram sits in the
// dock band's RIGHT flank — MARGIN_GAP from the DOCK container's edge and
// the same from the column's right edge. The box width is pure CSS, so
// the diagram shrinks CONTINUOUSLY with the flank; MARGIN_MIN_W is only
// the fade floor (owner, resize round) — below it the marginalia fades
// out over the normal transition instead of popping away, and it stays
// mounted while the question owns the band so widening fades it back.
const MARGIN_GAP = 16;
const MARGIN_MIN_W = 220;
// The dock overlay's gradient band (h-24) — part of the reserved tail.
const GRADIENT_H = 96;
// Fold thresholds (owner, scroll round 1, tuned round 3): pixel distance
// from the bottom — position, not velocity. Leave the bottom → the box
// folds (visual only); reach it again → it re-opens. 96 (was 64, owner
// round 3) tolerates a small peek upward without folding; the dead band
// vs EXPAND_DIST absorbs trackpad drift.
const COLLAPSE_DIST = 96;
const EXPAND_DIST = 16;

/**
 * Server-sync channel for artifact renderers: the CENTRAL jobs poll in Chat
 * calls syncFromServer() when a background job settles — the wake turn's
 * steer + response are already persisted by then, so fresh messages replace
 * local state in one pull. sendText feeds the demo error-fix loop.
 * (contracts.ts "THE ASYNC PROTOCOL" §4.)
 */
export const ChatActionsContext = createContext<{
	chatId: string;
	syncFromServer: () => Promise<void>;
	/** Send a user message into the session (demo error-fix loop, W6). */
	sendText: (text: string) => void;
	/** Opens the model setup dialog (BYOK, 2026-09-22): refused job cards
	 *  deep-link into the same SetupDialog the send interception uses. */
	openSetup: () => void;
} | null>(null);

/** The BYOK refusal envelope from the transport's error text: the
 *  DefaultChatTransport throws the 503 body VERBATIM as the error message,
 *  so the machine-readable {code, missing} shape survives to here. Real
 *  errors (any other text) read as null and keep the honest banner.
 *  Exported pure for tests. */
export function parseModelsRefusal(message: string | undefined): ModelSlotName[] | null {
	if (!message) return null;
	try {
		const body = JSON.parse(message) as { code?: unknown; missing?: unknown };
		if (body.code === "models_not_configured" && Array.isArray(body.missing)
			&& body.missing.every((s) => typeof s === "string")) {
			return body.missing as ModelSlotName[];
		}
		return null;
	} catch {
		return null;
	}
}

/** The provider-key refusal's transport seam (zero-keys wave, Platform's
 *  66dbea9): same discipline as parseModelsRefusal — the 503 body rides
 *  the thrown error message verbatim, so the envelope's own matcher
 *  (core, invariant-tail) decides; the wording can never drift client-
 *  side. Exported pure for tests. */
export function parseProviderKeyRefusal(message: string | undefined): boolean {
	if (!message) return false;
	try {
		const body = JSON.parse(message) as { code?: unknown; error?: unknown };
		return body.code === "provider_key_missing" && typeof body.error === "string" && isProviderKeyRefusal(body.error);
	} catch {
		return false;
	}
}

/** Retry sends no composer text. Its refusal must not resurrect the draft
 * from an earlier, already-durable text send over today's unsent composer.
 * Retire that fallback synchronously, never when the async Retry settles:
 * a later ordinary send may own a new recovery draft by then. */
export function retryFailedResponse(
	send: (input: ChatInput) => void,
	submittedDraft: { current: string | null },
): void {
	submittedDraft.current = null;
	void send({ type: "retry" });
}

/** useLayoutEffect that is silent during SSR (client components still render on the server in Next). */
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

const transcriptScrollByChat = new Map<string, number>();

export { PendingTurnIndicator } from "./chat-transcript-tail";

/** The Server Component handoff. Decode once per seed, before mounting the session. */
export function ChatFromSeed({ seedJson, parsedSeed, ...props }: Omit<ComponentProps<typeof Chat>, "initialMessages" | "initialJobs" | "initialTurns"> & { seedJson?: string; parsedSeed?: ReturnType<typeof parseSessionSeed> }) {
	const { messages, jobs, modelDisplay, turns } = useMemo(() => parsedSeed ?? parseSessionSeed(seedJson ?? "{}"), [parsedSeed, seedJson]);
	return <ComposerModelDisplay seed={modelDisplay}>
		<Chat {...props} initialMessages={messages} initialJobs={jobs} initialTurns={turns} />
	</ComposerModelDisplay>;
}

/**
 * The teaching session. All chat state lives in useChat; the server persists
 * the canonical transcript after every turn.
 *
 * The bottom blob is ONE persistent shell whose contents swap (chat composer ↔
 * question dock ↔ collapsed bar). The shell is sticky INSIDE the scroller —
 * never overlapping the transcript at rest, never covering the scrollbar —
 * and DockOverlay animates its height on variant changes.
 */
export function Chat({
	chatId,
	title,
	initialMessages,
	initialJobs,
	initialTurns,
	initialError,
	initialPrompt,
	initiallyInFlight,
	initiallyCompacting = false,
	initialConfigured = false,
	kind = "teach",
	isArchived: initialIsArchived = false,
	courseHref,
	lesson,
	initialReferences = [],
	sourceDocuments,
	initialWidgets,
	pendingStart,
	initialTeachingStyleId,
	initialTeachingStyle,
}: {
	/** Set while a topic chat is dormant: no turn runs until the learner starts it. */
	pendingStart?: PendingStart;
	initialTeachingStyleId?: string;
	initialTeachingStyle?: { id: string; name: string; requireQuestion?: boolean };
	chatId: string;
	title: string;
	initialMessages: LhMessage[];
	/** Dispatch status from disk for the first paint, before the live feed. */
	initialJobs?: DispatchJobStatus[];
	/** Turn usage log from disk for the first paint. */
	initialTurns?: TurnUsage[];
	/** The record's inline widgets: old chats render them without a fetch. */
	initialWidgets?: Record<string, WidgetRecord>;
	/** Memory-only settlement notice supplied on reopening. */
	initialError?: string;
	/** The session kind (practice sessions, owner 2026-10-04): practice
	 *  renders no phase chip (no probe→teach arc applies) and a Practice
	 *  tag rides the header instead. */
	kind?: "teach" | "practice";
	initialPrompt?: string;
	/** A teacher turn is running server-side but attached to no client
	 * (navigated away mid-turn, returned while in flight). */
	initiallyInFlight?: boolean;
	/** A compaction holds the chat's model gate at mount (navigated away
	 * mid-compaction — the registry is live server state, the
	 * compaction-changed event already fired). The transcript spinner
	 * and send gates key on it. */
	initiallyCompacting?: boolean;
	/** slotsConfigured(server record) — the persistent setup CTA keys on
	 *  it (BYOK, owner 2026-09-22). The server gate stays the truth; this
	 *  only decides whether the pill rides the composer. */
	initialConfigured?: boolean;
	isArchived?: boolean;
	courseHref?: string;
	lesson?: { goal?: string; activities?: ReactNode };
	initialReferences?: SessionReference[];
	sourceDocuments?: readonly SourceDocumentRef[];
}) {
	const router = useSafeRouter();
	const { isArchived, restoring, restoreArchivedChat, beginArchivedRead } = useArchivedChat(chatId, initialIsArchived, router);
	// THE SESSION HOOK (Wave D, owner-approved 2026-09-26): the app-owned
	// replacement for useChat + the AI-SDK transport. The record is native
	// history; the VIEW (grouped, golden-master) is derived client-side
	// (core/view.ts projectView); sends are ONE explicit input event each
	// ({chatId, input} — the stash indirection died with the SDK), and the
	// turn stream is the VERBATIM AgentEvent passthrough the server emits.
	const keepAlive = useChatKeepAliveActions();
	const [selectedModel, setSelectedModel] = useState<string | undefined>();
	const { canonicalMessages, reconciliation, reconcile, rewind, pluginQuestionAvailability, pluginQuestionDraft, pluginProblemAvailability, pluginProblemDraft, dismissPluginQuestion, readRecord, readStats, messages, activeMarkdownPartId, nativeMessages, hasConfirmedConversation, contextTokens, send, continueIfOwed, steer, steerQueue, submitAnswer, dismissQuestion, dismissProblem, questionDraft, questionImageDraft, saveQuestionDraft, status, evaluating, error, lessonAlreadyStarted, stop, clearError, resumeStream, setReattachSettled } =
		useChatSession({ chatId, initialMessages, initialError, initiallyInFlight, onMissing: () => { keepAlive?.evictChat(chatId); router.refresh(); }, selectedModel });
	const dormant = pendingStart !== undefined && nativeMessages.length === 0;
	const pinnedStyleId = initialTeachingStyle?.id ?? initialTeachingStyleId;
	const pinnedStyleName = initialTeachingStyle?.name ?? pinnedStyleId;
	const teachingStyles = useTeachingStyles(dormant, pinnedStyleId);
	const [pickedStyleId, setPickedStyleId] = useState<string | null>(null);
	const selectDormantStyle = useCallback((id: string) => {
		setPickedStyleId(id);
		teachingStyles.select(id);
	}, [teachingStyles]);
	const livePinnedStyle = pinnedStyleId
		? teachingStyles.styles.find((s) => s.id === pinnedStyleId)
		: undefined;
	const pinnedStyleChanged = Boolean(
		livePinnedStyle && initialTeachingStyle && (
			livePinnedStyle.name !== initialTeachingStyle.name
			|| (
				initialTeachingStyle.requireQuestion !== undefined
				&& livePinnedStyle.requireQuestion !== undefined
				&& livePinnedStyle.requireQuestion !== initialTeachingStyle.requireQuestion
			)
		),
	);
	const showPinnedSnapshot = Boolean(
		dormant && teachingStyles.loaded && pinnedStyleId
		&& (!livePinnedStyle || pinnedStyleChanged),
	);
	const snapshotSelectionKey = pinnedStyleId
		? (livePinnedStyle ? `snapshot:${pinnedStyleId}` : pinnedStyleId)
		: undefined;
	const dormantPickerStyles = useMemo<TeachingStyleCard[]>(() => {
		if (!showPinnedSnapshot || !pinnedStyleId || !snapshotSelectionKey) return teachingStyles.styles;
		return [{
			id: pinnedStyleId,
			name: pinnedStyleName!,
			description: livePinnedStyle
				? "Saved with this topic (different from your current style list)."
				: "Saved with this topic (no longer in your style list).",
			icon: "BookOpen",
			builtin: false,
			snapshotOnly: true,
			...(livePinnedStyle ? { selectionKey: snapshotSelectionKey } : {}),
		}, ...teachingStyles.styles];
	}, [showPinnedSnapshot, pinnedStyleId, pinnedStyleName, snapshotSelectionKey, livePinnedStyle, teachingStyles.styles]);
	const dormantSelectedStyleId = showPinnedSnapshot && snapshotSelectionKey
		? (pickedStyleId === null || pickedStyleId === snapshotSelectionKey || !teachingStyles.styles.some((s) => s.id === pickedStyleId)
			? snapshotSelectionKey
			: pickedStyleId)
		: teachingStyles.styleId;
	const studyGroup = useStudyGroup(chatId);
	useStudyTracker(chatId, !isArchived && chatHasStarted(canonicalMessages));

	const controller = useOptionalInteractionLayers();
	const sessionFindScopeRef = useRef<HTMLDivElement | null>(null);
	const pageFrameRef = useRef<HTMLDivElement>(null);
	const rightPanelRef = useRef<HTMLElement>(null);
	const pathname = usePathname();
	const panelContextReader = useRef<(() => Extract<PluginPageActionContext, { surface: "session" }> | undefined) | undefined>(undefined);
	const surfaceTarget = usePageSurfaceBoundary({ active: Boolean(lesson) || pathname === `/chat/${encodeURIComponent(chatId)}`, viewKey: chatId, bodyRef: sessionFindScopeRef, frameRef: pageFrameRef, panelRef: rightPanelRef,
		panelView: ["session", chatId], readSessionPanel: () => panelContextReader.current?.() });
	const chromeStyle = useSurfaceChromeStyle(surfaceTarget, { allCovers: true });
	const { manager: pluginManager, snapshot: pluginSnapshot } = usePlugins();
	const { submissionRunner, submissionModel, submissionMounted, submissionLive, inputViewReader, refreshPluginActions, preparationError, setPreparationError, runSubmission, textTarget } =
		useSubmissionRuntime({ chatId, kind, surfaceTarget, pluginManager, nativeMessages });
	const scrollContextRef = useRef<StickToBottomContext | null>(null);
	useIsoLayoutEffect(() => {
		const context = scrollContextRef.current;
		const element = context?.scrollRef.current;
		if (!context || !element) return;
		const { state, stopScroll } = context;
		const savedTop = transcriptScrollByChat.get(chatId);
		const messageId = messageIdFromHash(window.location.hash);
		const target = messageId ? document.getElementById(messageAnchorId(messageId)) : null;
		const hasMessageTarget = target !== null && element.contains(target);
		if (hasMessageTarget || savedTop !== undefined) stopScroll();
		// The library's initial "instant" scroll waits for ResizeObserver and a frame.
		if (!hasMessageTarget) state.scrollTop = savedTop ?? state.calculatedTargetScrollTop;
		const save = () => {
			// Optimistic navigation can hide the inline route before it unmounts.
			if (element.clientHeight === 0) return;
			if (element.scrollHeight - element.clientHeight - element.scrollTop <= 1) {
				transcriptScrollByChat.delete(chatId);
			} else {
				transcriptScrollByChat.set(chatId, element.scrollTop);
			}
		};
		element.addEventListener("scroll", save, { passive: true });
		return () => element.removeEventListener("scroll", save);
	}, [chatId]);
	const sourceTextParts = useMemo(() => firstSourceTextParts(messages), [messages]);
	const [chatWidgets] = useState(() => ({ chatId, records: new Map(Object.entries(initialWidgets ?? {})) }));
	const newestTurnFrom = newestLearnerTurnFrom(messages);
	const sideEntries = useMemo(() => sideEntryPoints(nativeMessages, messages), [nativeMessages, messages]);

	// A turn running server-side, attached to no live view of ours (navigate
	// away mid-turn, or a wake turn discovered mid-session): the reattach
	// stream is the primary channel (resumeStream — the same rendering path
	// as a live turn); this flag is the FALLBACK liveness source — it gates
	// the composer, shows the pre-first-chunk shimmer, and drives the 1500ms
	// record poll that adopts at settle if the stream can't attach.
	const [turnInFlight, setTurnInFlight] = useState(initiallyInFlight ?? false);

	const titleState = useChatTitle({ chatId, title, controller, sessionFindScopeRef });
	const { titleText, beginTitleRead } = titleState;
	const [teachBackEligible, setTeachBackEligible] = useState(false);
	const [teachBackStarting, setTeachBackStarting] = useState(false);
	const assistantMessageCount = useMemo(() => messages.filter((m) => m.role === "assistant").length, [messages]);
	useEffect(() => {
		if (lesson || courseHref || kind === "practice" || isArchived || assistantMessageCount === 0) {
			setTeachBackEligible(false);
			return;
		}
		let cancelled = false;
		fetch(`/api/teach-back?eligibility=1&chatId=${encodeURIComponent(chatId)}`)
			.then((res) => (res.ok ? (res.json() as Promise<{ eligibility?: { eligible?: boolean } }>) : null))
			.then((data) => {
				if (!cancelled) setTeachBackEligible(Boolean(data?.eligibility?.eligible));
			})
			.catch(() => {
				if (!cancelled) setTeachBackEligible(false);
			});
		return () => {
			cancelled = true;
		};
	}, [chatId, kind, isArchived, assistantMessageCount, courseHref, lesson]);
	const startDirectTeachBack = useCallback(async () => {
		if (teachBackStarting) return;
		setTeachBackStarting(true);
		try {
			const res = await fetch("/api/teach-back", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ chatId }),
			});
			if (!res.ok) {
				setTeachBackStarting(false);
				return;
			}
			const data = (await res.json()) as { teachBack?: { id?: string } };
			if (data.teachBack?.id) {
				router.push(`/teach-back/${data.teachBack.id}`);
				return;
			}
			setTeachBackStarting(false);
		} catch {
			setTeachBackStarting(false);
		}
	}, [chatId, router, teachBackStarting]);

	/* The READING-THINKING channel (owner 2026-10-03): a draft field for
	 * thinking while reading the teaching prose, mounted while a check waits
	 * behind its reveal, riding the check answer (or its dismissal) as the
	 * separate `readingThinking` field. Reset per pending question. */
	const [readingThinkingSeed, setReadingThinkingSeed] = useState({ questionId: null as string | null, value: "", revision: 0 });
	const readingThinkingRef = useRef("");
	const clearReadingThinking = useCallback(() => {
		readingThinkingRef.current = "";
		setReadingThinkingSeed((previous) => ({ ...previous, value: "", revision: previous.revision + 1 }));
	}, []);
	const pendingPlugin = pendingPluginQuestionOf(canonicalMessages);
	const unreadablePlugin = pluginQuestionCallsOf(canonicalMessages).find(call => call.status === "unreadable");
	const pluginOwnsDock = !!pendingPlugin || !!unreadablePlugin;
	const [pluginMicAvailable, setPluginMicAvailable] = useState(false);
	const pluginProblemIdentity = activeProblemOf(canonicalMessages)?.pluginProblem?.problemId;
	const pluginCanonicalIdentity = pendingPlugin?.questionId ?? (unreadablePlugin ? pluginQuestionOccurrenceKey(unreadablePlugin.occurrence) : pluginProblemIdentity ?? null);
	useEffect(() => {
		// Effect reconnection (including StrictMode replay) must renew the
		// canonical read; a retained identity ref cannot certify a connection.
		if (pluginCanonicalIdentity) void reconcile();
	}, [pluginCanonicalIdentity, reconcile]);
	useServerEvent("plugins-changed", () => {
		if ((pluginOwnsDock || pluginProblemIdentity) && status !== "submitted" && status !== "streaming") void reconcile();
	});
	const pending = useMemo(() => findPendingToolCall(messages, pendingQuestionOf(nativeMessages)), [messages, nativeMessages]);
	const malformedQuestions = useMemo(() => malformedQuestionsOf(nativeMessages), [nativeMessages]);
	// The abort handler reads the pending question from a ref (the window
	// listener is mount-scoped; the value it needs is render-scoped).
	const pendingRef = useRef(pending);
	pendingRef.current = pending;

	// THE ACTIVE PRACTICE PROBLEM (practice sessions, 2026-10-04): the
	// same dock-ownership rule as a pending question — an active problem
	// replaces the composer. Computed from the NATIVE record (the fold is
	// the gate the tools themselves read), not the projected view.
	const activeProblem = activeProblemOf(nativeMessages);
	const activeProblemOccurrence = activeProblemOccurrenceOf(nativeMessages);
	const activeProblemRef = useRef(activeProblem);
	activeProblemRef.current = activeProblem;

	const localStream = status === "submitted" || status === "streaming";
	const interruptedSeed = pendingSeedTurn(chatId, nativeMessages);
	const practiceSubmissions = useMemo(() => nativeMessages.filter((m) => m.role === "custom" && (m.customType === "practice-thinking" || m.customType === "plugin-problem-submission")).length, [nativeMessages]);
	const busy = localStream || turnInFlight || reconciliation !== "ready";
	const busyRef = useRef(busy);
	busyRef.current = busy;
	// The attach handoff (stream-reattach wave): the moment a resumed
	// stream takes over the rendering — the SDK left "ready", so
	// submitted/streaming means chunks are flowing — localStream covers
	// busy/shimmer/gates on its own. Keeping turnInFlight set would only
	// double-render the shimmer and keep the 1500ms fallback poll fighting
	// the live stream it was a fallback FOR.
	useEffect(() => {
		if (turnInFlight && (status === "submitted" || status === "streaming")) setTurnInFlight(false);
	}, [status, turnInFlight]);

	// Mid-session discovery (jobs poll, handoff watch): a server-side turn
	// exists that none of our views holds — attach to it through the same
	// resume path as mount reattach (live rendering, instant catch-up). The
	// flag stays as the fallback until the stream attaches (watcher above);
	// concurrent resume calls are SDK-guarded (a newer one aborts the older
	// request), so discovery ticks re-firing this are harmless.
	const attachToRunningTurn = useCallback(() => {
		setTurnInFlight(true);
		void resumeStream();
	}, [resumeStream]);

	// Compaction (owner round 14): the RUNNING state — compaction-changed
	// flips it; the send paths, canSend, and the docks gate on it (the
	// server's registry mutex is the structural gate; this is the
	// affordance).
	const [compacting, setCompacting] = useState(initiallyCompacting);
	// Mount continuation: if the stored transcript ends with a fulfilled tool
	// (a job result landed while no client was open), this read resumes the
	// lesson, unless a turn already runs server-side.
	const { mountRead, retryMountRead } = useMountRead({
		chatId, setCompacting, seed: initialMessages, initiallyInFlight: initiallyInFlight ?? false, attached: localStream || turnInFlight,
		readRecord, continueIfOwed, attachToRunningTurn, beginTitleRead, beginArchivedRead,
	});
	const showInterruptedSeedResume = !dormant && interruptedSeed !== null && !localStream && !turnInFlight && !compacting && !isArchived && mountRead.status === "ready";

	// The practice dock's send (ONE lane, owner 2026-10-05): POSTs the
	// thinking against the ACTIVE problem — whether it claims an answer is
	// read from the text by the agent, not declared here. Starts a turn;
	// the dock stays mounted (the problem is still active until the agent
	// concludes).
	const submitThinking = useCallback(
		(text: string, widgetAnswer?: WidgetAnswer) => {
			const problem = activeProblemRef.current;
			if (!problem) return;
			void send({ type: "thinking", problemCallId: problem.toolCallId, text, ...(widgetAnswer ? { widgetAnswer } : {}) });
		},
		[send],
	);

	// Teach-phase check (W5, vision §2): a pending QUIZ that lands once a
	// plan node is OCCUPIED (phaseAt3 "teach") starts collapsed behind a
	// "Check your understanding" reveal button; probe- and plan-phase
	// questions auto-open as today. Both teach quizzing tools obey the
	// law (owner, 2026-10-09: explain checks join quiz checks behind the
	// reveal); predictions of either mechanic and ask always arrive open.
	// A pending question can never precede its phase's seam in the transcript (the teacher's turn
	// ends at the question call), so the session's current phase IS the
	// question's phase.
	const requiresReveal = pendingPlugin ? pendingPlugin.variant === "teach" && pendingPlugin.input.type === "check" : pending !== null && questionNeedsReveal(pending.tool, pending.input, phaseAt3(messages));

	const { expandByDefault } = useAppearance().appearance;
	useEffect(() => {
		const unsubscribes = DISCLOSURE_KINDS.map((kind) => {
			const event = kbdEventForChat(DISCLOSURES[kind].action);
			const onToggle = (request: Event) => {
				if (!isInteractionScopeEligible(sessionFindScopeRef.current, controller)) return;
				request.preventDefault();
				toggleAllDisclosures(kind, expandByDefault[kind]);
			};
			window.addEventListener(event, onToggle);
			return () => window.removeEventListener(event, onToggle);
		});
		return () => {
			for (const unsubscribe of unsubscribes) unsubscribe();
		};
	}, [controller, expandByDefault]);
	const applyReadingThinking = useCallback((v: string) => {
		readingThinkingRef.current = v;
	}, []);
	const pendingQuestionId = pendingPlugin ? pluginQuestionOccurrenceKey(pendingPlugin.occurrence) : pending?.key ?? null;
	useLayoutEffect(() => {
		// Different calls never share a draft; a failed submission of THIS
		// call restores the reading channel alongside the form's snapshot.
		const value = pendingPlugin ? pluginQuestionDraft(pendingPlugin).readingThinking : pendingQuestionId ? questionDraft(pendingQuestionId)?.readingThinking ?? "" : "";
		readingThinkingRef.current = value;
		setReadingThinkingSeed((previous) =>
			previous.questionId === pendingQuestionId && previous.value === value
				? previous
				: { questionId: pendingQuestionId, value, revision: previous.revision + 1 },
		);
	}, [pendingQuestionId, questionDraft, pluginQuestionDraft]);

	// The phase at every message (one linear fold): the transcript draws a
	// color-coded dotted divider at each boundary; the session tools read the
	// session's current phase.
	const phases = useMemo(() => phaseTimeline(messages), [messages]);

	const [composerDraftRevision, setComposerDraftRevision] = useState(0);
	/* The composer draft ref is synchronous, so sends and dictation flushes
	 * read the latest text without a parent render per input event. Explicit
	 * resets still bump a revision so the local field can sync. */
	const textRef = useRef("");
	const composerInputRef = useRef<HTMLDivElement>(null);
	const composerEditRevision = useRef(0);
	useEffect(() => {
		try {
			const saved = readChatDraft(window.localStorage, chatId);
			if (saved !== null && !textRef.current) {
				textRef.current = saved;
				setComposerDraftRevision((revision) => revision + 1);
			}
		} catch { /* Draft storage is best effort; the in-memory composer remains available. */ }
	}, [chatId]);
	const applyText = useCallback((v: string) => {
		textRef.current = v; composerEditRevision.current++;
		writeChatDraft(window.localStorage, chatId, v);
		setComposerDraftRevision((revision) => revision + 1);
	}, [chatId]);
	const recordComposerText = useCallback((v: string) => {
		textRef.current = v; composerEditRevision.current++;
		writeChatDraft(window.localStorage, chatId, v);
	}, [chatId]);
	// Saved slot completeness is live, but the session's selected route
	// comes from its own ordinary model control, never today's Strong pin.
	const { catalog, configured, zeroKeys } = useModelSetup(initialConfigured);
	const catalogRef = useRef(catalog);
	catalogRef.current = catalog;
	const recordSelectedModel = useCallback((model: string | undefined) => { submissionModel.observe(model); setSelectedModel(model); }, [submissionModel]);
	const overlays = useChatOverlays();
	const { setupOpen, setSetupOpen, setMermaidFocus, setFigureFocus } = overlays;
	/** The last explicitly-sent draft (composer send): the
	 *  refusal flow restores it into the composer, where it waits for the
	 *  learner to re-send (Save never auto-sends, owner 2026-10-09).
	 *  Auto-continuations (probe answers) never set it — their refusal
	 *  opens recovery with no replay. */
	const draftRef = useRef<string | null>(null);
	const openingDraftRef = useRef<string | null>(null);
	/** The composer got the opening text once: it is never put there again. */
	const openingPlacedRef = useRef(false);
	// Stay above the morphing dock, and adopt a handed-off draft only after
	// mounting. Neither the server render nor hydration reads browser state.
	// A dormant topic chat takes no images (D4).
	const [composerImageDraft, setComposerImageDraft] = useState(() => new ClipboardImageDraft());
	const composerClipboard = useLearnerImageClipboard(!dormant, composerImageDraft, () => {
		// Removing a newer attachment while the opening is in flight must
		// not rewrite the recoverable opening with its visually cleared text.
		const opening = submissionRunner.occupied ? openingDraftRef.current : null;
		updateOpeningPromptAfterImageRemoval(chatId, opening ?? textRef.current.trim(), composerImageDraft);
	});
	const [openingError, setOpeningError] = useState<string>();

	const { builtinTarget, prepareBuiltin, thinkingTarget, prepareThinking, pluginProblemTarget, preparePluginProblem, pluginQuestionTarget, preparePluginQuestion, prepareText, prepareTextRef } =
		useSubmissionPreparers({
			chatId, kind, surfaceTarget, nativeMessages, runtime: { runSubmission, textTarget, submissionLive, submissionMounted },
			pending, pendingPlugin, pluginOwnsDock, activeProblem, activeProblemOccurrence, requiresReveal, compacting,
			busyRef, pendingRef, activeProblemRef, readingThinkingRef, textRef, composerEditRevision, draftRef, applyText, composerInputRef,
			saveQuestionDraft, send, steer, zeroKeys, catalog, selectedModel, setSetupOpen,
		});

	const deliverOpeningPrompt = (prompt: string, options: { captureNative?: boolean; imageDraft?: ClipboardImageDraft; captureImages?: CaptureClipboardSubmission } = {}) => {
		let submitted = prompt;
		openingDraftRef.current = prompt;
		// Mark attempted BEFORE the POST: a remount restores the draft but
		// must not race or replay the still-arriving request.
		const stashAttempt = (text: string) => stashOpeningPrompt(chatId, text, true, options.imageDraft);
		if (!stashAttempt(prompt)) {
			setOpeningError(OPENING_PROMPT_FAILURE);
			return;
		}
		setOpeningError(undefined);
		draftRef.current = prompt; // The existing 503 flow must restore it too.
		const delivery = prepareText(options.captureNative ? undefined : prompt, () => {
			clearOpeningPrompt(chatId);
			openingDraftRef.current = null;
			if (draftRef.current === submitted) draftRef.current = null;
		}, captured => {
			submitted = captured; openingDraftRef.current = captured;
			const saved = stashAttempt(captured);
			if (!saved) setOpeningError(OPENING_PROMPT_FAILURE);
			return saved;
		}, options.captureImages);
		if (options.captureNative) {
			openingPlacedRef.current = true; // The composer's own text is what is sent.
			return;
		}
		// An automatic send that was not accepted must leave its text to resend,
		// also beside what the learner typed while the record was read.
		void delivery.finally(() => afterPathInputComposition(composerInputRef.current, () => {
			const opening = openingDraftRef.current;
			if (opening === null || openingPlacedRef.current || !submissionMounted.current) return;
			openingPlacedRef.current = true;
			applyText(restoreSubmittedText(opening, textRef.current));
		}));
	};

	const sentInitial = useRef(false);
	// Until the read decides the opening, another message would take its place.
	const [openingWaiting, setOpeningWaiting] = useState(false);
	useEffect(() => {
		const entry = readOpeningPromptEntry(chatId);
		if (!sentInitial.current) setOpeningWaiting(entry ? !entry.attempted : initialPromptOwed(initialMessages, initialPrompt ?? "", false));
	}, [chatId, initialMessages, initialPrompt]);
	useEffect(() => {
		if (sentInitial.current || !surfaceTarget || mountRead.status === "reading") return;
		const record = mountRead.status === "ready" ? mountRead.record : undefined;
		const savedMessages = record?.messages ?? initialMessages;
		return scheduleOpeningSubmission(
			() => !sentInitial.current && submissionMounted.current && submissionLive.current.surfaceTarget === surfaceTarget && !!findSurfaceBoundary(surfaceTarget),
			() => {
				sentInitial.current = true;
				setOpeningWaiting(false);
				const entry = readOpeningPromptEntry(chatId);
				const imageDraft = entry?.imageDraft;
				const missingImages = !imageDraft && !!entry?.imageCount;
				const prompt = entry && (imageDraft || missingImages) ? entry.text : initialPrompt || entry?.text || "";
				if (!initialPromptOwed(savedMessages, prompt, missingImages || !!imageDraft?.images.length)) {
					if (savedMessages.some(m => m.role === "user" || m.role === "assistant")) clearOpeningPrompt(chatId);
					return;
				}
				openingDraftRef.current = prompt;
				// Explicit resend only once attempted, or while a turn runs or the record is unknown.
				const sends = !!record && !missingImages && !entry?.attempted && !record.turnInFlight && !record.isArchived && !busyRef.current;
				// Keep what the learner typed while the record was being read.
				openingPlacedRef.current = composerEditRevision.current === 0 || !sends || textRef.current.trim() === prompt.trim();
				if (composerEditRevision.current === 0) applyText(prompt);
				else if (!sends && textRef.current.trim() !== prompt.trim()) applyText(restoreSubmittedText(prompt, textRef.current));
				if (imageDraft) setComposerImageDraft(imageDraft);
				if (missingImages) {
					setOpeningError(OPENING_IMAGES_LOST);
					return; // A document fallback must not send an incomplete draft.
				}
				// Without a record only the handover proves the message was never accepted.
				if (!record && entry) setOpeningError(OPENING_PROMPT_FAILURE);
				if (!sends) return;
				// Automatic opening sends only the source snapshot. It must not
				// pick up the learner's subsequent edits on the destination page.
				const openingImages = imageDraft && composerClipboard.captureFrom(imageDraft);
				deliverOpeningPrompt(prompt, { imageDraft, captureImages: openingImages ? () => openingImages : undefined });
			},
		);
	}, [chatId, initialPrompt, initialMessages, mountRead, surfaceTarget, deliverOpeningPrompt, applyText, composerClipboard, submissionLive, submissionMounted]);

	useEffect(() => {
		if (!hasConfirmedConversation) return;
		clearOpeningPrompt(chatId);
		// A later canonical read may confirm a lost acknowledgment. Clear
		// only the unchanged recovered draft, never the learner's newer work.
		const opening = openingDraftRef.current;
		const placed = openingPlacedRef.current;
		const withoutOpening = (text: string) => {
			if (text === opening) return "";
			if (placed && text.startsWith(`${opening}\n\n`)) return text.slice(`${opening}\n\n`.length);
		};
		if (opening !== null && withoutOpening(textRef.current) !== undefined) {
			afterPathInputComposition(composerInputRef.current, () => {
				const rest = withoutOpening(textRef.current);
				if (submissionMounted.current && rest !== undefined) applyText(rest);
			});
		}
		if (draftRef.current === opening) draftRef.current = null;
		openingDraftRef.current = null;
		setOpeningError(undefined);
	}, [chatId, hasConfirmedConversation, applyText, submissionMounted]);

	// Wait for the dormant model control to mount before opening its picker.
	const [dormantPickerRequests, setDormantPickerRequests] = useState(0);
	useEffect(() => { if (dormantPickerRequests) openModelPicker(); }, [dormantPickerRequests]);

	// THE BYOK REFUSAL (owner, 2026-09-22): a send that lands the server's
	// 503 models_not_configured envelope renders as the SETUP FLOW, never
	// the error banner. The gate refuses BEFORE the write-ahead persist,
	// so the server record is the truth minus the refused send — the
	// optimistic message is an orphan that goes HOME: refetch the record,
	// drop the orphan, put the draft back in the composer, open the
	// dialog (the prefilled tiers carry their picks, the unpinned ones the
	// "needed" marks). The draft stays in the composer until the learner
	// re-sends it (owner ruling 2026-10-09).
	useEffect(() => {
		if (!error) return;
		const missing = parseModelsRefusal(error.message);
		// The key-refusal twin (zero-keys wave): a pinned model whose
		// provider key is gone also restores the draft. With another provider
		// connected, repair belongs to the ordinary current-session picker;
		// otherwise setup derives its exclusive provider/loading stage.
		const keyRefused = parseProviderKeyRefusal(error.message);
		if (!missing && !keyRefused) return; // a real error keeps the honest banner
		// ORDER MATTERS: clearError() flips this effect's own dep (`error`)
		// and would cancel the in-flight work below — so the banner dismiss,
		// the draft restore, and the dialog open all land TOGETHER after the
		// record refetch (the honest truth minus the refused send).
		let cancelled = false;
		void (async () => {
			try { await readRecord({ isCurrent: () => !cancelled }); }
			catch { /* refusal handling still restores the draft on a failed read */ }
			if (cancelled) return;
			// Setup and the picker take focus; let the active IME finish before
			// either one can interrupt the draft recovery queued by the send.
			afterPathInputComposition(composerInputRef.current, () => {
				if (cancelled) return;
				if (draftRef.current !== null) {
					if (!textRef.current) applyText(draftRef.current);
					draftRef.current = null;
				}
				clearError();
				if (keyRefused && catalogRef.current?.providers.some((p) => p.keyPresent)) {
					if (dormant) setDormantPickerRequests((count) => count + 1);
					else openModelPicker();
				}
				else setSetupOpen(true);
			});
		})();
		return () => {
			cancelled = true;
		};
		// (readRecord/clearError are stable per useChat instance — the
		//  refusal and dormant state determine the recovery surface.)
	}, [error, chatId, dormant, readRecord, setSetupOpen]);
	const { cycleChatFields, recording, dictation } = useChatDictation({ dormant, pluginOwnsDock, pluginMicAvailable, applyText, textRef });
	const sideComposer = useCallback(() => composerInputRef.current, []);
	// The shell stays mounted through composer, quiz and practice variants.
	const sideDockAnchor = useCallback(() => sessionFindScopeRef.current?.querySelector<HTMLElement>("[data-attachment-composer]") ?? null, []);

	const citations = useChatCitations({ chatId, router, cycleChatFields, composerInputRef, scrollContextRef });
	const { setTranscriptElement, citeAction, citationActions } = citations;
	const side = useChatSideThread({
		chatId, nativeMessages, canonicalMessages, busy, status, pendingPlugin, pluginQuestionDraft, activeProblem, pluginProblemDraft,
		surfaceTarget, controller, recording, sessionFindScopeRef, pendingRef,
	});
	const { sideThread, workingRef, closeSideThread, floatSideThread, openSideThread, sideActions } = side;
	const cutLocked = busy || compacting || submissionRunner.occupied;
	const { rewindable, editMessage, deleteMessage, branching, branchFrom } = useChatRewind({
		chatId, router, nativeMessages, canonicalMessages, rewind, send, sideThread, closeSideThread,
		draftRef, textRef, applyText, submissionMounted, composerInputRef, setPreparationError,
	});
	const renderSideAction = useCallback((sourceMessageId: string) => {
		const hasHistory = sideThread.threads.some((thread) => thread.anchor.messageId === sourceMessageId && thread.messages.length > 0);
		return <Button type="button" variant="ghost" size="icon-xs" data-testid="side-conversation-button" data-side-segment-id={sourceMessageId}
			data-has-history={hasHistory} aria-label={hasHistory ? "Open side conversation" : "Ask a side question"}
			title={hasHistory ? "Open side conversation" : "Ask a side question"}
			className={hasHistory ? "border border-border text-muted-foreground focus-visible:text-foreground" : TRANSCRIPT_QUIET_ACTION_INK}
			onClick={(event) => openSideThread({ sourceMessageId, anchor: { kind: "element", element: transcriptActionAnchor(event.currentTarget) } })}>
			<MessageCircleQuestionIcon aria-hidden className="size-3.5" fill="currentColor" fillOpacity={hasHistory ? 0.12 : 0} />
		</Button>;
	}, [sideThread.threads, openSideThread]);
	const renderStepActions = useCallback((sourceMessageId: string | undefined, stepId: string | undefined, copyText?: string) =>
		<StepActionButtons stepId={sourceMessageId && stepId && !isArchived ? stepId : undefined} copyText={copyText} sideAction={sourceMessageId ? renderSideAction(sourceMessageId) : undefined} branchDisabled={cutLocked || branching} onBranch={(id) => void branchFrom(id)} />,
	[isArchived, renderSideAction, cutLocked, branching, branchFrom]);
	const selectionActions = useMemo(() => selectionActionsFor([citeAction, ...sideActions], pluginSnapshot.plugins, pluginManager, {
		sessionId: chatId, kind: kind === "practice" ? "practice" : "teaching", surfaceTarget,
	}), [citeAction, sideActions, pluginSnapshot.plugins, pluginManager, chatId, kind, surfaceTarget]);
	useComposerFocusAfterDictation({ dictationActive: dictation.active, composerInputRef, controller });

	// Jobs never gate the composer (contracts.ts "THE ASYNC PROTOCOL" §4): job
	// tools resolve with an ack mid-turn, so the learner can interject while
	// sub-agents run — a feature, not a race: the wake pipeline queues steers
	// until the current turn ends. Only a QUESTION pending or a turn in
	// flight (client or server-side wake turn) gates sending.
	// A LIVE dictation also makes the composer sendable (owner 2026-10-01):
	// the spoken text is deferred in the run's buffer — Enter must be able
	// to trigger the finish-first send (see onSend), not be gated out by an
	// empty textarea. If nothing was said, the send is a harmless no-op.
	// Steering (2026-10-03): a turn in flight no longer gates the composer —
	// Enter while a turn runs STEERS it (the quiet queue above the composer);
	// a pending question still owns the interaction (the dock replaces the
	// composer, and there is no live turn to steer anyway — questions end
	// turns).
	submissionLive.current.ready = !compacting && reconciliation === "ready";
	// A failed model response (issue #110): Retry keeps the saved input
	// and completed work, without another learner message. Offered from
	// "error" too: a dropped stream leaves the model there, and send()
	// recovers from it. Later compaction requires new input instead.
	const retryStatus = status === "ready" || status === "error";
	const idle = !busy && !compacting;
	const retryable = !pluginOwnsDock && retryStatus && idle && endsInFailedTurn(nativeMessages);
	const retryFailedTurn = () => retryFailedResponse(send, draftRef);
	const composable = !isArchived && !dormant && !pluginOwnsDock && reconciliation === "ready";
	const settled = !pending && !activeProblem && !compacting;
	const sendAllowed = composable && settled && !submissionRunner.occupied && !openingWaiting;
	const pendingTextTarget = textTarget();
	const pendingTextInput = !!pendingTextTarget && !!pluginManager?.hasPendingSubmissionInput(pendingTextTarget);
	const pendingThinkingTarget = thinkingTarget();
	const pendingThinkingInput = !!pendingThinkingTarget && !!pluginManager?.hasPendingSubmissionInput(pendingThinkingTarget);

	/* THE PRACTICE PAUSE (owner round 16): between problems — practice
	 * kind, nothing active, nothing in flight, and at least one problem
	 * has ever been posed (the fresh session's opening turn is owed, not
	 * the move-on). Enter-on-empty and the Next chip both key on it. */
	const nextReady =
		kind === "practice" &&
		!pluginOwnsDock &&
		idle && !pending && !activeProblem &&
		nativeMessages.some(
			(m) => m.role === "assistant" && m.content.some(
					(b, contentIndex) => b.type === "toolCall" && !!practiceProblemForCall(nativeMessages, { messageId: m.id, contentIndex, toolCallId: b.id, toolName: b.name }),
				),
		);
	const sendNext = useCallback(() => {
		if (!nextReady || submissionRunner.occupied) return;
		if (openingDraftRef.current === null && composerClipboard.images.length) { void prepareTextRef.current(undefined, undefined, undefined, composerClipboard.capture); return; }
		if (pendingTextInput) { void prepareTextRef.current(); return; }
		void send({ type: "next" });
	}, [nextReady, send, submissionRunner, pendingTextInput, composerClipboard, prepareTextRef]);

	/* ENTER FROM ANYWHERE (owner round 16 refinement, 2026-10-06 —
	 * keyboard-first): the move-on must not require composer focus. The
	 * window-level Enter (typing surfaces and buttons excluded — a
	 * focused composer/button keeps its own lane, so no double fire)
	 * fires the signal from body focus, a scroll, anywhere. sendNext
	 * self-guards on nextReady, so the listener is inert outside the
	 * pause — the dock-mounted listeners are gone by then (docks unmount
	 * when nothing is active; the two never overlap). */
	useEnterSubmits(sendNext, sessionFindScopeRef);

	// Real plan presence — gates the marginalia's clickable flank. A JSX
	// element is always truthy; gating on the node alone mounted a phantom
	// (invisible, clickable) button in the bottom-right whenever a question
	// was pending with no plan yet (owner report, UI round 2026-10-01).
	const hasPlan = useMemo(() => planExists(messages), [messages]);
	const { isOpen: planOpen, isRestored: planRestored, open: openPlan, close: closePlan, docked: planDocked, onDockChange: onPlanDockChange } =
		useSessionPlanOpening(surfaceTarget, hasPlan, !busy && reconciliation === "ready");
	const planOpenRef = useRef(planOpen);
	planOpenRef.current = planOpen;
	const closePlanRef = useRef(closePlan);
	closePlanRef.current = closePlan;
	const [planEsc] = useState(() => ({ openRef: planOpenRef, docked: planDocked, closeRef: closePlanRef }));
	const planTeachingSteps = useMemo(() => planOpen ? firstTeachingStepByNode(messages) : null, [planOpen, messages]);
	const planNodeLink = (nodeId: string) => {
		const step = planTeachingSteps?.get(nodeId);
		if (step) return { href: `#${encodeURIComponent(messageAnchorId(step))}`, label: "Go to teaching step" };
	};
	const followPlanNode = (href: string, docked: boolean) => {
		if (!docked) closePlan();
		if (window.location.hash === href) window.dispatchEvent(new HashChangeEvent("hashchange"));
		else window.location.hash = href;
	};
	// The coverage ring's refresh chain (extraction-UX redesign): bumped at
	// turn settle — the moment this session's uncovered mass changes.
	const [coverageTick, setCoverageTick] = useState(0);
	// The session's live plan (drives the Plan tool; the marginalia
	// derives its own from the same transcript).
	const planTree = useMemo(() => latestTree(messages), [messages]);
	const { syncFromServer, jobs, turns, pricing, localStreamRef } = useRecordSync({
		chatId, status, localStream, turnInFlight, setTurnInFlight, attachToRunningTurn, setCompacting, setCoverageTick,
		readRecord, readStats, continueIfOwed, clearError, setReattachSettled, initialJobs, initialTurns, mountRead,
	});
	const dispatchReturns = useMemo(() => savedDispatchReturns(canonicalMessages), [canonicalMessages]);
	const { abortAsk, abortInFlightTurn, closeAbortAsk, confirmAbort, dismissPending } = useChatAbort({
		chatId, controller, sessionFindScopeRef, rightPanelRef, localStreamRef, stop, canonicalMessages, reconciliation,
		dismissPluginQuestion, dismissQuestion, dismissProblem, pendingRef, activeProblemRef, busyRef, side, overlays, plan: planEsc,
		readingThinkingRef, clearReadingThinking,
	});

	// The per-chat model control state (model-picker writes via PUT; the
	// record is the source of truth, lifted here so the stats bar re-renders).
	// The dock's reserved tail height (DockOverlay reports it; the spacer at
	// the end of the transcript renders it). Lives here because the spacer is
	// inside the scroller while the dock overlays OUTSIDE it — two parents.
	// 208 ≈ gradient(96) + composer block(~112): the SSR/pre-hydration
	// guess so the static paint has a sane tail. The first layout effect
	// replaces it with the measured truth before paint.
	const { dockReserve, dockExitFloor, transcriptColumnRef, reportDockReserve } = useDockExitFloor({
		transcriptElement: citations.transcriptElement, scrollContextRef, reclaim: (!localStream && !turnInFlight) || status === "error",
	});

	const onSend = () => {
		if (!isInteractionScopeEligible(sessionFindScopeRef.current, controller) || submissionRunner.occupied || openingWaiting) return;
		if (openingDraftRef.current !== null) {
			deliverOpeningPrompt(textRef.current.trim(), { captureNative: true, imageDraft: composerImageDraft, captureImages: composerClipboard.capture });
			return;
		}
		void prepareText(undefined, undefined, undefined, composerClipboard.capture);
	};
	const referencesSync = useMemo<ReferencesSync>(() => mountRead.status === "ready"
		? { status: "ready", references: mountRead.record.references ?? [] }
		: mountRead.status === "failed" ? { status: "failed", retry: () => void retryMountRead() } : mountRead, [mountRead, retryMountRead]);
	const transcriptPluginActions = useTranscriptPluginActions(chatId, surfaceTarget);
	const userActions = useCallback((m: ComponentProps<typeof ChatMessages>["messages"][number]) => !isArchived && rewindable.has(m.id) ? {
		edit: (text: string) => editMessage(m.id, text, imagesOfParts(m.parts)),
		remove: () => deleteMessage(m.id),
	} : undefined, [isArchived, rewindable, editMessage, deleteMessage]);
	const onRetryQuestion = useCallback((malformed: (typeof malformedQuestions)[number]) => {
		draftRef.current = null;
		void send({ type: "retry-question", messageId: malformed.messageId, contentIndex: malformed.contentIndex, toolCallId: malformed.toolCallId });
	}, [send]);
	const transcriptTail = chatTranscriptTail({
		start: dormant ? (
			<TopicStart
				pendingStart={pendingStart}
				styles={dormantPickerStyles}
				hiddenBuiltins={teachingStyles.hiddenBuiltins}
				stylesLoaded={teachingStyles.loaded}
				selectedStyleId={dormantSelectedStyleId}
				onSelectStyle={selectDormantStyle}
				onReloadStyles={teachingStyles.reload}
			/>
		) : messages.length === 0 && !busy && mountRead.status !== "reading" ? (
			<ConversationEmptyState
				title="New session"
				icon={<span className="font-medium text-xs text-foreground">{kind === "practice" ? "Practice" : "Teach"}</span>}
				description="The teacher starts by checking what you already know."
			/>
		) : undefined,
		lessonAlreadyStarted, compacting, status, turnInFlight, evaluating, openingError, error,
		failure: failedResponseAtEnd(nativeMessages) ?? {}, retryable, hasAlternativeModel: (catalog?.models.length ?? 0) > 1, onRetry: retryFailedTurn,
	});

	/* STEER VS SEND (owner arc 2026-10-03): a send while a turn runs steers
	 * it — the quiet queue + the live agent's steering rail; the turn's own
	 * stream lands the card when pi drains it. The branch is BUSY, not
	 * turnInFlight: the own-stream case CLEARS turnInFlight (the local
	 * dedup, chat.tsx ~370), so branching there swallowed Enter entirely
	 * during our own turn (owner live report, fixed same day). busy covers
	 * own stream AND foreign/wake turns — both have a live agent by the
	 * time the send's POST resolved, so the steer lands. Idle takes the
	 * plain send; a raced settle 409s and falls back to exactly that. */

	const { actionContext, captureActionContext } = usePluginSessionActions({
		chatId, kind, surfaceTarget, titleText, pendingPlugin, unreadablePlugin, pending, activeProblemOccurrence,
		runtime: { textTarget, inputViewReader, submissionMounted, submissionLive },
		nativeMessages, messages, status, reconciliation, busy, compacting, phases, contextTokens, steerQueue, textRef, panelContextReader,
	});

	return (
		<ChatActionsContext.Provider
			value={{
				chatId,
				syncFromServer,
				sendText: (t: string) => { void prepareText(t); },
				openSetup: () => setSetupOpen(true),
			}}
		>
		<ChatWidgetsContext.Provider value={chatWidgets}>
		<SessionMermaidContext.Provider
			value={{
				openMermaid: setMermaidFocus,
				openFigure: (svg, inverted) => setFigureFocus({ svg, inverted }),
				openImage: image => setFigureFocus({ image }),
			}}
		>
		<JobsContext.Provider value={jobs}>
		<SavedDispatchReturnsContext.Provider value={dispatchReturns}>
		<CitationActionsContext.Provider value={citationActions}>
		{/* The session surface: the chat column and the right panel as
		    full-height SIBLINGS. The column has no bar: its title scrolls with
		    the conversation and its controls float, like Home's. The dock
		    overlays the column bottom (outside the scroller); a spacer in the
		    transcript reserves its height. data-session-surface scopes the
		    session's reading rules (keep inline code/math whole when they fit, globals.css). */}
		<div ref={pageFrameRef} data-page-frame="" data-session-surface="" className="flex h-dvh min-w-0">
			<div data-chat-column="" className="relative flex min-w-0 flex-1 flex-col" style={dormant ? { background: "var(--lh-code-well)" } : undefined}>
				{/* Window-drag strip, first in the DOM: later no-drag controls subtract from it. */}
				<div className="lh-drag absolute inset-x-0 top-0 h-8" aria-hidden="true" />
				{/* In flow, below the floating controls; no height while empty. */}
				<div className="shrink-0 pt-13 empty:hidden">
				{isArchived && <ArchivedBanner restoring={restoring} onRestore={() => void restoreArchivedChat().then((restored) => {
					// The mount read sent nothing for the archived chat: the owed reply is due now.
					if (restored && !turnInFlight) void syncFromServer();
				})} />}
				<SessionFind scopeRef={sessionFindScopeRef} scrollContextRef={scrollContextRef} />
				</div>
				<div ref={sessionFindScopeRef} data-page-main-body="" className="lh-chat-session-layout relative flex min-h-0 flex-1">
				<Conversation className="h-full min-w-0 flex-1" initial="instant" resize={localStream || turnInFlight ? "smooth" : "instant"} contextRef={scrollContextRef}>
					<SessionMessageNavigation />
					<TranscriptElementReporter onElement={setTranscriptElement} />
				<ConversationContent className="min-h-full gap-0 p-0" style={dockExitFloor ? { minHeight: `max(100%, ${dockExitFloor}px)` } : undefined}>
						<ChatHeading titleState={titleState} group={studyGroup} className={COLUMN} centered={dormant} />
						{lesson && (
							<section className={`${COLUMN} mb-4 space-y-3 font-prose`}>
								{lesson.goal && <p className="max-w-[65ch] text-base leading-relaxed text-muted-foreground">{lesson.goal}</p>}
								{lesson.activities}
							</section>
						)}
						<div ref={transcriptColumnRef} data-session-find-root="" className={`${COLUMN} lh-transcript-flow flex ${dockExitFloor ? "flex-none" : "flex-1"} flex-col pt-4`}>
							<ChatMessages
								chatId={chatId} messages={messages} canonicalMessages={canonicalMessages} nativeMessages={nativeMessages} phases={phases} newestTurnFrom={newestTurnFrom}
								sideEntries={sideEntries} sourceTextParts={sourceTextParts} activeMarkdownPartId={activeMarkdownPartId} status={status}
								pendingPluginQuestionId={pendingPlugin?.questionId} pending={pending} malformedQuestions={malformedQuestions} busy={busy} compacting={compacting} cutLocked={cutLocked}
								pluginActions={transcriptPluginActions}
								userActions={userActions}
								renderStepActions={renderStepActions} onOpenPlan={openPlan}
								onRetryQuestion={onRetryQuestion}
								tail={transcriptTail}
							/>
						</div>

						{/* The dock's reserved tail (DockOverlay reports its height):
						    keeps at-rest transcript content scrolling fully clear of
						    the overlay — the flow-space replacement for the old
						    sticky dock. Zero only pre-measurement (the first layout
						    effect reports before paint). */}
						<div aria-hidden data-testid="dock-spacer" style={{ height: dockReserve }} />
				</ConversationContent>
				{/* The dock: an overlay sibling of the scroller (the
				    use-stick-to-bottom pattern). The scroll-down button lives
				    INSIDE the overlay now (owner refinement round, 2026-09-24):
				    anchored to the dock block's top edge, so it rides every
				    height morph (typing, a question growing the band, the
				    fold) and NEVER overlaps the composer. */}
				<DockOverlay
					statsPortalHostRef={sessionFindScopeRef}
					viewReader={inputViewReader}
					viewTargets={surfaceTarget ? { text: textTarget()!, answer: builtinTarget, thinking: thinkingTarget(), pluginQuestion: pluginQuestionTarget(), pluginProblem: pluginProblemTarget() } : undefined}
					pending={pending}
					onPrepareBuiltin={prepareBuiltin}
					answerImageDraft={pending ? questionImageDraft(pending.key) : undefined}
					practiceDraftKey={activeProblemOccurrence ? nativeSubmissionDraftKey(nativeMessages, activeProblemOccurrence) : undefined}
					onBuiltinPendingInput={question => { const target = builtinTarget(question); return !!target && !!pluginManager?.hasPendingSubmissionInput(target); }}
					onPrepareThinking={prepareThinking}
					pendingThinkingInput={pendingThinkingInput}
					onPreparePluginQuestion={preparePluginQuestion}
					preparing={submissionRunner.occupied}
					preparationStatus={<>
						{preparationError && <p role="alert" className="px-4 py-2 text-sm text-destructive">{preparationError}</p>}
					</>}
					pluginQuestion={pendingPlugin}
					pluginDraft={pendingPlugin ? pluginQuestionDraft(pendingPlugin) : undefined}
					pluginAvailable={!!pendingPlugin && pluginQuestionAvailability?.questionId === pendingPlugin.questionId && pluginQuestionAvailability.status === "available"}
					pluginReady={!busy && !compacting && reconciliation === "ready"}
					onPluginMicAvailable={setPluginMicAvailable}
					onPluginSend={send}
					onPluginDismiss={() => pendingPlugin ? dismissPluginQuestion(pendingPlugin.occurrence, pendingPlugin.questionId) : unreadablePlugin ? dismissPluginQuestion(unreadablePlugin.occurrence, unreadablePlugin.annotation.status === "unreadable" ? unreadablePlugin.annotation.identity?.questionId : undefined) : Promise.resolve()}
					unreadablePlugin={!!unreadablePlugin}
					unavailableOccurrence={unreadablePlugin?.occurrence}
					reconciliation={reconciliation}
					onRetrySync={() => { void reconcile(); }}
					initialQuestionDraft={pending ? questionDraft(pending.key)?.form : undefined}
					onSaveQuestionDraft={(form) => { if (pending) saveQuestionDraft(pending.key, { form }); }}
					workingRef={workingRef}
					practice={activeProblem}
					pluginPractice={activeProblem?.pluginProblem && activeProblemOccurrence ? {
						snapshot: activeProblem.pluginProblem, occurrence: activeProblemOccurrence, chatId, draft: pluginProblemDraft(activeProblem.pluginProblem),
						available: pluginProblemAvailability?.problemId === activeProblem.pluginProblem.problemId && pluginProblemAvailability.status === "available",
						ready: !busy && !compacting && reconciliation === "ready", reconciliation: activeProblemOf(canonicalMessages)?.pluginProblem?.problemId === activeProblem.pluginProblem.problemId ? reconciliation : "syncing",
						prepareSubmission: preparePluginProblem, send, preparing: submissionRunner.occupied, compactionRunning: compacting, onEscape: dictation.cancel,
					} : undefined}
					compactionRunning={compacting}
					onSubmitThinking={submitThinking}
					practiceWidgetAnswer={activeProblem ? lastWidgetAnswerOf(nativeMessages, activeProblem.toolCallId) : undefined}
					practiceSubmissions={practiceSubmissions}
					replyRunning={localStream || turnInFlight}
					chatId={chatId}
					onModelChange={recordSelectedModel}
					plan={hasPlan ? <PlanMarginalia messages={messages} /> : undefined}
					onOpenPlan={openPlan}
					requiresReveal={requiresReveal}
					readingThinking={readingThinkingSeed.value}
					readingThinkingRevision={readingThinkingSeed.revision}
					onReadingThinking={(value) => { applyReadingThinking(value); if (pendingPlugin) pluginQuestionDraft(pendingPlugin).readingThinking = value; }}
					phase={phases.at(-1) ?? "probe"}
					turns={turns}
					contextTokens={contextTokens}
					cliContextWindow={cliContextWindowOf(nativeMessages)}
					pricing={pricing}
					onReserve={reportDockReserve}
					dictationSlot={<DictationBar dictation={dictation} disabled={dormant || (pluginOwnsDock && !pluginMicAvailable)} />}
					dormant={dormant}
					showDormantModelControl={dormantPickerRequests > 0}
					dictationCancel={dictation.cancel}
					queuedSteers={visibleQueuedSteers(steerQueue, nativeMessages)}
					setupCta={<SetupCta zeroKeys={zeroKeys} configured={configured} onOpen={() => setSetupOpen(true)} />}
					composer={dormant ? (
						<TopicStartDock
							sourceDocuments={sourceDocuments ?? []}
							starting={busy}
							disabled={busy || compacting || isArchived}
							onStart={(mode) => {
								draftRef.current = null;
								const hasLegacyAssessment = pendingStart?.assessment !== undefined;
								const startMode = mode === "from-zero" ? "from-zero" : hasLegacyAssessment ? undefined : "probe";
								const chosenStyleId = pinnedStyleId
									? (dormantSelectedStyleId === snapshotSelectionKey || (!showPinnedSnapshot && dormantSelectedStyleId === pinnedStyleId)
										? undefined
										: dormantSelectedStyleId)
									: teachingStyles.styleId;
								void send({
									type: "start-lesson",
									...(startMode ? { mode: startMode } : {}),
									...(chosenStyleId ? { styleId: chosenStyleId } : {}),
								});
							}}
						/>
					) : showInterruptedSeedResume ? (
						<TopicStartResumeDock
							starting={busy}
							disabled={busy || compacting || isArchived}
							onResume={() => {
								draftRef.current = null;
								void send({ type: "start-lesson" });
							}}
						/>
					) :
						<ChatSessionComposer
							// Stop aborts ANY in-flight turn (stream-reattach wave): the
							// square renders while a reattached/wake turn runs too — the
							// abort channel kills it server-side; stop() alone would
							// only detach our view.
							busy={busy}
							value={textRef.current}
							pendingInput={pendingTextInput}
							clipboard={composerClipboard}
							revision={composerDraftRevision}
							onChange={recordComposerText}
							inputRef={composerInputRef}
							onSend={onSend}
							onStop={abortInFlightTurn}
							sendAllowed={sendAllowed}
							dictationActive={dictation.active}
							onEscape={dictation.active ? dictation.cancel : undefined}
							// The pause affordance (owner round 16): the placeholder
							// IS the hint — empty state, exactly where Enter-on-empty
							// applies.
							nextProblem={nextReady}
							onNext={sendNext}
							placeholder={nextReady ? "Ask anything, or press Enter for the next one." : undefined}
						/>
					}
					onSkipQuestion={dismissPending}
					onSubmitAnswer={(output) => {
						if (!pending) return;
						// THE ANSWER IS THE QUESTION CALL'S TOOL RESULT (fork 1, owner
						// 2026-09-26): one input event, one turn — the hook appends
						// the optimistic graded result (the AnsweredCard shows at
						// once) and the server's write-ahead persists it before the
						// turn; the teacher's reaction streams below it. Dismissals
						// ride the same callback (QuestionAnswerData.dismissed). The
						// reading-thinking draft rides along (owner 2026-10-03) — the
						// check answer is its only carrier.
						saveQuestionDraft(pending.key, { readingThinking: readingThinkingRef.current });
						const reading = readingThinkingRef.current.trim() || undefined;
						// The pending-id effect clears this only when the question
						// actually leaves. An offline preflight keeps the draft visible.
						const send = () => submitAnswer(pending.tool, pending.toolCallId, reading ? { ...output, readingThinking: reading } : output, pending.key);
						// Never wait for the helper. The server atomically appends new
						// raw side updates with this main answer.
						send();
					}}
				/>
				<SessionTools
					chatId={chatId} kind={kind} surfaceTarget={surfaceTarget} phase={phases.at(-1) ?? "probe"} dormant={dormant} isArchived={isArchived}
					coverageTick={coverageTick} planSteps={planTree?.nodes.length ?? 0} openPlan={openPlan}
					sourceDocuments={sourceDocuments} initialReferences={initialReferences} referencesSync={referencesSync}
					readContext={actionContext} captureContext={captureActionContext} refreshRef={refreshPluginActions}
				/>
				</Conversation>

				<SideThreadPopoverView chatId={chatId} side={side} composer={sideComposer} dockAnchor={sideDockAnchor} />

				<ChatSurfaceOverlays surfaceTarget={surfaceTarget} overlays={overlays} messages={messages} citations={citations}
					plan={{ open: planOpen, restored: planRestored, close: closePlan, nodeLink: planNodeLink, followNode: followPlanNode, onDockChange: onPlanDockChange }}
					selectionActions={selectionActions} composerInputRef={composerInputRef} onSend={onSend} />
				<AbortTurnDialog mode={abortAsk} onClose={closeAbortAsk} onConfirm={confirmAbort} busy={busy} />
				</div>
				{/* Outside page-content coverage, at the rank of any view covering the chat. */}
				<header style={chromeStyle} className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 px-3 py-2">
					<div className="pointer-events-auto"><SidebarToggle floating /></div>
					{!lesson && <FloatingTitleField titleState={titleState} />}
					{courseHref && !lesson && !isArchived && (
						<Link href={courseHref} data-testid="chat-course-return"
							className="lh-pill lh-surface-floating pointer-events-auto flex shrink-0 items-center gap-1.5 border border-border text-xs text-foreground hover:bg-accent [--pill:28px]">
							<BookOpenCheckIcon aria-hidden="true" />
							{kind === "practice" ? "Back to course" : "Lesson activities"}
						</Link>
					)}
					{teachBackEligible && !courseHref && (
						<button
							type="button"
							data-testid="lesson-teach-back-btn"
							data-icon="start"
							disabled={teachBackStarting}
							title="Close notes and explain this lesson from scratch"
							onClick={() => void startDirectTeachBack()}
							className="lh-pill lh-surface-floating pointer-events-auto flex shrink-0 cursor-pointer items-center gap-1.5 border border-border text-xs font-medium text-foreground transition-colors hover:bg-accent/50 disabled:opacity-50 [--pill:28px]"
						>
							<BookOpenCheckIcon aria-hidden="true" />
							<span>{teachBackStarting ? "Starting…" : "Explain back"}</span>
						</button>
					)}
					<RightPanelRevealButton target={surfaceTarget} floating />
				</header>
			</div>
			<RightPanelRegion regionRef={rightPanelRef} onNativeClose={closeSideThread} onNativeFloat={floatSideThread} nativeTarget={surfaceTarget}
				nativeThread={sideThread.state?.mode === "panel" ? { threadId: sideThread.state.threadId, segmentId: sideThread.state.segmentId } : undefined}
				nativeRestored={sideThread.state?.restored} native={sideThread.state?.mode === "panel" && (
				<SideThreadPanelView chatId={chatId} side={side} />
			)} />
		</div>
		</CitationActionsContext.Provider>
		</SavedDispatchReturnsContext.Provider>
		</JobsContext.Provider>
		</SessionMermaidContext.Provider>
		</ChatWidgetsContext.Provider>
		{/* The BYOK setup flow (owner, 2026-09-22): one mount serves the
		    persistent CTA, the refused-send interception, and the job cards'
		    deep-link. Save keeps the draft in the composer — it never sends
		    (owner ruling 2026-10-09); Esc also keeps it (the dialog is
		    closable by design — the gate is the server, not this modal). */}
		<SetupDialog
			open={setupOpen}
			onClose={() => setSetupOpen(false)}
			onDone={() => {
				setSetupOpen(false);
				// Save only saves (owner ruling 2026-10-09): the draft went
				// home into the composer at refusal time and STAYS there —
				// the learner sends it themselves.
			}}
		/>
		</ChatActionsContext.Provider>
	);
}

/**
 * The floating blob: ONE persistent shell, OVERLAID at the bottom of the
 * column (absolute — a sibling of the scroller, the use-stick-to-bottom
 * pattern; it replaced the old in-flow sticky dock, which died of the
 * fold-latency problem below). Contents swap between the chat composer and
 * the question dock; shell height morphs between variants (WAAPI, quick). A
 * spacer at the end of the transcript (rendered by ChatView from onReserve
 * reports) holds the dock's flow-space, so at-rest content scrolls fully
 * clear of the overlay.
 *
 * Why an overlay (owner, scroll round 1): an in-flow dock IS scroll geometry
 * — folding it shrinks the scroll content, so the fold had to wait until the
 * learner was a full dock-height past the bottom (any closer and the browser
 * clamp pinned them back, re-expanding the box: the oscillation). Decoupled
 * from the flow, the fold is VISUAL ONLY: it fires as soon as the learner
 * leaves the bottom, and the reserved tail only ever GROWS while a question
 * is open (a shrinking tail would reintroduce the clamp).
 *
 * Collapse: scroll up past COLLAPSE_DIST and the dock folds into a slim bar;
 * click it (or scroll back to the bottom) to re-expand. The question form
 * stays MOUNTED while collapsed (hidden, not unmounted) so a half-made
 * selection survives.
 */
/**
 * How a teach-phase question arrives (owner ruling, 2026-09-25): collapsed
 * behind the reveal button when it follows the composer — the learner
 * reads the teaching first — but OPEN when it follows another question
 * (a queued parallel check): the reading already happened, so there is
 * nothing left to wait for and the scroll height it already had is the
 * honest height.
 */
export { escAbortTarget, type EscAbortTarget } from "./use-chat-abort";

	/**
 * Does the opening topic still owe its first send? The topic is the
 * server's ?prompt= or the sessionStorage stash. The gate is "no real
 * conversation yet" (no user/assistant message) — NOT emptiness: a
 * session started with map picks carries a graph-context MARKER as
 * message[0], and that scaffolding must never swallow the first send
 * (owner report, 2026-10-04: the turn went dead behind it — the old
 * `length === 0` check saw the marker and refused to fire).
 */
export function initialPromptOwed(messages: readonly { role: string }[], prompt: string | undefined, hasImages = false): boolean {
	if (!prompt && !hasImages) return false;
	return !messages.some((m) => m.role === "user" || m.role === "assistant");
}

export function revealArrival(wasQuestion: boolean): { expanded: boolean; revealed: boolean } {
	return wasQuestion ? { expanded: true, revealed: true } : { expanded: false, revealed: false };
}

/**
 * A PROBE question's arrival state (flicker round, 2026-09-26): open iff
 * the learner is at the bottom following along; scrolled up in history →
 * arrive as the collapsed bar (owner ruling: "it should just remain
 * closed"). Decided DURING RENDER like the teach seam above — the old
 * after-paint effect painted one stale-open frame first (the box "opened
 * and immediately closed" when scrolled up). Pure for tests.
 */
export function probeArrivalExpanded(isAtBottom: boolean): boolean {
	return isAtBottom;
}

/**
 * The geometry-mute's growth rule (flicker round, 2026-09-26): a reserve
 * GROWTH while a question is pending is the dock stretching (the dictation
 * flush landing many lines at once) — the spacer lands in that commit, the
 * smooth catch-up lags by exactly the growth, and that lag is our own
 * motion, not the learner leaving, so the fold machine ignores scroll
 * events for the mute window after (reproduced d≈152 > COLLAPSE_DIST).
 * Shrinks never stamp — that path self-muted the at-bottom re-expand and
 * left the box stuck collapsed (resize round, verified live). Pure for
 * tests.
 */
/** Whether a dock height is offered to the transcript's spacer: growth always;
 *  a shrink only in composer mode, or once after a practice send folds the dock. */
export function acceptsReserveOffer(next: number, reserve: number, ownsDock: boolean, releasing: boolean): boolean {
	return next > reserve + 0.5 || !ownsDock || releasing;
}

export function shouldStampGeometryMute(nextH: number, prevH: number, pending: boolean): boolean {
	return pending && nextH > prevH + 1;
}

/** Reports the transcript's scroll element once StickToBottom attaches it
 *  (its ref lands after first render, like SessionMessageNavigation's). */
function isTypingControl(t: HTMLElement): boolean {
	if (t.tagName === "INPUT" && (t as HTMLInputElement).type !== "range") return true;
	return t.tagName === "TEXTAREA" || t.isContentEditable || !!t.closest("button");
}

function TranscriptElementReporter({ onElement }: { onElement: (element: HTMLElement | null) => void }) {
	const { scrollRef } = useStickToBottomContext();
	useEffect(() => {
		if (scrollRef.current) { onElement(scrollRef.current); return () => onElement(null); }
		const id = window.setInterval(() => {
			if (!scrollRef.current) return;
			window.clearInterval(id);
			onElement(scrollRef.current);
		}, 50);
		return () => { window.clearInterval(id); onElement(null); };
	}, [scrollRef, onElement]);
	return null;
}

/** Host-only composition/test seam; never part of the plugin SDK. */
export function DockOverlay({
	viewReader, viewTargets, unavailableOccurrence, statsPortalHostRef,
	pending,
	onPrepareBuiltin, onBuiltinPendingInput, onPrepareThinking, pendingThinkingInput, onPreparePluginQuestion, preparing, preparationStatus,
	answerImageDraft, practiceDraftKey,
	pluginQuestion, pluginDraft, pluginAvailable, pluginReady, onPluginMicAvailable, onPluginSend, onPluginDismiss, unreadablePlugin, reconciliation, onRetrySync,
	initialQuestionDraft,
	onSaveQuestionDraft,
	workingRef,
	practice, pluginPractice,
	compactionRunning,
	onSubmitThinking, practiceWidgetAnswer, practiceSubmissions = 0, replyRunning = false,
	requiresReveal,
	readingThinking,
	readingThinkingRevision,
	onReadingThinking,
	phase,
	turns,
	contextTokens,
	cliContextWindow,
	pricing,
	composer,
	onSubmitAnswer,
	onSkipQuestion,
	chatId,
	onModelChange,
	onReserve,
	plan,
	onOpenPlan,
	dictationSlot,
	dictationCancel,
	setupCta,
	queuedSteers,
	dormant,
	showDormantModelControl,
}: {
	viewReader?: SessionInputViewReader;
	viewTargets?: SessionViewTargets;
	unavailableOccurrence?: import("@/src/core").PluginSubmissionOccurrence;
	/** The local session body, outside the transcript's clipping container. */
	statsPortalHostRef?: React.RefObject<HTMLElement | null>;
	pending: ReturnType<typeof pendingQuestionOf>;
	onPrepareBuiltin: PrepareBuiltinSubmission;
	answerImageDraft?: ClipboardImageDraft;
	practiceDraftKey?: string;
	onBuiltinPendingInput: (question: QuestionData) => boolean;
	onPrepareThinking: PrepareThinkingSubmission;
	pendingThinkingInput: boolean;
	onPreparePluginQuestion: PreparePluginQuestionSubmission;
	preparing: boolean;
	preparationStatus: React.ReactNode;
	pluginQuestion?: PluginQuestionSnapshot;
	pluginDraft?: PluginQuestionDraft;
	pluginAvailable: boolean;
	pluginReady: boolean;
	onPluginMicAvailable(available: boolean): void;
	onPluginSend(input: ChatInput): Promise<boolean>;
	onPluginDismiss(): Promise<void>;
	unreadablePlugin: boolean;
	reconciliation: "ready" | "syncing" | "failed";
	onRetrySync(): void;
	initialQuestionDraft?: QuestionFormDraft;
	onSaveQuestionDraft: (draft: QuestionFormDraft) => void;
	/** The dock's current unsubmitted working, for the side thread. */
	workingRef?: { current: string };
	/** Compaction running for this chat (round 14) — the docks' submit
	 *  affordance gate (the server's registry is the real one). */
	compactionRunning: boolean;
	/** The ACTIVE practice problem (practice sessions, 2026-10-04):
	 *  {toolCallId, input} — dock ownership exactly like a pending
	 *  question (the composer is replaced); null in teaching sessions. */
	practice: { toolCallId: string; input: unknown } | null;
	pluginPractice?: Omit<PluginProblemDockProps, "expanded" | "onExpand">;
	/** (commit, text) — the practice dock's two submit lanes. */
	onSubmitThinking: (text: string, widgetAnswer?: WidgetAnswer) => void;
	/** The answer last submitted through the active problem's widget. */
	practiceWidgetAnswer?: WidgetAnswer;
	/** How many learner submissions the session holds (practice-fold.ts): a rise while a problem is active is a send. */
	practiceSubmissions?: number;
	/** The agent's turn is running; its end may reopen a dock a send folded. */
	replyRunning?: boolean;
	/** Teach-phase pending question: arrives collapsed behind the reveal button (W5). */
	requiresReveal: boolean;
	/** The reading-thinking draft (owner 2026-10-03) — owned by ChatView so
	 *  the submit + dismissal seams (outside this overlay) can merge it. */
	readingThinking: string;
	readingThinkingRevision: number;
	onReadingThinking: (v: string) => void;
	/** Session phase at the pending question — scales the thinking field. */
	phase: Phase3;
	/** The session's usage log — the stats bar beneath the composer folds it. */
	turns: TurnUsage[];
	contextTokens: number | null;
	cliContextWindow: ReturnType<typeof cliContextWindowOf>;
	pricing?: SessionPricing;
	composer: React.ReactNode;
	onSubmitAnswer: (output: QuestionAnswerData) => void;
	/** Dismisses the pending question (the widget exercise's Skip). */
	onSkipQuestion: () => void;
	/** The model control's pass-through (the stats bar hosts it). */
	chatId: string;
	onModelChange: (model: string | undefined) => void;
	/** Reports the dock's settled height (block + gradient), and on a
	 *  shrinking exit from a docked question/problem, the current viewport's
	 *  lower edge in transcript coordinates. */
	onReserve: (height: number, exitFloor?: number) => void;
	/** The plan marginalia's content (the bare diagram) — rendered only
	 *  while a question owns the band. Null until a plan exists. */
	plan?: React.ReactNode;
	/** Opens the full-DAG popup (the marginalia + chip share it). */
	onOpenPlan: () => void;
	/** The dictation strip (STT wave): rendered in the stats bar's middle
	 *  slot — the mic button + live meter (components/dictation.tsx). */
	dictationSlot?: React.ReactNode;
	/** Esc in a pending question's field stops dictation (the strip is the
	 *  stats bar's; the stop belongs to the page-owned hook, threaded down). */
	dictationCancel?: () => void;
	/** The queued-steer indicator's lines (composer steering, 2026-10-03):
	 *  already filtered by visibleQueuedSteers — only undrained steers. */
	queuedSteers: QueuedSteerLine[];
	/** The persistent setup CTA (BYOK, owner 2026-09-22): the same pill
	 *  home and /chat/new carry, above the composer while slots are unset. */
	setupCta?: React.ReactNode;
	/** A topic chat before its lesson: the stats row has no counter yet. */
	dormant?: boolean;
	showDormantModelControl?: boolean;
}) {
	const controller = useOptionalInteractionLayers();
	const { isAtBottom, scrollToBottom, scrollRef } = useStickToBottomContext();
	// Render-fresh bottom state (flicker round): the arrival block below reads
	// it DURING RENDER — the same value the after-paint effect used to read a
	// frame too late. Assigned per render like the other refs below.
	const atBottomRef = useRef(isAtBottom);
	atBottomRef.current = isAtBottom;
	// Teach-phase mount (session reload with a pending check): the dock starts
	// as the collapsed invitation too — the check must not pop open on reload.
	const [expanded, setExpanded] = useState(!requiresReveal);
	// Reveal state (W5): false until the learner clicks the invitation. While
	// false, the scroll machine must NOT auto-expand at the bottom — the
	// learner reads the teaching first and opens the check when ready. Once
	// revealed, the normal collapse machine rules apply untouched.
	const [revealed, setRevealed] = useState(false);
	const revealPending = requiresReveal && !revealed;

	const pendingId = pluginQuestion ? pluginQuestionOccurrenceKey(pluginQuestion.occurrence) : unreadablePlugin ? "unreadable-plugin-question" : pending?.key ?? null;
	const readingInputRef = useRef<HTMLDivElement>(null);
	const ownsDock = !!pending || !!pluginQuestion || unreadablePlugin || !!practice;
	const initialPendingRef = useRef(pendingId);
	// Stable reader objects with `changed` from the start (React's development
	// server renderer seals useRef objects, so assigning `changed` onto refs
	// threw under next dev). `changed` forwards to the latest parent reader.
	const parentViewReader = useRef(viewReader);
	parentViewReader.current = viewReader;
	const [nativeViewReader] = useState<ViewReaderRef<NativeQuestionViewState>>(() => ({ current: null, changed: () => parentViewReader.current?.changed?.() }));
	const [practiceViewReader] = useState<ViewReaderRef<string>>(() => ({ current: null, changed: () => parentViewReader.current?.changed?.() }));
	const [customViewReader] = useState<ViewReaderRef<{ available: boolean }>>(() => ({ current: null, changed: () => parentViewReader.current?.changed?.() }));

	// Teach-question ARRIVAL state, applied during render — BEFORE the
	// first paint (owner, scroll-honesty round 2026-09-25). Until now the
	// stale expanded=true left by the previous question painted one frame
	// of the OPEN question: the dock measured itself tall, permanently
	// reserved that height, and the collapse after the paint could never
	// give it back (fold immunity) — so a collapsed teach question scrolled
	// the transcript as if it had opened. Resetting here means the paint
	// measures the bar, the reserve keeps the composer's height, and the
	// only motion is the teaching text itself.
	const prevPendingIdRef = useRef(pendingId);
	if (pendingId !== prevPendingIdRef.current) {
		const wasQuestion = prevPendingIdRef.current !== null;
		prevPendingIdRef.current = pendingId;
		if (pendingId && requiresReveal) {
			const arrival = revealArrival(wasQuestion);
			setExpanded(arrival.expanded);
			setRevealed(arrival.revealed);
		} else if (pendingId) {
			// Probe arrival (flicker round): open iff following at the bottom.
			// Painted in THIS render — no stale-open frame, no after-paint flip.
			setExpanded(probeArrivalExpanded(atBottomRef.current));
		}
	}

	// New question MID-SESSION (flicker round): the open/closed state itself
	// is decided DURING RENDER above; this effect only owns the reveal
	// scroll for the at-bottom arrival — and now under the SAME fold
	// suppression the teach reveal uses (the arrival's growth used to
	// out-run the scroll catch-up, the position machine read the lag as the
	// learner leaving, and the dock flashed open → bar → open; reproduced
	// frame-by-frame 2026-09-26, d peaked ~405px). On session mount the dock
	// starts in its initial state — no scroll, no morph.
	useEffect(() => {
		if (!pendingId || pendingId === initialPendingRef.current) return;
		if (!requiresReveal && atBottomRef.current) void suppressFoldDuringReveal();
		// fire only when a NEW question lands
	}, [pendingId]);

	// ── Fold machine (position, not velocity — owner, scroll round 1) ──
	// The dock is an overlay: folding is visual-only and scroll geometry never
	// moves, so the thresholds can hug the bottom. Leave it → fold; reach it
	// again → re-open. The dead band keeps trackpad drift from chattering.
	const expandedRef = useRef(expanded);
	expandedRef.current = expanded;
	// Dock ownership (the fold machine, the reserve immunity, the arrival
	// states): a pending question OR an active practice problem — either
	// replaces the composer and owns the band.
	const pendingRef = useRef(ownsDock);
	pendingRef.current = ownsDock;
	const requiresRevealRef = useRef(requiresReveal);
	requiresRevealRef.current = requiresReveal;
	const revealedRef = useRef(revealed);
	revealedRef.current = revealed;

	// Practice fold on send (practice-fold.ts): a held fold is not reopened by
	// reaching the bottom until the learner releases it.
	const { foldPracticeOnSend, reopenPracticeAfterReply } = useAppearance().appearance;
	const foldSettingsRef = useRef({ foldPracticeOnSend, reopenPracticeAfterReply });
	foldSettingsRef.current = { foldPracticeOnSend, reopenPracticeAfterReply };
	const foldHeldRef = useRef(false);
	// A send's fold gives the problem's reserve back (the bar's height is
	// enough) once, so the reply is not read above an empty band.
	const releaseReserveRef = useRef(false);
	const applyFold = useCallback((event: PracticeFoldEvent) => {
		const next = practiceFoldStep(foldHeldRef.current, event, foldSettingsRef.current);
		foldHeldRef.current = next.held;
		if (next.expanded !== undefined) setExpanded(next.expanded);
		return next;
	}, []);
	const practiceId = practice?.toolCallId ?? null;
	const seenSubmissionsRef = useRef(practiceSubmissions);
	useEffect(() => {
		const sent = practiceSubmissions > seenSubmissionsRef.current;
		seenSubmissionsRef.current = practiceSubmissions;
		if (!sent || !practiceId || applyFold("sent").expanded !== false) return;
		releaseReserveRef.current = true;
		// Instant: a smooth scroll's midway positions would release the held fold.
		void scrollToBottom("instant");
	}, [practiceSubmissions, practiceId, applyFold, scrollToBottom]);
	const seenProblemRef = useRef(practiceId);
	useEffect(() => {
		if (seenProblemRef.current === practiceId) return;
		seenProblemRef.current = practiceId;
		applyFold("problem-changed");
	}, [practiceId, applyFold]);
	useEffect(() => { if (expanded) releaseReserveRef.current = false; }, [expanded]);
	const wasRunningRef = useRef(replyRunning);
	useEffect(() => {
		const ended = wasRunningRef.current && !replyRunning;
		wasRunningRef.current = replyRunning;
		if (ended) applyFold("reply-ended");
	}, [replyRunning, applyFold]);

	const blockRef = useRef<HTMLDivElement>(null);
	const dockRef = useRef<HTMLDivElement>(null);
	const viewportRef = useRef<HTMLDivElement>(null);
	const bodyRef = useRef<HTMLDivElement>(null);
	const shellRef = useRef<HTMLDivElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);
	const mode = pluginQuestion ? `plugin-question:${pendingId}` : unreadablePlugin ? "unreadable-plugin-question" : pending
		? `question:${pending.key}`
		: practice
			? `practice:${pluginPractice?.snapshot.problemId ?? practiceDraftKey ?? practice.toolCallId}`
			: "chat";

	useLayoutEffect(() => {
		if (!viewReader || !viewTargets) return;
		const read = (): PluginSessionViewInput => {
			if (pluginQuestion && pluginDraft && viewTargets.pluginQuestion) return { ...viewTargets.pluginQuestion, input: pluginQuestion.input, expanded, revealed: !revealPending,
				available: customViewReader.current?.().available ?? false, draft: pluginDraft };
			if (unreadablePlugin) return { type: "unavailable", ...(unavailableOccurrence ? { occurrence: unavailableOccurrence } : {}), expanded, revealed: !revealPending };
			if (pending) {
				const state = nativeViewReader.current?.();
				const target = state && state.question.id === pending.toolCallId ? viewTargets.answer(state.question) : undefined;
				return target && state ? { ...target, expanded, revealed: !revealPending, available: true, draft: { ...state.draft, readingThinking } }
					: { type: "unavailable", occurrence: { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool }, expanded, revealed: !revealPending };
			}
			if (pluginPractice && viewTargets.pluginProblem) return { ...viewTargets.pluginProblem, input: pluginPractice.snapshot.input, expanded,
				available: customViewReader.current?.().available ?? false, draft: pluginPractice.draft };
			if (practice && viewTargets.thinking) return { ...viewTargets.thinking, expanded, draft: { thinking: practiceViewReader.current?.() ?? "" } };
			return viewTargets.text;
		};
		viewReader.current = read;
		return () => { if (viewReader.current === read) viewReader.current = null; };
	});
	const unavailableViewKey = unavailableOccurrence ? pluginQuestionOccurrenceKey(unavailableOccurrence) : "";
	useLayoutEffect(() => { viewReader?.changed?.(); }, [viewReader, mode, expanded, revealPending, readingThinking, unavailableViewKey]);

	// The plan marginalia's flank width (owner, plan-placement round): from
	// the DOCK container's right edge to the block's right edge — the bare
	// diagram's canvas. Tracked LIVE by a ResizeObserver on the block
	// (owner, resize round): every geometry change — window resize, sidebar
	// toggle, scrollbar appearance, the box's own rewrap — reports the real
	// width instantly, so the fade floor never lags behind reality (the old
	// render-time measurement went stale during drag-resizes and the mount
	// decision popped late).
	const [blockW, setBlockW] = useState(0);
	// The root font size: the dock's rem geometry in px.
	const [rem, setRem] = useState(16);
	const [dockPadding, setDockPadding] = useState<number>();
	const blockWRef = useRef(0);
	// Part A of the same round (the resize mute): any block size change
	// stamps this — the fold machine ignores scroll events for a beat after,
	// because a resize/rewrap re-clamps scrollTop and emits PHANTOM scroll
	// events mid-transient (the box flickered to the bar and back).
	// Width changes stamp HERE (column resizes); height growth stamps at
	// the OFFER (see offer below) — the spacer growing is the phantom-scroll
	// source, not the field stretching. SHRINKS never stamp anywhere: the
	// fold's own morph shrinks the block and gives back the reserve, and
	// stamping that self-mutes the at-bottom re-expand — the box got stuck
	// collapsed (resize round).
	const geometryAtRef = useRef(0);
	useIsoLayoutEffect(() => {
		const block = blockRef.current, dock = dockRef.current;
		if (!block || !dock) return;
		const measure = () => {
			setRem(rootRem(block.ownerDocument));
			// Use the same padding the container query picked for the shell.
			const { paddingLeft, paddingRight } = getComputedStyle(dock);
			const padding = parseFloat(paddingLeft) + parseFloat(paddingRight);
			setDockPadding(Number.isFinite(padding) ? padding : undefined);
			const next = Math.round(block.offsetWidth);
			if (Math.abs(next - blockWRef.current) > 1) {
				blockWRef.current = next;
				setBlockW(next);
				geometryAtRef.current = Date.now();
			}
		};
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(block);
		// Padding can change the content box even if the outer width doesn't.
		ro.observe(dock);
		return () => ro.disconnect();
	}, []);

	// Native questions solve their own layout; a plugin editor can instead
	// offer one content-width hint. Neither path takes typing state as an input.
	const { appearance, activeTheme } = useAppearance();
	const adaptive = appearance.adaptiveQuestions && !!pending && !pluginQuestion && !unreadablePlugin;
	const { snapshot: plugins } = usePlugins();
	const questionSource = pluginQuestion && pluginDraft ? pluginQuestion : undefined;
	const problemSource = !questionSource && !unreadablePlugin && !pending ? pluginPractice?.snapshot : undefined;
	const questionRegistration = questionSource && plugins.questionRenderers?.find(entry => entry.pluginId === questionSource.pluginId && entry.renderer.id === questionSource.typeId && entry.renderer.supportedContractVersions.includes(questionSource.contractVersion));
	const problemRegistration = problemSource && plugins.problemRenderers?.find(entry => entry.pluginId === problemSource.pluginId && entry.renderer.id === problemSource.typeId && entry.renderer.supportedContractVersions.includes(problemSource.contractVersion));
	const pluginOccurrence = questionSource?.occurrence ?? (problemSource ? pluginPractice?.occurrence : undefined);
	const pluginWidthKey = pluginOccurrence ? pluginQuestionOccurrenceKey(pluginOccurrence) : undefined;
	// Reject the previous offer during render, even before its editor cleanup.
	// The registration object also identifies the live frontend activation.
	const widthOwner = useMemo(() => ({ chatId, mode, pluginWidthKey, questionRegistration, problemRegistration }), [chatId, mode, pluginWidthKey, questionRegistration, problemRegistration]);
	const [pluginWidth, setPluginWidth] = useState<{ owner: object; width: number } | null>(null);
	const reportPluginWidth = useCallback((width: number | undefined) => {
		setPluginWidth(previous => width === undefined
			? (previous?.owner === widthOwner ? null : previous)
			: { owner: widthOwner, width });
	}, [widthOwner]);
	const widthPreference = { adapt: appearance.adaptiveQuestions, report: reportPluginWidth };
	// Cap optional widening. A compact dock already fills the available
	// block, and its real padding determines the solver's content width.
	const containerMax = dockContainerMax(blockW, rem, appearance.transcriptMaxWidth);
	const fontKey = layoutFontKey(appearance, activeTheme);
	const geometry = questionCardGeometry(rem, dockPadding);
	const DOCK_W = geometry.container;
	const layoutRequest = useMemo(
		() => (adaptive && blockW > 0
			? { available: Math.max(containerMax - geometry.chrome, 0), base: geometry.base, floor: geometry.floor, key: fontKey }
			: null),
		[adaptive, blockW, containerMax, fontKey, geometry.chrome, geometry.base, geometry.floor],
	);
	const [questionLayout, setQuestionLayout] = useState<QuestionLayout | null>(null);
	const nativeW = adaptive && questionLayout ? questionLayout.width + geometry.chrome : 0;
	const pluginAvailableForWidth = questionSource ? pluginAvailable : problemSource && pluginPractice?.available;
	// Both plugin docks inset the plugin content with px-4, inside the outer
	// dock's own gutters and card borders. Cap extra widening, not the base.
	const pluginW = widthPreference.adapt && pluginAvailableForWidth && pluginWidth?.owner === widthOwner
		? Math.min(containerMax, pluginWidth.width + geometry.chrome + 2 * rem) : 0;
	const preferredW = Math.max(nativeW, pluginW);
	const adaptedW = expanded && !revealPending && preferredW > DOCK_W ? preferredW : null;
	const dockW = Math.min(adaptedW ?? DOCK_W, blockW || Infinity);
	const flankW = Math.round(blockW / 2 - dockW / 2 - 2 * MARGIN_GAP);
	const widthMorphRef = useRef<ReturnType<typeof createDockWidthMorph> | null>(null);
	if (!widthMorphRef.current) widthMorphRef.current = createDockWidthMorph();
	useIsoLayoutEffect(() => () => widthMorphRef.current?.dispose(), []);

	// While a question or problem owns the dock, its reserve only grows
	// (a practice send's fold may give it back once). On exit the composer
	// can give back the extra space, but not below the viewport's current
	// lower edge: that would clamp scrollTop up.
	const reserveRef = useRef(0);
	const previousOwner = useRef(ownsDock);
	const measuringExit = useRef(false);
	useIsoLayoutEffect(() => {
		measuringExit.current = previousOwner.current && !ownsDock;
		previousOwner.current = ownsDock;
	}, [ownsDock]);
	const offer = useCallback((blockH: number) => {
		const next = blockH + GRADIENT_H;
		const prev = reserveRef.current;
		if (!acceptsReserveOffer(next, prev, pendingRef.current, releaseReserveRef.current)) return;
		const scroll = measuringExit.current && next < prev ? scrollRef.current : null;
		const exitFloor = scroll && scroll.scrollTop > 0 ? Math.ceil(scroll.scrollTop + scroll.clientHeight) : undefined;
		measuringExit.current = false;
		if (next < prev) releaseReserveRef.current = false;
		// Stamp growth at the source, including child-only field resizes, so
		// stick-to-bottom's catch-up is not mistaken for the learner leaving.
		if (shouldStampGeometryMute(next, prev, pendingRef.current)) geometryAtRef.current = Date.now();
		reserveRef.current = next;
		onReserve(next, exitFloor);
	}, [onReserve, scrollRef]);

	// The overlay must not paint over the scroller's scrollbar (owner, scroll
	// round 2): the scroller reserves symmetric gutters (scrollbar-gutter:
	// stable both-edges). Inset both sides of the dock by that same width
	// to center it alongside the transcript, including on classic platforms.
	// Budget the whole solid dock, leaving only its question area flexible.
	// The hook measures natural, visible content before the morph/reserve
	// effect below. Short windows scroll the reading/question/answer body;
	// the stats/model toolbar remains outside that overflow viewport.
	const [sbInset, setSbInset] = useState(0);
	const reportScrollbarInset = useCallback((inset: number) => {
		setSbInset(inset);
		const scroller = scrollRef.current;
		const column = scroller?.querySelector<HTMLElement>("[data-session-find-root]");
		if (!scroller || !column) return;
		// If a cap leaves space outside the column, center in its padding
		// alone. Otherwise include the native allowance in the right margin.
		const margin = column.offsetWidth >= scroller.clientWidth ? inset : 0;
		column.style.setProperty("--lh-transcript-native-margin", `${margin}px`);
		column.toggleAttribute("data-native-margin", margin > 0);
	}, [scrollRef]);
	const stateKey = dockStateKey(mode, ownsDock, expanded);
	const heightMorphRef = useRef<ReturnType<typeof createDockMorph> | null>(null);
	if (!heightMorphRef.current) heightMorphRef.current = createDockMorph();
	const retargetOpening = useCallback(() => heightMorphRef.current?.retarget(stateKey), [stateKey]);
	useIsoLayoutEffect(() => () => heightMorphRef.current?.dispose(), []);
	// Mid-width-morph block heights are not settled; the morph's finish
	// offers the natural height instead (measureBlock below).
	const offerSettled = useCallback((blockH: number) => {
		if (!widthMorphRef.current?.animating()) offer(blockH);
	}, [offer]);
	useDockHeight({
		scrollRef, blockRef, viewportRef, bodyRef, shellRef, contentRef,
		// The two-column row replaces the question scroll area as the
		// height-variable region: reconnect the observers when it swaps.
		expanded, enabled: ownsDock, mode: `${mode}:${questionLayout?.kind ?? "default"}`, onScrollbarInset: reportScrollbarInset, onHeight: offerSettled,
		onLayout: retargetOpening,
	});

	// GROWTH MUTE (owner round, 2026-10-05 — the generation churn): during a
	// live turn the transcript content grows and stick-to-bottom chases it;
	// the transient distance-from-bottom used to read as the learner
	// leaving, folding the dock open↔bar ("disappear and appear again").
	// A ResizeObserver on the scroller's content stamps the SAME mute the
	// dock's own resizes use — growth frames can never fold. Shrinks stamp
	// nothing (the fold's own morph shrinks the reserve; muting that would
	// self-mute the at-bottom re-expand).
	const growthAtRef = useRef(0);
	useEffect(() => {
		const el = scrollRef.current;
		const content = el?.firstElementChild as HTMLElement | null | undefined;
		if (!el || !content) return;
		let prevH = content.getBoundingClientRect().height;
		const ro = new ResizeObserver(() => {
			const h = content.getBoundingClientRect().height;
			if (h > prevH + 0.5) growthAtRef.current = Date.now();
			prevH = Math.max(prevH, h);
		});
		ro.observe(content);
		return () => ro.disconnect();
	}, [scrollRef]);

	// Wheel over the dock must still scroll the transcript (owner, scroll
	// round 2): the overlay is a SIBLING of the scroller, so the browser's
	// native scroll chaining stops at the overlay (the old in-flow dock
	// chained for free). Internal scrollers — the question area, textarea
	// overflow, the model menus — keep native scrolling, including their
	// own edge chaining; only when nothing under the cursor can take the
	// delta do we forward it to the transcript.
	useEffect(() => {
		const root = blockRef.current;
		const el = scrollRef.current;
		if (!root || !el) return;
		const onWheel = (e: WheelEvent) => forwardDockWheel(e, root, el);
		root.addEventListener("wheel", onWheel, { passive: false });
		return () => root.removeEventListener("wheel", onWheel);
	}, [scrollRef]);

	// Explicit expand (bar click): the smooth scroll to the bottom takes
	// hundreds of ms, during which the position is still legitimately inside
	// the collapse zone — the machine would instantly re-collapse the dock
	// (open → snap shut → reopen at the bottom, the flicker). Suppress the
	// collapse branch until the reveal scroll settles or is interrupted.
	// (Flicker round, 2026-09-26: extracted — the probe arrival at the
	// bottom is the SAME motion class and needs the same cover; the owner's
	// phrasing: the arrival's open and its scroll-to-bottom "should be the
	// same kind of motion".)
	const expandIntentRef = useRef(false);
	const intentTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
	const suppressFoldDuringReveal = () => {
		expandIntentRef.current = true;
		clearTimeout(intentTimerRef.current);
		intentTimerRef.current = setTimeout(() => {
			expandIntentRef.current = false;
		}, 2000);
		return Promise.resolve(scrollToBottom()).finally(() => {
			clearTimeout(intentTimerRef.current);
			expandIntentRef.current = false;
		});
	};
	const expandAndReveal = () => {
		setRevealed(true); // the teach-check invitation was accepted (W5)
		setExpanded(true);
		void suppressFoldDuringReveal();
	};
	const expandAndRevealRef = useRef(expandAndReveal);
	expandAndRevealRef.current = expandAndReveal;
	// ENTER OPENS THE WAITING CHECK (owner, keyboard round 2026-10-06):
	// while a question waits with the dock CLOSED — behind its reveal
	// invitation or collapsed by scroll — Enter is never dead. Any live
	// dictation FINISHES FIRST (the flush lands in the reading-thinking
	// field, its live claim — the nothing-gets-lost law), then the check
	// opens. Typing surfaces, focused buttons, and keyboard-focused
	// transcript summaries and payloads keep their own Enter. The reading-thinking field
	// opens from inside; a mouse click on a transcript summary does not
	// take Enter away from the waiting check.
	useEffect(() => {
		if ((!pending && !pluginQuestion && !unreadablePlugin) || expanded) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key !== "Enter" || e.altKey || e.defaultPrevented) return;
		if (rightPanelOrigin(e.target) || pluginQuestionKeySuppressed(e) || composingQuestionKey(e)) return;
		if (!isInteractionScopeEligible(blockRef.current, controller)) return;
			if (e.shiftKey && !e.metaKey && !e.ctrlKey) return;
			const t = e.target as HTMLElement | null;
			if (t && (isTypingControl(t) || transcriptSummaryKeepsNativeEnter(t) || toolPayloadOwnsEnter(t))) return;
			e.preventDefault();
			void finishDictation().then(() => {
				expandAndRevealRef.current();
			}, () => {});
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [pending, pluginQuestion, unreadablePlugin, expanded, controller]);

	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		const onScroll = () => {
			if (!pendingRef.current) return;
			// Resize mute (owner, resize round): a geometry change re-clamps
			// scrollTop and the browser emits the clamp as a scroll event —
			// reading the transient position folded the box to the bar for a
			// flicker. Real scrolling resumes after the brief mute window.
			if (Date.now() - geometryAtRef.current < 400) return;
			// Growth mute (owner round, 2026-10-05): the transcript growing
			// under a live turn is not the learner leaving.
			if (Date.now() - growthAtRef.current < 400) return;
			const d = el.scrollHeight - el.clientHeight - el.scrollTop;
			if (expandedRef.current) {
				// INTENT-GATED FOLD (owner ruling, 2026-10-05): distance alone
				// folded on stick-to-bottom's catch-up transients; a real fold
				// needs the distance AND stick-to-bottom agreeing the learner
				// left the bottom.
				if (d > COLLAPSE_DIST && !expandIntentRef.current && !atBottomRef.current) setExpanded(false);
			} else if (foldHeldRef.current) {
				// A send's held fold: leaving the bottom releases it, so the next return reopens.
				if (d > COLLAPSE_DIST && !atBottomRef.current) applyFold("released");
			} else if (d < EXPAND_DIST) {
				// Teach checks stay collapsed until the learner opens them (W5): the
				// at-bottom auto-expand would pop the form over the teaching.
				if (requiresRevealRef.current && !revealedRef.current) return;
				setExpanded(true);
				void scrollToBottom();
			}
		};
		el.addEventListener("scroll", onScroll, { passive: true });
		return () => el.removeEventListener("scroll", onScroll);
	}, [scrollRef, scrollToBottom, applyFold]);

	// The settled block height (gradient excluded), offered to the spacer.
	// Only ever called with NATURAL heights — never the animated mid-morph
	// value (the iso effect's getAnimations guard wraps every call).
	const measureBlock = () => {
		const b = blockRef.current;
		if (b) offer(b.getBoundingClientRect().height);
	};

	// The opening variant of a session appears instantly — the fade/rise is
	// reserved for mid-session transitions.
	const initialModeRef = useRef(mode);

	// Height morph: animate the shell from its previous height to its new one
	// whenever the variant (chat ↔ question ↔ collapsed bar) changes. Typing
	// growth keeps the same stateKey and is NOT animated.
	// The fold's CONTENT fade (owner round, 2026-10-05): the shell height
	// morphs, but the bar↔form content used to hard-swap. A WAAPI fade/rise
	// on the toggle — no remount, so the question form's state survives.
	const prevExpandedForFadeRef = useRef(expanded);
	useIsoLayoutEffect(() => {
		if (prevExpandedForFadeRef.current === expanded) return;
		prevExpandedForFadeRef.current = expanded;
		const el = contentRef.current;
		if (!el) return;
		// 160ms at the Default style's 150ms --lh-duration; other styles scale it.
		const token = getComputedStyle(el).getPropertyValue("--lh-duration").trim();
		const tokenMs = token.endsWith("ms") ? parseFloat(token) : parseFloat(token) * 1000;
		el.animate(
			[{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "translateY(0)" }],
			{ duration: Number.isFinite(tokenMs) ? (160 * tokenMs) / 150 : 160, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
		);
	}, [expanded]);
	// The height-morph key (components/dock-state-key.ts): the expanded
	// term (the fold) belongs to EVERY docked variant — question AND
	// practice (owner fix, 2026-10-06). Typing growth keeps the key and
	// never animates; the fold/unfold morphs like teaching always has.
	useIsoLayoutEffect(() => {
		const el = shellRef.current;
		if (!el) return;
		// The private controller owns only this shell's height animation. Late
		// child layout can retarget an opening over its remaining original time;
		// closing and ordinary typing retain their existing behavior.
		heightMorphRef.current?.layout(el, stateKey, ownsDock && expanded, measureBlock);
	});
	// The width morph (adaptive question layout): AFTER the height morph has
	// measured its natural target at the final width; same duration/easing.
	useIsoLayoutEffect(() => {
		const el = dockRef.current;
		if (el) widthMorphRef.current?.layout(el, adaptedW ?? DOCK_W, measureBlock);
	});

	return (
		<div className="lh-chat-dock-overlay pointer-events-none absolute bottom-0" style={{ "--lh-dock-scrollbar-inset": `${sbInset}px` } as CSSProperties}>
			<div data-glass="edge" className={`h-24 ${dormant ? "invisible" : "bg-linear-to-t/oklch from-background via-background/85 to-transparent"}`} />
			<div data-glass="dock" ref={blockRef} className="relative bg-background pb-5" style={dormant ? { background: "var(--lh-code-well)" } : undefined}>
				<div ref={dockRef} data-dock-width={adaptedW ?? undefined} className={DOCK} style={adaptedW ? { maxWidth: adaptedW } : undefined}>
					<div ref={viewportRef} data-dock-viewport="" className="pointer-events-auto">
					<div ref={bodyRef}>
					{setupCta}
					{reconciliation === "failed" && <div role="alert" className="mb-2 rounded-2xl border bg-card px-4 py-3 text-sm">Could not sync the saved session. <Button type="button" variant="ghost" onClick={onRetrySync}>Retry syncing</Button></div>}
					{/* The queued-steer indicator (owner spec 2026-10-03): quiet
					    one-liners above the shell - right-aligned to where its corner
					    rounding starts, truncated, no background, no container. A
					    line dies when its card lands (visibleQueuedSteers). */}
					<QueuedSteersBody steers={queuedSteers} />
					{/* The reading-thinking field (owner 2026-10-03): mounted while a
					    teach-phase check waits — the same cue that collapses it. It
					    claims dictated speech until the learner reveals the check
					    (the dock reclaims then). Rides the check answer on submit. */}
					{(pending || pluginQuestion) && requiresReveal && (
						<ReadingThinkingField
							inputRef={readingInputRef}
							value={readingThinking}
							revision={readingThinkingRevision}
							onChange={onReadingThinking}
							onEscape={dictationCancel}
							onOpen={
								!expanded
									? () => {
											void finishDictation().then(() => {
												expandAndRevealRef.current();
											}, () => {});
										}
									: undefined
							}
							claim={revealPending}
						/>
					)}
					<div ref={shellRef} data-attachment-composer="" data-glass="panel" className="pointer-events-auto overflow-hidden rounded-2xl border bg-card shadow-lg">
						{preparationStatus}
						{/* Include descendant margins (notably practice thinking's
						    bottom margin) in the natural content measurement. */}
						<div
							ref={contentRef}
							key={mode}
							className={mode === initialModeRef.current ? "flow-root" : "flow-root dock-variant"}
						>
							{pluginQuestion && pluginDraft ? (
								<PluginQuestionDockContent viewReader={customViewReader} widthPreference={widthPreference} registration={questionRegistration} snapshot={pluginQuestion} chatId={chatId} draft={pluginDraft} expanded={expanded} reveal={revealPending} onExpand={expandAndReveal} ready={pluginReady} available={pluginAvailable} reconciliation={reconciliation} readingRef={readingInputRef} onMicAvailable={onPluginMicAvailable} send={onPluginSend} dismiss={onPluginDismiss} prepareSubmission={onPreparePluginQuestion} />
							) : unreadablePlugin ? (
								<div className="px-4 py-3">
									{reconciliation === "syncing" && <p role="status" className="text-sm text-muted-foreground">Preparing question…</p>}
									{reconciliation === "ready" && <><p role="status" className="text-sm text-muted-foreground">Question unavailable</p><Button type="button" variant="ghost" disabled={!pluginReady} onClick={() => { void finishDictation().then(onPluginDismiss, () => {}); }}>Dismiss question</Button></>}
								</div>
							) : pending?.tool === "widget_check" ? (
								<WidgetCheckDock
									key={pending.key}
									toolCallId={pending.toolCallId}
									input={pending.input}
									expanded={expanded}
									onExpand={expandAndReveal}
									onSubmit={onSubmitAnswer}
									onSkip={onSkipQuestion}
									compactionRunning={compactionRunning}
								/>
							) : pending ? (
								<QuestionDock
									viewReader={nativeViewReader}
									toolName={pending.tool as "quiz" | "probe" | "ask_user_question" | "explain" | "recall"}
									toolCallId={pending.toolCallId}
									input={pending.input as never}
									expanded={expanded}
									reveal={revealPending}
									phase={phase}
									onExpand={expandAndReveal}
									onSubmit={onSubmitAnswer}
									onPrepareSubmission={onPrepareBuiltin}
									imageDraft={answerImageDraft}
									hasPendingInput={onBuiltinPendingInput}
									preparing={preparing}
									initialDraft={initialQuestionDraft}
									onSaveDraft={onSaveQuestionDraft}
									workingRef={workingRef}
									onEscape={dictationCancel}
									dictationClaim={!revealPending}
									compactionRunning={compactionRunning}
									layoutRequest={layoutRequest}
									onLayout={setQuestionLayout}
								/>
							) : pluginPractice ? (
								<PluginProblemDockContent {...pluginPractice} viewReader={customViewReader} widthPreference={widthPreference} registration={problemRegistration} expanded={expanded} onExpand={() => { applyFold("released"); setExpanded(true); void suppressFoldDuringReveal(); }} />
							) : practice ? (
								<PracticeDock
									viewReader={practiceViewReader}
									problemCallId={practice.toolCallId}
									input={practice.input as { statement: string }}
									restoreAnswer={practiceWidgetAnswer}
									expanded={expanded}
									onExpand={() => {
										applyFold("released");
										setExpanded(true);
										void suppressFoldDuringReveal();
									}}
									onSubmit={onSubmitThinking}
									onPrepareSubmission={onPrepareThinking}
									hasPendingInput={pendingThinkingInput}
									preparing={preparing}
									onEscape={dictationCancel}
									compactionRunning={compactionRunning}
								/>
							) : (
								composer
							)}
						</div>
					</div>
					</div>
					</div>
					{/* The stats row: beneath the composer/question shell, not
					    flush to the screen bottom — static height, outside the
					    morphing shell so it never joins a height animation. */}
					{(!dormant || showDormantModelControl) && <StatsBar
						portalHostRef={statsPortalHostRef}
						turns={turns}
						contextTokens={contextTokens}
						cliContextWindow={cliContextWindow}
						pricing={pricing}
						dictationSlot={dictationSlot}
						chatId={chatId}
						dormant={dormant}
						onModelChange={onModelChange}
					/>}
					{/* The scroll-down disc (moved here from the Conversation,
					    owner refinement round 2026-09-24): anchored to the BLOCK's
					    top edge — above the composer shell AND the stats row, in
					    the gradient's transparent band — so it never overlaps
					    any dock element. Because the anchor is the block itself
					    (not the scroller's bottom), it rides every height change
					    LIVE: typing growth, a pending question expanding the
					    band, the 180ms fold morph. pointer-events-auto: the
					    overlay is none by default. The isAtBottom/scrollToBottom
					    context still reaches it — DockOverlay is a Conversation
					    child. */}
					<ConversationScrollButton className="pointer-events-auto bottom-full mb-2" />
				</div>
				{/* The plan marginalia (owner, plan-placement round): the bare
				    diagram in the band's right flank — boundaless, meet-fitted, part
				    of the lesson's page rather than a floating widget. Mounted only
				    while a question owns the band (its reserved height is the canvas);
				    folding the dock fades + blurs it out of existence, so reading
				    the transcript in full wipes the margin clean. Click → popup.
				    Width (owner, resize round): the box shrinks continuously with
				    the flank; below MARGIN_MIN_W it FADES (never pops away — no
				    mid-question unmount), and widening past the floor fades it
				    back in. Stop its left edge at right-4 when the flank runs
				    out, so the button and its hidden SVG probe stay in the log. */}
				{(pending || pluginQuestion) && plan && (
					<Hint label="Open the full plan" side="bottom">
<button
						type="button"
						data-testid="plan-marginalia"
						onClick={onOpenPlan}
						style={{ left: `min(50% + ${dockW / 2 + MARGIN_GAP}px, 100% - var(--spacing) * 4)` }}
						className={`absolute bottom-5 right-4 top-0 cursor-pointer transition-[filter,opacity] duration-(--lh-duration-300) ease-out ${
							expanded && flankW >= MARGIN_MIN_W
								? "pointer-events-auto opacity-100 blur-0"
								: "pointer-events-none opacity-0 blur-md"
						}`}
					>
						{plan}
					</button>
</Hint>
				)}
			</div>
		</div>
	);
}
