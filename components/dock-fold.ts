import { useCallback, useEffect, useRef, useState } from "react";
import { useAppearance } from "@/components/settings/appearance";
import { useLatest } from "./use-latest";
import { practiceFoldStep, type PracticeFoldEvent } from "@/components/practice-fold";

/** How a teach-phase question arrives (owner ruling, 2026-09-25): collapsed
 *  behind the reveal button when it follows the composer, OPEN when it
 *  follows another question (the reading already happened). */
export function revealArrival(wasQuestion: boolean): { expanded: boolean; revealed: boolean } {
	return wasQuestion ? { expanded: true, revealed: true } : { expanded: false, revealed: false };
}

/** A PROBE question's arrival: open iff the learner is at the bottom following
 *  along; scrolled up in history → the collapsed bar. Decided DURING RENDER so
 *  no stale-open frame paints first. */
export function probeArrivalExpanded(isAtBottom: boolean): boolean {
	return isAtBottom;
}

type Arrival = { expanded: boolean; revealed?: boolean };

function arrivalState(wasQuestion: boolean, pendingId: string | null, requiresReveal: boolean, atBottom: boolean): Arrival | null {
	if (!pendingId) return null;
	return requiresReveal ? revealArrival(wasQuestion) : { expanded: probeArrivalExpanded(atBottom) };
}

/** The dock's open/closed state and the reveal gate. A new question's arrival
 *  state is applied during render — before the first paint — so the previous
 *  question's stale expanded=true never paints a frame of the open form. */
export function useDockExpansion({ pendingId, requiresReveal, isAtBottom }: { pendingId: string | null; requiresReveal: boolean; isAtBottom: boolean }) {
	const atBottomRef = useLatest(isAtBottom);
	const [expanded, setExpanded] = useState(!requiresReveal);
	const [revealed, setRevealed] = useState(false);
	const prevPendingIdRef = useRef(pendingId);
	if (pendingId !== prevPendingIdRef.current) {
		const arrival = arrivalState(prevPendingIdRef.current !== null, pendingId, requiresReveal, atBottomRef.current);
		prevPendingIdRef.current = pendingId;
		if (arrival) setExpanded(arrival.expanded);
		if (arrival?.revealed !== undefined) setRevealed(arrival.revealed);
	}
	return { expanded, setExpanded, revealed, setRevealed, atBottomRef, revealPending: requiresReveal && !revealed };
}

/** Practice fold on send (practice-fold.ts): a held fold is not reopened by
 *  reaching the bottom until the learner releases it. */
export function usePracticeFold({ setExpanded, expanded, practiceId, practiceSubmissions, replyRunning, scrollToBottom }: {
	setExpanded: (expanded: boolean) => void;
	expanded: boolean;
	practiceId: string | null;
	practiceSubmissions: number;
	replyRunning: boolean;
	scrollToBottom: (behavior?: "instant") => unknown;
}) {
	const { foldPracticeOnSend, reopenPracticeAfterReply } = useAppearance().appearance;
	const settingsRef = useLatest({ foldPracticeOnSend, reopenPracticeAfterReply });
	const foldHeldRef = useRef(false);
	// A send's fold gives the problem's reserve back (the bar's height is
	// enough) once, so the reply is not read above an empty band.
	const releaseReserveRef = useRef(false);
	const applyFold = useCallback((event: PracticeFoldEvent) => {
		const next = practiceFoldStep(foldHeldRef.current, event, settingsRef.current);
		foldHeldRef.current = next.held;
		if (next.expanded !== undefined) setExpanded(next.expanded);
		return next;
	}, [setExpanded, settingsRef]);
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
	return { applyFold, foldHeldRef, releaseReserveRef };
}

/** Explicit expand (bar click, probe arrival at the bottom): the smooth scroll
 *  takes hundreds of ms while the position is still inside the collapse zone —
 *  suppress the collapse branch until the reveal scroll settles or is interrupted. */
export function useRevealScroll(scrollToBottom: () => unknown) {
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
	return { expandIntentRef, suppressFoldDuringReveal };
}

/** A new question MID-SESSION: open/closed is decided during render; this only owns the
 *  reveal scroll for the at-bottom arrival, under the same fold suppression the teach
 *  reveal uses. On session mount the dock keeps its initial state — no scroll, no morph. */
export function useRevealOnArrival({ pendingId, requiresReveal, atBottomRef, suppress }: {
	pendingId: string | null; requiresReveal: boolean; atBottomRef: { readonly current: boolean }; suppress: () => unknown;
}) {
	const initialPendingRef = useRef(pendingId);
	const latest = useLatest({ requiresReveal, suppress });
	useEffect(() => {
		if (!pendingId || pendingId === initialPendingRef.current) return;
		if (!latest.current.requiresReveal && atBottomRef.current) void latest.current.suppress();
	}, [pendingId, latest, atBottomRef]);
}
