"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useChatSession } from "@/components/session";
import { usePlugins } from "./plugins";
import { useLearnerImageClipboard } from "./learner-image-clipboard";
import { usePageSurfaceBoundary } from "./plugin-surfaces";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { activeProblemOccurrenceOf, activeProblemOf, chatHasStarted, findPendingToolCall, firstSourceTextParts, malformedQuestionsOf, pendingQuestionOf, phaseTimeline, pluginQuestionOccurrenceKey, sideEntryPoints } from "@/src/core";
import type { LhMessage, PluginPageActionContext, SessionReference, SourceDocumentRef, WidgetRecord } from "@/src/core";
import { Conversation } from "@/components/ai-elements/conversation";
import { useEnterSubmits } from "@/components/enter-submits";
import { DictationBar } from "@/components/dictation";
import { SetupCta } from "./chat-setup-cta";
import { useModelSetup } from "@/components/setup-cta";
import { latestTree } from "@/components/plan-block";
import { PlanMarginalia, planExists } from "@/components/plan-window";
import { AbortTurnDialog } from "@/components/abort-turn-dialog";
import { NotesController } from "@/components/notes-state";
import { useGeneralSettings } from "@/components/settings/general-settings";
import { useAppearance } from "@/components/settings/appearance";
import { useStudyTracker } from "@/components/use-study-tracker";
import { SessionFind } from "@/components/session-find";
import { SessionMessageNavigation } from "@/components/session-navigation";
import { selectionActionsFor } from "@/components/selection-action-registry";
import { useSafeRouter } from "@/components/use-safe-router";
import { newestLearnerTurnFrom } from "./transcript-rows";
import { useArchivedChat } from "./use-archived-chat";
import { useChatTitle } from "./use-chat-title";
import { useChatOverlays } from "./use-chat-overlays";
import { useSubmissionRuntime, useSubmissionPreparers } from "./use-chat-submissions";
import { useRecordSync } from "./use-chat-record-sync";
import { useChatSideThread } from "./use-chat-side-thread";
import { useChatRewind } from "./use-chat-rewind";
import { useChatAbort } from "./use-chat-abort";
import { useChatDictation, useComposerFocusAfterDictation } from "./use-chat-dictation";
import { useChatCitations } from "./use-chat-citations";
import { usePluginSessionActions } from "./use-plugin-session-actions";
import { ChatTopBar, ArchivedBanner } from "./chat-top-bar";
import { makeSideEntryRenderer } from "./side-entry";
import { SideThreadPopoverView, ChatSurfaceOverlays } from "./chat-floating-views";
import { ChatProviders, ChatRightPanel, ComposerSlot } from "./chat-shell";
import { ChatTranscriptContent, TranscriptElementReporter } from "./chat-transcript-content";
import { DockOverlay } from "./dock-overlay";
import { dockPropsOf } from "./chat-dock-props";
import { useComposerDraft } from "./use-chat-composer-draft";
import { useReadingThinking } from "./use-reading-thinking";
import { useDisclosureShortcuts } from "./use-chat-shortcuts";
import { useRefusalRecovery } from "./chat-refusal";
import { questionRequiresReveal, usePluginDockState, useTurnInFlight } from "./use-chat-turn-state";
import { useOpeningPrompt } from "./use-chat-opening-prompt";
import { useChatSending } from "./use-chat-sending";

export { ChatActionsContext } from "./chat-actions-context";
export { parseModelsRefusal, parseProviderKeyRefusal, retryFailedResponse } from "./chat-refusal";
export { initialPromptOwed } from "./use-chat-opening-prompt";
export { PendingTurnIndicator } from "./chat-transcript-tail";
export { escAbortTarget, type EscAbortTarget } from "./use-chat-abort";
export { DockOverlay, acceptsReserveOffer, probeArrivalExpanded, revealArrival, shouldStampGeometryMute } from "./dock-overlay";

const isPracticeSubmission = (m: { role: string; customType?: string }) => m.role === "custom" && (m.customType === "practice-thinking" || m.customType === "plugin-problem-submission");

/**
 * The teaching session. All chat state lives in useChatSession; the server persists the
 * canonical transcript after every turn.
 *
 * The bottom blob is ONE persistent shell whose contents swap (chat composer ↔ question dock ↔
 * collapsed bar). The shell overlays the scroller — never covering the scrollbar — and
 * DockOverlay animates its height on variant changes.
 */
