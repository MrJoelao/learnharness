import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { findSurfaceBoundary } from "./plugin-surface-targets";
import { NATIVE_SIDE_PANEL, NATIVE_SIDE_PANEL_IDENTITY } from "./right-panel-state";
import { joinDictation, useDictation } from "@/components/dictation";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { sideSegmentId, kbdEventForAction as kbdEventForChat } from "@/src/core";
import { pendingPluginQuestionOf } from "@/src/core";
import { createSideQuestionActions } from "@/components/side-thread";
import { useSideThread, type SideThreadOpenArgs } from "@/components/use-side-thread";
import { useNativeFloatingSideThread } from "./native-floating-side-thread";
import { activeProblemOf, pendingQuestionOf } from "@/src/core";
import type { useChatSession } from "@/components/session";
import type { usePageSurfaceBoundary } from "./plugin-surfaces";
import type { useOptionalInteractionLayers } from "./interaction-layers";

type Session = ReturnType<typeof useChatSession>;

/** The side conversation glue: dock/float/close navigation, dictation routing and the question-thread shortcut. */
export function useChatSideThread({
	chatId, nativeMessages, canonicalMessages, busy, status, pendingPlugin, pluginQuestionDraft, activeProblem, pluginProblemDraft,
	surfaceTarget, controller, recording, sessionFindScopeRef, pendingRef,
}: {
	chatId: string;
	nativeMessages: Session["nativeMessages"];
	canonicalMessages: Session["canonicalMessages"];
	busy: boolean;
	status: Session["status"];
	pendingPlugin: ReturnType<typeof pendingPluginQuestionOf>;
	pluginQuestionDraft: Session["pluginQuestionDraft"];
	activeProblem: ReturnType<typeof activeProblemOf>;
	pluginProblemDraft: Session["pluginProblemDraft"];
	surfaceTarget: ReturnType<typeof usePageSurfaceBoundary>;
	controller: ReturnType<typeof useOptionalInteractionLayers>;
	recording: ReturnType<typeof useDictation>;
	sessionFindScopeRef: React.RefObject<HTMLDivElement | null>;
	pendingRef: React.RefObject<ReturnType<typeof pendingQuestionOf>>;
}) {
	// One durable companion per explanation/check, in teaching AND practice.
	// Main requests append new raw exchanges from every thread; closing only hides the UI.
	const workingRef = useRef("");
	const sideThread = useSideThread(chatId, nativeMessages, () => {
		// Plugin editors own opaque answer/submission values. Only host Thinking
		// is safe helper context; read its live draft without introspecting the renderer.
		if (pendingPlugin) return pendingPlugin.showThinking ? pluginQuestionDraft(pendingPlugin).thinking : "";
		if (activeProblem?.pluginProblem) return pluginProblemDraft(activeProblem.pluginProblem).thinking;
		return workingRef.current;
	}, { canonicalMessages, historyReady: !busy && (status === "ready" || status === "error") });
	const sideNavigation = useRef(0);
	const { finishFor, active: recordingActive, destinationId: recordingDestination } = recording;
	const { state: sideState, expand: expandSide, restorePanel: restoreSidePanel, leave: leaveSideView } = sideThread;
	const { cancelFloatingRestore, openSideThreadView, floatSideThreadView, closeSideThreadView, popoverProps } = useNativeFloatingSideThread(surfaceTarget, sideThread);
	const sideThreadId = sideState?.threadId;
	const sideMode = sideState?.mode;
	useLayoutEffect(() => {
		const boundary = findSurfaceBoundary(surfaceTarget);
		const panel = boundary?.rightPanel;
		if (!boundary || !panel) return;
		const generation = {};
		const sync = () => {
			if (boundary.signal.aborted || !panel.isLayoutReady()) return;
			const intent = panel.getLayout().entries.find(entry => entry.id[0] === NATIVE_SIDE_PANEL);
			if (!intent?.nativeThread) return;
			panel.requestRemembered(intent, generation, opening => {
				void restoreSidePanel(intent.nativeThread!, opening.signal).then(result => {
					if (result === "missing") opening.dispose();
					else if (result === "failed" || result === "expired") opening.fail();
				});
			}, boundary.signal);
		};
		const unsubscribe = panel.subscribe(sync);
		const expire = () => { sideNavigation.current++; leaveSideView(); };
		boundary.signal.addEventListener("abort", expire, { once: true });
		sync();
		return () => { unsubscribe(); boundary.signal.removeEventListener("abort", expire); if (!boundary.signal.aborted) expire(); };
	}, [surfaceTarget, restoreSidePanel, leaveSideView]);
	const closeSideThread = useCallback(() => {
		const id = sideThreadId;
		if (!id) return;
		const navigation = ++sideNavigation.current;
		const docked = sideMode === "panel";
		void finishFor(`side:${id}`).then(() => {
			if (navigation !== sideNavigation.current) return;
			if (docked) findSurfaceBoundary(surfaceTarget)?.rightPanel?.forgetIntent(NATIVE_SIDE_PANEL_IDENTITY);
			closeSideThreadView(id);
		}, () => {}); // Keep the companion and its dictation error visible.
	}, [finishFor, sideThreadId, sideMode, closeSideThreadView, surfaceTarget]);
	const expandSideThread = () => { sideNavigation.current++; expandSide(); };
	const floatSideThread = () => { sideNavigation.current++; floatSideThreadView(); };
	const revealDockedSideThread = useCallback(() => {
		const panel = findSurfaceBoundary(surfaceTarget)?.rightPanel;
		if (!panel || (panel.getSnapshot().active === NATIVE_SIDE_PANEL && panel.getSnapshot().visible) || !panel.getSnapshot().entries.some(entry => entry.id === NATIVE_SIDE_PANEL)) return false;
		panel.select(NATIVE_SIDE_PANEL);
		const input = panel.region.querySelector<HTMLElement>('[data-testid="side-thread-input"]');
		if (isInteractionScopeEligible(input, controller)) input?.focus({ preventScroll: true });
		return true;
	}, [surfaceTarget, controller]);
	const openSideThread = useCallback((args: SideThreadOpenArgs) => {
		revealDockedSideThread();
		const navigation = ++sideNavigation.current;
		cancelFloatingRestore();
		const current = sideState;
		// An explicit floating opening supersedes a still-pending restored dock.
		// Never let its delayed read retarget the newly chosen conversation.
		if (current?.mode !== "panel") findSurfaceBoundary(surfaceTarget)?.rightPanel?.forgetIntent(NATIVE_SIDE_PANEL_IDENTITY);
		const source = args.sourceMessageId ?? args.passage?.sourceMessageId ?? (args.questionCallId ? nativeMessages.find((message) => message.role === "assistant" &&
			message.content.some((block) => block.type === "toolCall" && block.id === args.questionCallId))?.id : undefined);
		if (current && current.segmentId !== sideSegmentId(nativeMessages, source) && recordingActive && recordingDestination === `side:${current.threadId}`) {
			void finishFor(`side:${current.threadId}`).then(() => {
				if (navigation === sideNavigation.current) openSideThreadView(args);
			}, () => {});
		} else openSideThreadView(args);
	}, [nativeMessages, recordingActive, recordingDestination, finishFor, openSideThreadView, sideState, revealDockedSideThread, cancelFloatingRestore, surfaceTarget]);
	const goToCurrentSideStep = sideThread.state && sideThread.currentSegmentId && sideThread.state.segmentId !== sideThread.currentSegmentId
		? () => openSideThread({ sourceMessageId: sideThread.currentSegmentId!, anchor: sideThread.state!.anchor }) : undefined;
	const sideDictationFor = (id: string) => {
		const destinationId = `side:${id}`;
		const owns = recording.destinationId === destinationId;
		return { phase: owns ? recording.phase : "idle" as const, active: owns && recording.active,
			blocked: !owns && recording.active, error: owns ? recording.error : null, levelRef: recording.levelRef,
			toggle: () => recording.toggleFor({ id: destinationId, append: (text) => sideThread.saveDraft(id, joinDictation(sideThread.draftFor(id), text), true) }),
			finish: () => recording.finishFor(destinationId) };
	};
	const sideThreadStateRef = useRef(sideThread.state);
	sideThreadStateRef.current = sideThread.state;
	const closeSideThreadRef = useRef(closeSideThread);
	closeSideThreadRef.current = closeSideThread;
	const toggleQuestionThread = useCallback(() => {
		if (!isInteractionScopeEligible(sessionFindScopeRef.current, controller)) return;
		if (revealDockedSideThread()) return;
		if (sideThreadStateRef.current) closeSideThreadRef.current();
		else openSideThread({ anchor: { kind: "composer" }, questionCallId: pendingRef.current?.toolCallId });
	}, [controller, openSideThread, revealDockedSideThread, sessionFindScopeRef, pendingRef]);
	useEffect(() => {
		window.addEventListener(kbdEventForChat("toggle-question-thread"), toggleQuestionThread);
		return () => window.removeEventListener(kbdEventForChat("toggle-question-thread"), toggleQuestionThread);
	}, [toggleQuestionThread]);
	// Advancing the lesson does not close or disable an old conversation.
	const sideActions = useMemo(() => createSideQuestionActions({ open: openSideThread }), [openSideThread]);
	return { sideThread, workingRef, closeSideThread, expandSideThread, floatSideThread, openSideThread, goToCurrentSideStep, sideDictationFor, sideThreadStateRef, closeSideThreadRef, sideActions, popoverProps };
}
