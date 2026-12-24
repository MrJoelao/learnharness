import { useCallback, useEffect, useRef, useState } from "react";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { type AbortMode } from "@/components/abort-turn-dialog";
import { capturePluginQuestionDismissal, confirmPluginQuestionDismissal, type PluginQuestionDismissalTarget } from "./plugin-question-dismissal";
import { activeProblemOf, pendingQuestionOf, dismissedAnswer, toolQuestionKind } from "@/src/core";
import type { useChatSession } from "@/components/session";
import type { useOptionalInteractionLayers } from "./interaction-layers";
import type { useChatOverlays } from "./use-chat-overlays";
import type { useChatSideThread } from "./use-chat-side-thread";

type Session = ReturnType<typeof useChatSession>;

/** The layered-Esc ruling (owner, 2026-10-04): an open overlay claims Esc —
 *  closing itself — before the abort chain may open its confirm. A mermaid
 *  focus, the plan popup, or the setup dialog over a pending question must
 *  close the OVERLAY, never dismiss the question underneath. Priority is
 *  stacking order: the abort confirm (topmost, claims via its own dialog),
 *  then the session overlays (mermaid paints above plan — later in DOM),
 *  then setup (self-closing — the gate only must not fire), then the
 *  2026-10-02 abort chain proper (question before turn). */
export type EscAbortTarget = "side-thread" | "mermaid" | "plan" | "setup" | "question" | "problem" | "turn" | null;
export function escAbortTarget(s: {
	abortAsk: boolean;
	/** An open side thread (#16, F11): Esc closes (and commits) it before
	 *  anything else on the ladder. */
	sideThread?: boolean;
	mermaidFocus: boolean;
	planOpen: boolean;
	setupOpen: boolean;
	pending: boolean;
	/** An active practice problem (practice sessions, 2026-10-04): Esc
	 *  opens the discard confirm — below a pending question (the two
	 *  never coexist, but the layering stays strict), above the turn
	 *  abort (a live turn can be running BEHIND an idle problem only in
	 *  teaching sessions — practice problems end their pose turns). */
	problem: boolean;
	busy: boolean;
}): EscAbortTarget {
	if (s.abortAsk) return null; // the popup's own Esc — claimed by the dialog
	if (s.sideThread) return "side-thread";
	if (s.mermaidFocus) return "mermaid";
	if (s.planOpen) return "plan";
	if (s.setupOpen) return "setup";
	if (s.pending) return "question";
	if (s.problem) return "problem";
	if (s.busy) return "turn";
	return null;
}