export function Chat({
	chatId,
	title,
	initialMessages,
	initialError,
	initialPrompt,
	initiallyInFlight,
	initiallyCompacting = false,
	initialConfigured = false,
	kind = "teach",
	isArchived: initialIsArchived = false,
	initialNotes = "",
	initialReferences = [],
	sourceDocuments,
	initialWidgets,
}: {
	chatId: string;
	title: string;
	initialMessages: LhMessage[];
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
	initialNotes?: string;
	initialReferences?: SessionReference[];
	sourceDocuments?: readonly SourceDocumentRef[];
}) {
	const router = useSafeRouter();
	const { notes: notesEnabled } = useGeneralSettings();
	const { isArchived, restoring, restoreArchivedChat } = useArchivedChat(chatId, initialIsArchived, router);
	const [notes] = useState(() => new NotesController(chatId, initialNotes));
	// THE SESSION HOOK: the app-owned replacement for useChat + the AI-SDK transport. The record is
	// native history; the VIEW is derived client-side (core/view.ts projectView); sends are ONE
	// explicit input event each, and the turn stream is the VERBATIM AgentEvent passthrough.
	const session = useChatSession({ chatId, initialMessages, initialError, initiallyInFlight });
	const { canonicalMessages, nativeMessages, messages, reconciliation, status, error, send, steerQueue } = session;
	useStudyTracker(chatId, !isArchived && chatHasStarted(nativeMessages));

	const controller = useOptionalInteractionLayers();
	const sessionFindScopeRef = useRef<HTMLDivElement | null>(null);
	const pageFrameRef = useRef<HTMLDivElement>(null);
	const rightPanelRef = useRef<HTMLElement>(null);
	const pathname = usePathname();
	const panelContextReader = useRef<(() => Extract<PluginPageActionContext, { surface: "session" }> | undefined) | undefined>(undefined);
	const surfaceTarget = usePageSurfaceBoundary({ active: pathname === `/chat/${encodeURIComponent(chatId)}`, viewKey: chatId, bodyRef: sessionFindScopeRef, frameRef: pageFrameRef, panelRef: rightPanelRef,
		panelView: ["session", chatId], readSessionPanel: () => panelContextReader.current?.() });
	const { manager: pluginManager, snapshot: pluginSnapshot } = usePlugins();
	const runtime = useSubmissionRuntime({ chatId, kind, surfaceTarget, pluginManager, nativeMessages });
	const { submissionRunner, submissionModel, submissionMounted, submissionLive, textTarget, preparationError, setPreparationError } = runtime;
	const scrollContextRef = useRef<import("use-stick-to-bottom").StickToBottomContext | null>(null);
	const sourceTextParts = useMemo(() => firstSourceTextParts(messages), [messages]);
	const [chatWidgets] = useState(() => ({ chatId, records: new Map(Object.entries(initialWidgets ?? {})) }));
	const sideEntries = useMemo(() => sideEntryPoints(nativeMessages, messages), [nativeMessages, messages]);
	const { turnInFlight, setTurnInFlight, attachToRunningTurn, localStream } = useTurnInFlight({
		initiallyInFlight, initialMessages, status, resumeStream: session.resumeStream, continueIfOwed: session.continueIfOwed,
	});
	const titleState = useChatTitle({ chatId, title, controller, sessionFindScopeRef });
	const { pendingPlugin, unreadablePlugin, pluginOwnsDock, pluginMicAvailable, setPluginMicAvailable } = usePluginDockState({ canonicalMessages, status, reconcile: session.reconcile });

	const pending = findPendingToolCall(messages, pendingQuestionOf(nativeMessages));
	// The abort handler reads the pending question from a ref (its window listener is mount-scoped).
	const pendingRef = useRef(pending);
	pendingRef.current = pending;
	// THE ACTIVE PRACTICE PROBLEM: the same dock-ownership rule as a pending question, computed
	// from the NATIVE record (the fold is the gate the tools themselves read).
	const activeProblem = activeProblemOf(nativeMessages);
	const activeProblemOccurrence = activeProblemOccurrenceOf(nativeMessages);
	const activeProblemRef = useRef(activeProblem);
	activeProblemRef.current = activeProblem;
	const practiceSubmissions = useMemo(() => nativeMessages.filter(isPracticeSubmission).length, [nativeMessages]);
	const busy = localStream || turnInFlight || reconciliation !== "ready";
	const busyRef = useRef(busy);
	busyRef.current = busy;

	const requiresReveal = questionRequiresReveal(pendingPlugin, pending, messages);
	const { expandByDefault } = useAppearance().appearance;
	useDisclosureShortcuts({ controller, scopeRef: sessionFindScopeRef, expandByDefault });
	const pendingQuestionId = pendingPlugin ? pluginQuestionOccurrenceKey(pendingPlugin.occurrence) : pending?.key ?? null;
	const reading = useReadingThinking({ pendingPlugin, pendingQuestionId, questionDraft: session.questionDraft, pluginQuestionDraft: session.pluginQuestionDraft });
	// The phase at every message (one linear fold): dotted dividers in the transcript, the header chip.
	const phases = useMemo(() => phaseTimeline(messages), [messages]);

	const { textRef, composerEditRevision, composerDraftRevision, applyText, recordComposerText } = useComposerDraft(chatId);
	// Saved slot completeness is live, but the session's selected route comes from its own
	// ordinary model control, never today's Strong pin.
	const { catalog, configured, zeroKeys } = useModelSetup(initialConfigured);
	const [selectedModel, setSelectedModel] = useState<string | undefined>();
	const recordSelectedModel = useCallback((model: string | undefined) => { submissionModel.observe(model); setSelectedModel(model); }, [submissionModel]);
	const overlays = useChatOverlays();
	const { setupOpen, setSetupOpen, planOpen, setPlanOpen, setMermaidFocus, setFigureFocus } = overlays;
	/** The last explicitly-sent draft: the refusal flow restores it into the composer, where it
	 *  waits for the learner to re-send (Save never auto-sends, owner 2026-10-09). */
	const draftRef = useRef<string | null>(null);
	const openingDraftRef = useRef<string | null>(null);
	// Native composer attachments stay with the in-memory draft, even when a question temporarily
	// replaces the composer. Opening handoff is text-only.
	const composerClipboard = useLearnerImageClipboard(openingDraftRef.current === null);
	// Compaction (owner round 14): the RUNNING state — the send paths, canSend, and the docks gate on it.
	const [compacting, setCompacting] = useState(initiallyCompacting);
	const preparers = useSubmissionPreparers({
		chatId, kind, surfaceTarget, nativeMessages, runtime: { runSubmission: runtime.runSubmission, textTarget, submissionLive },
		pending, pendingPlugin, pluginOwnsDock, activeProblem, activeProblemOccurrence, requiresReveal, compacting,
		busyRef, pendingRef, activeProblemRef, readingThinkingRef: reading.readingThinkingRef, textRef, composerEditRevision, draftRef, applyText,
		saveQuestionDraft: session.saveQuestionDraft, send, steer: session.steer, zeroKeys, catalog, selectedModel, setSetupOpen,
	});
	const { prepareText } = preparers;
	const { openingError, deliverOpeningPrompt } = useOpeningPrompt({
		chatId, initialPrompt, initialMessages, initiallyInFlight, surfaceTarget, submissionMounted, submissionLive,
		hasConfirmedConversation: session.hasConfirmedConversation, openingDraftRef, draftRef, textRef, applyText, prepareText,
	});
	useRefusalRecovery({ error, chatId, readRecord: session.readRecord, clearError: session.clearError, draftRef, textRef, applyText, catalog, setSetupOpen });
	const { cycleChatFields, recording, dictation, composerInputRef } = useChatDictation({ pluginOwnsDock, pluginMicAvailable, applyText, textRef });

	const citations = useChatCitations({ chatId, router, cycleChatFields, composerInputRef, scrollContextRef });
	const side = useChatSideThread({
		chatId, nativeMessages, canonicalMessages, busy, status, pendingPlugin, pluginQuestionDraft: session.pluginQuestionDraft, activeProblem, pluginProblemDraft: session.pluginProblemDraft,
		surfaceTarget, controller, recording, sessionFindScopeRef, pendingRef,
	});
	const { sideThread, workingRef, closeSideThread, sideActions } = side;
	const cutLocked = busy || compacting || submissionRunner.occupied;
	const rewind = useChatRewind({
		chatId, router, nativeMessages, canonicalMessages, rewind: session.rewind, send, sideThread, closeSideThread,
		draftRef, textRef, applyText, submissionMounted, composerInputRef, setPreparationError,
	});
	const renderSideEntry = makeSideEntryRenderer({ side, isArchived, branchDisabled: cutLocked || rewind.branching, branchFrom: rewind.branchFrom });
	const selectionActions = useMemo(() => selectionActionsFor([citations.citeAction, ...sideActions], pluginSnapshot.plugins, pluginManager, {
		sessionId: chatId, kind: kind === "practice" ? "practice" : "teaching", surfaceTarget,
	}), [citations.citeAction, sideActions, pluginSnapshot.plugins, pluginManager, chatId, kind, surfaceTarget]);
	useComposerFocusAfterDictation({ dictationActive: dictation.active, composerInputRef, controller });

	const sending = useChatSending({
		kind, status, busy, compacting, pluginOwnsDock, isArchived, reconciliation, hasPending: !!pending, hasActiveProblem: !!activeProblem, nativeMessages,
		occupied: submissionRunner.occupied, submissionLive, submissionRunner, textTarget, thinkingTarget: preparers.thinkingTarget, pluginManager, send, draftRef, openingDraftRef, textRef,
		composerClipboard, prepareText, prepareTextRef: preparers.prepareTextRef, deliverOpeningPrompt, controller, scopeRef: sessionFindScopeRef,
	});
	// ENTER FROM ANYWHERE (keyboard-first): the practice move-on must not require composer focus.
	// sendNext self-guards on nextReady, so the listener is inert outside the pause.
	useEnterSubmits(sending.sendNext, sessionFindScopeRef);

	// Real plan presence — gates the marginalia's clickable flank (a JSX element is always truthy).
	const hasPlan = useMemo(() => planExists(messages), [messages]);
	// The coverage ring's refresh chain: bumped at turn settle, when this session's uncovered mass changes.
	const [coverageTick, setCoverageTick] = useState(0);
	// The session's live plan (drives the top-bar chip; the marginalia derives its own from the same transcript).
	const planTree = useMemo(() => latestTree(messages), [messages]);
	const { syncFromServer, jobs, turns, pricing, localStreamRef } = useRecordSync({
		chatId, status, localStream, turnInFlight, setTurnInFlight, attachToRunningTurn, setCompacting, setCoverageTick,
		readRecord: session.readRecord, readStats: session.readStats, continueIfOwed: session.continueIfOwed, clearError: session.clearError, setReattachSettled: session.setReattachSettled,
	});
	const { abortAsk, abortInFlightTurn, closeAbortAsk, confirmAbort, dismissPending } = useChatAbort({
		chatId, controller, sessionFindScopeRef, rightPanelRef, localStreamRef, stop: session.stop, canonicalMessages, reconciliation,
		dismissPluginQuestion: session.dismissPluginQuestion, dismissQuestion: session.dismissQuestion, dismissProblem: session.dismissProblem, pendingRef, activeProblemRef, busyRef, side, overlays,
		readingThinkingRef: reading.readingThinkingRef, clearReadingThinking: reading.clearReadingThinking,
	});
	// The dock's reserved tail height (DockOverlay reports it; the spacer at the end of the
	// transcript renders it — two parents). 208 ≈ gradient(96) + composer block(~112): the SSR
	// guess; the first layout effect replaces it with the measured truth before paint.
	const [dockReserve, setDockReserve] = useState(208);
	const { actionContext, captureActionContext } = usePluginSessionActions({
		chatId, kind, surfaceTarget, titleText: titleState.titleText, pendingPlugin, unreadablePlugin, pending, activeProblemOccurrence,
		runtime: { textTarget, inputViewReader: runtime.inputViewReader, submissionMounted, submissionLive },
		nativeMessages, messages, status, reconciliation, busy, compacting, phases, contextTokens: session.contextTokens, steerQueue, textRef, panelContextReader,
	});

	const composer = (
		<ComposerSlot
			composer={{
				busy, value: textRef.current, pendingInput: sending.pendingTextInput, revision: composerDraftRevision, onChange: recordComposerText,
				inputRef: composerInputRef, onSend: sending.onSend, onStop: abortInFlightTurn, sendAllowed: sending.sendAllowed, onNext: sending.sendNext,
			}}
			clipboard={openingDraftRef.current === null ? composerClipboard : undefined}
			dictation={dictation}
			nextReady={sending.nextReady}
		/>
	);
	const dockProps = dockPropsOf({
		chatId, session, phases, preparers, runtime, surfaceTarget, reading, pluginManager, pending, pendingPlugin, unreadablePlugin, activeProblem, activeProblemOccurrence,
		requiresReveal, busy, compacting, replyRunning: localStream || turnInFlight, pendingThinkingInput: sending.pendingThinkingInput, practiceSubmissions, hasPlan,
		workingRef, turns, pricing, plan: hasPlan ? <PlanMarginalia messages={messages} /> : undefined, statsPortalHostRef: sessionFindScopeRef, dismissPending,
		onReserve: setDockReserve, onModelChange: recordSelectedModel, onPluginMicAvailable: setPluginMicAvailable, onOpenPlan: () => setPlanOpen(true),
		dictationCancel: dictation.cancel, dictationSlot: <DictationBar dictation={dictation} disabled={pluginOwnsDock && !pluginMicAvailable} />,
		setupCta: <SetupCta zeroKeys={zeroKeys} configured={configured} onOpen={() => setSetupOpen(true)} />, composer,
	});

	return (
		<ChatProviders
			notes={notes}
			actions={{ chatId, syncFromServer, sendText: (text) => { void prepareText(text); }, openSetup: () => setSetupOpen(true) }}
			widgets={chatWidgets}
			mermaid={{ openMermaid: setMermaidFocus, openFigure: (svg, inverted) => setFigureFocus({ svg, inverted }), openImage: (image) => setFigureFocus({ image }) }}
			jobs={jobs}
			citations={citations.citationActions}
			setupOpen={setupOpen}
			onSetupClose={() => setSetupOpen(false)}
		>
			{/* The session surface: the transcript column (header + scroller) and the plan-tree panel as
			    full-height SIBLINGS. data-session-surface scopes the session's reading rules (globals.css). */}
			<div ref={pageFrameRef} data-page-frame="" data-session-surface="" className="flex h-dvh min-w-0">
				<div className="flex min-w-0 flex-1 flex-col">
					{/* The top bar is its own block in flow above the scroller on the plain page
					    background. h-15 (60px) is an ALIGNMENT: it equals the sidebar's wordmark band,
					    so the header's border-b continues that band's bottom edge as one line. */}
					<ChatTopBar
						chatId={chatId} kind={kind} surfaceTarget={surfaceTarget} controller={controller} titleState={titleState} planTree={planTree}
						planOpen={planOpen} setPlanOpen={setPlanOpen} coverageTick={coverageTick} phases={phases} sourceDocuments={sourceDocuments}
						initialReferences={initialReferences} isArchived={isArchived} notesEnabled={notesEnabled} actionContext={actionContext}
						captureActionContext={captureActionContext} refreshPluginActions={runtime.refreshPluginActions}
					/>
					{isArchived && <ArchivedBanner restoring={restoring} onRestore={() => void restoreArchivedChat()} />}

					<SessionFind scopeRef={sessionFindScopeRef} scrollContextRef={scrollContextRef} />
					<div ref={sessionFindScopeRef} data-page-main-body="" className="relative flex min-h-0 flex-1">
						<Conversation className="h-full min-w-0 flex-1" initial="instant" contextRef={scrollContextRef}>
							<SessionMessageNavigation />
							<TranscriptElementReporter onElement={citations.setTranscriptElement} />
							<ChatTranscriptContent
								messagesProps={{
									chatId, messages, nativeMessages, phases, newestTurnFrom: newestLearnerTurnFrom(messages),
									sideEntries, sourceTextParts, activeMarkdownPartId: session.activeMarkdownPartId,
									pendingPluginQuestionId: pendingPlugin?.questionId, pending, malformedQuestions: malformedQuestionsOf(nativeMessages), busy, compacting, cutLocked,
									renderSideEntry, setPlanOpen,
								}}
								tail={{
									compacting, status, turnInFlight, openingError, error, retryable: sending.retryable,
									hasAlternativeModel: (catalog?.models.length ?? 0) > 1, onRetry: sending.retryFailedTurn,
								}}
								kind={kind}
								isArchived={isArchived}
								rewind={rewind}
								dockReserve={dockReserve}
								onRetryQuestion={(malformed) => {
									draftRef.current = null;
									void send({ type: "retry-question", messageId: malformed.messageId, contentIndex: malformed.contentIndex, toolCallId: malformed.toolCallId });
								}}
							/>
							{/* The dock: an overlay sibling of the scroller (the use-stick-to-bottom pattern). */}
							<DockOverlay {...dockProps} />
						</Conversation>

						<SideThreadPopoverView chatId={chatId} side={side} composerInputRef={composerInputRef} />

						<ChatSurfaceOverlays surfaceTarget={surfaceTarget} overlays={overlays} messages={messages} citations={citations}
							selectionActions={selectionActions} composerInputRef={composerInputRef} onSend={sending.onSend} />
						<AbortTurnDialog mode={abortAsk} onClose={closeAbortAsk} onConfirm={confirmAbort} busy={busy} />
					</div>
				</div>
				<ChatRightPanel chatId={chatId} side={side} surfaceTarget={surfaceTarget} regionRef={rightPanelRef} notesEnabled={notesEnabled} />
			</div>
		</ChatProviders>
	);
}
