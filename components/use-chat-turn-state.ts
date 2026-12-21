import { useCallback, useEffect, useRef, useState } from "react";
import { useServerEvent } from "@/components/server-events";
import { activeProblemOf, pendingPluginQuestionOf, phaseAt3, pluginQuestionCallsOf, pluginQuestionOccurrenceKey, questionNeedsReveal, type LhMessage, type pendingQuestionOf } from "@/src/core";
import { useLatest } from "./use-latest";
import type { useChatSession } from "@/components/session";

type Session = ReturnType<typeof useChatSession>;
type Status = Session["status"];

const isStreaming = (status: Status) => status === "submitted" || status === "streaming";

/** A turn running server-side, attached to no live view of ours (navigate away mid-turn,
 *  or a wake turn discovered mid-session): the reattach stream is the primary channel
 *  (resumeStream — the same rendering path as a live turn); this flag is the FALLBACK
 *  liveness source — it gates the composer, shows the pre-first-chunk shimmer, and drives
 *  the record poll. Mount continuation: a stored transcript ending with a fulfilled tool is
 *  resumed once per mount, never while a turn runs server-side (the server would 409). */
export function useTurnInFlight({ initiallyInFlight, initialMessages, status, resumeStream, continueIfOwed }: {
	initiallyInFlight: boolean | undefined;
	initialMessages: LhMessage[];
	status: Status;
	resumeStream: Session["resumeStream"];
	continueIfOwed: Session["continueIfOwed"];
}) {
	const [turnInFlight, setTurnInFlight] = useState(initiallyInFlight ?? false);
	const mountContinuation = useRef(false);
	const mountInputs = useLatest({ turnInFlight, continueIfOwed, initialMessages });
	useEffect(() => {
		if (mountContinuation.current) return;
		mountContinuation.current = true;
		const { turnInFlight: inFlight, continueIfOwed: continueLesson, initialMessages: messages } = mountInputs.current;
		if (!inFlight) continueLesson(messages); // mount-only by design (turnInFlight read at its initial value)
	}, [mountInputs]);
	// The attach handoff: once a resumed stream takes over the rendering, localStream covers
	// busy/shimmer/gates on its own — keeping this set would double-render the shimmer.
	useEffect(() => {
		if (turnInFlight && isStreaming(status)) setTurnInFlight(false);
	}, [status, turnInFlight]);
	// Mid-session discovery (jobs poll, handoff watch): attach through the same resume path;
	// the flag stays as the fallback until the stream attaches. Concurrent resumes are SDK-guarded.
	const attachToRunningTurn = useCallback(() => {
		setTurnInFlight(true);
		void resumeStream();
	}, [resumeStream]);
	return { turnInFlight, setTurnInFlight, attachToRunningTurn, localStream: isStreaming(status) };
}

/** Plugin question dock ownership: a pending (or unreadable) plugin question, or an active
 *  plugin problem, owns the dock and keeps the canonical read fresh. */
export function usePluginDockState({ canonicalMessages, status, reconcile }: {
	canonicalMessages: Session["canonicalMessages"];
	status: Status;
	reconcile: Session["reconcile"];
}) {
	const pendingPlugin = pendingPluginQuestionOf(canonicalMessages);
	const unreadablePlugin = pluginQuestionCallsOf(canonicalMessages).find((call) => call.status === "unreadable");
	const pluginOwnsDock = !!pendingPlugin || !!unreadablePlugin;
	const [pluginMicAvailable, setPluginMicAvailable] = useState(false);
	const pluginProblemIdentity = activeProblemOf(canonicalMessages)?.pluginProblem?.problemId;
	const unreadableIdentity = unreadablePlugin ? pluginQuestionOccurrenceKey(unreadablePlugin.occurrence) : pluginProblemIdentity;
	const pluginCanonicalIdentity = pendingPlugin?.questionId ?? unreadableIdentity ?? null;
	useEffect(() => {
		// Effect reconnection (including StrictMode replay) must renew the canonical read;
		// a retained identity ref cannot certify a connection.
		if (pluginCanonicalIdentity) void reconcile();
	}, [pluginCanonicalIdentity, reconcile]);
	useServerEvent("plugins-changed", () => {
		if ((pluginOwnsDock || pluginProblemIdentity) && !isStreaming(status)) void reconcile();
	});
	return { pendingPlugin, unreadablePlugin, pluginOwnsDock, pluginMicAvailable, setPluginMicAvailable };
}

/** Teach-phase check (W5, vision §2): a pending QUIZ that lands once a plan node is OCCUPIED
 *  starts collapsed behind a "Check your understanding" reveal button; probe- and plan-phase
 *  questions auto-open, and predictions of either mechanic and ask always arrive open. A pending
 *  question can never precede its phase's seam, so the session's current phase IS its phase. */
export function questionRequiresReveal(
	pendingPlugin: ReturnType<typeof pendingPluginQuestionOf>,
	pending: ReturnType<typeof pendingQuestionOf>,
	messages: Session["messages"],
): boolean {
	if (pendingPlugin) return pendingPlugin.variant === "teach" && pendingPlugin.input.type === "check";
	return pending !== null && questionNeedsReveal(pending.tool, pending.input, phaseAt3(messages));
}