/** The Esc abort chain and its confirm dialog state: overlays claim Esc first, then question, problem, turn. */
export function useChatAbort({
	chatId, controller, sessionFindScopeRef, rightPanelRef, localStreamRef, stop, canonicalMessages, reconciliation,
	dismissPluginQuestion, dismissQuestion, dismissProblem, pendingRef, activeProblemRef, busyRef, side, overlays, plan,
	readingThinkingRef, clearReadingThinking,
}: {
	chatId: string;
	controller: ReturnType<typeof useOptionalInteractionLayers>;
	sessionFindScopeRef: React.RefObject<HTMLDivElement | null>;
	rightPanelRef: React.RefObject<HTMLElement | null>;
	localStreamRef: React.RefObject<boolean>;
	stop: Session["stop"];
	canonicalMessages: Session["canonicalMessages"];
	reconciliation: Session["reconciliation"];
	dismissPluginQuestion: Session["dismissPluginQuestion"];
	dismissQuestion: Session["dismissQuestion"];
	dismissProblem: Session["dismissProblem"];
	pendingRef: React.RefObject<ReturnType<typeof pendingQuestionOf>>;
	activeProblemRef: React.RefObject<ReturnType<typeof activeProblemOf>>;
	busyRef: React.RefObject<boolean>;
	side: Pick<ReturnType<typeof useChatSideThread>, "sideThreadStateRef" | "closeSideThreadRef">;
	overlays: Pick<ReturnType<typeof useChatOverlays>, "mermaidFocusRef" | "figureFocusRef" | "setupOpenRef" | "setMermaidFocus">;
	/** The session Plan: open state, whether it is docked in the right panel, and its close. */
	plan: { openRef: React.RefObject<boolean>; docked: React.RefObject<boolean>; closeRef: React.RefObject<() => void> };
	readingThinkingRef: React.RefObject<string>;
	clearReadingThinking: () => void;
}) {
	const { sideThreadStateRef, closeSideThreadRef } = side;
	const { mermaidFocusRef, figureFocusRef, setupOpenRef, setMermaidFocus } = overlays;
	// The Esc chain's last link: abort the turn. The background runner
	// decoupled turns from views, so the abort is ALWAYS the remote kill
	// (POST /api/activity/abort — any in-flight turn dies server-side, our
	// view renders the aborted-partial close when the finish arrives). A
	// LOCAL view also detaches first — stop() settles the client instantly
	// and keeps the partial; the server-side partial persists via the
	// abort's own onFinish. Inert when nothing runs (busyRef gate).
	const abortInFlightTurn = useCallback(() => {
		if (localStreamRef.current) stop();
		void fetch("/api/activity/abort", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ kind: "turn", id: chatId }),
		}).catch(() => {
			/* transient — the turn settles on its own; the record poll adopts */
		});
		// 409 not_running is the benign raced-settle: the stream's finish
			// already settled the view (or the poll fallback adopts) — nothing owed.
	}, [chatId, stop, localStreamRef]);
	// ESC-abort guard (owner, 2026-10-02): the abort chain opens a confirm
	// popup EVERYWHERE (streams and pending questions alike). Both window
	// listeners fire per Esc, so the state gate here — not stopPropagation
	// ordering — is what keeps the popup's own Esc from chaining.
	// LAYERED ESC (owner, 2026-10-04): an open overlay CLAIMS Esc — closing
	// itself — before the abort chain may open its confirm. A mermaid focus,
	// the plan popup, or the setup dialog over a pending question must not
	// dismiss the question underneath.
	const [abortAsk, setAbortAsk] = useState<AbortMode | null>(null);
	const abortAskRef = useRef<AbortMode | null>(null);
	abortAskRef.current = abortAsk;
	const pluginAbortTarget = useRef<PluginQuestionDismissalTarget | null>(null);
	const pluginDismissal = useRef({ canonicalMessages, reconciliation, stop, dismissPluginQuestion });
	pluginDismissal.current = { canonicalMessages, reconciliation, stop, dismissPluginQuestion };
	const closeAbortAsk = useCallback(() => { pluginAbortTarget.current = null; setAbortAsk(null); }, []);
	useEffect(() => {
		const onAbort = () => {
			if (!isInteractionScopeEligible(sessionFindScopeRef.current, controller)) return;
			const pluginQuestion = capturePluginQuestionDismissal(pluginDismissal.current.canonicalMessages);
			const side = sideThreadStateRef.current;
			const sideRoot = (side?.mode === "panel" ? rightPanelRef.current : sessionFindScopeRef.current)?.querySelector<HTMLElement>('[data-testid="side-thread"]') ?? null;
			const target = escAbortTarget({
				abortAsk: abortAskRef.current !== null,
				// A restored floating companion claims Esc only once the learner works in it.
				sideThread: !!side && isInteractionScopeEligible(sideRoot, controller) &&
					(side.mode !== "popover" || !side.restored || !!sideRoot?.contains(document.activeElement)),
				mermaidFocus: mermaidFocusRef.current !== null || figureFocusRef.current !== null,
				planOpen: plan.openRef.current && !plan.docked.current,
				setupOpen: setupOpenRef.current,
				pending: pendingRef.current !== null || pluginQuestion !== null,
				problem: activeProblemRef.current !== null,
				busy: busyRef.current,
			});
			if (target === "side-thread") closeSideThreadRef.current();
			else if (target === "question") { pluginAbortTarget.current = pluginQuestion; setAbortAsk("question"); }
			else if (target === "problem") setAbortAsk("problem");
			else if (target === "turn") setAbortAsk("turn");
			else if (target === "mermaid") setMermaidFocus(null);
			else if (target === "plan") plan.closeRef.current();
			// setup closes itself; null = nothing to do — both claimed.
		};
		window.addEventListener("lh:kbd-abort-turn", onAbort);
		return () => window.removeEventListener("lh:kbd-abort-turn", onAbort);
	}, [controller, sessionFindScopeRef, rightPanelRef, sideThreadStateRef, closeSideThreadRef, mermaidFocusRef, figureFocusRef, plan, setupOpenRef, pendingRef, activeProblemRef, busyRef, setMermaidFocus]);
	/** From a pending question the dismiss is silent (A2, 2026-10-03): the
	 *  skipped toolResult lands via the SILENT route, no turn, no wake — the
	 *  next plain send is the wake. MID-TURN (owner, 2026-10-04 — the GLM
	 *  loop): the question can only dangle because a turn is STILL RUNNING,
	 *  so the discard ALSO kills that turn; the route parks the dismissal
	 *  (202) and the settle applies it. Returns whether a question was pending. */
	const dismissPending = useCallback((): boolean => {
		const p = pendingRef.current;
		if (!p) return false;
		const question = (p.input as { question?: string } | null)?.question ?? "";
		const reading = readingThinkingRef.current.trim() || undefined;
		clearReadingThinking();
		void closeSideThreadRef.current(); // its note lands after the skip
		const answer = dismissedAnswer(toolQuestionKind(p.tool), question);
		void dismissQuestion(
			p.toolCallId,
			reading ? { ...answer, readingThinking: reading } : answer,
			p.key,
		);
		if (busyRef.current) abortInFlightTurn();
		return true;
	}, [abortInFlightTurn, dismissQuestion, clearReadingThinking, pendingRef, readingThinkingRef, closeSideThreadRef, busyRef]);
	const confirmAbort = useCallback(
		(mode: AbortMode) => {
			const pluginQuestion = pluginAbortTarget.current;
			closeAbortAsk();
			if (mode === "question" && pluginQuestion) {
				confirmPluginQuestionDismissal(pluginQuestion, pluginDismissal.current);
				return;
			}
			if (mode === "turn") {
				abortInFlightTurn();
				return;
			}
			if (dismissPending()) return;
			// The practice discard (owner, 2026-10-04): ask-style — the
			// silent marker route; the conclude synthesis rides the user's
			// next input. The composer returns immediately. Mid-turn the
			// discard also kills the running turn (same park + settle law).
			const problem = activeProblemRef.current;
			if (problem) {
				void dismissProblem(problem.toolCallId);
				if (busyRef.current) abortInFlightTurn();
			}
		},
		[abortInFlightTurn, dismissPending, dismissProblem, closeAbortAsk, activeProblemRef, busyRef],
	);
	return { abortAsk, abortInFlightTurn, closeAbortAsk, confirmAbort, dismissPending };
}
