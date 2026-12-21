import { useEffect, type RefObject } from "react";
import { forwardDockWheel } from "@/components/dock-height";
import { finishDictation } from "@/components/dictation";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { pluginQuestionKeySuppressed, composingQuestionKey } from "./plugin-question-keys";
import { rightPanelOrigin } from "./right-panel-state";
import type { useOptionalInteractionLayers } from "./interaction-layers";
import type { PracticeFoldEvent } from "@/components/practice-fold";

/** Fold thresholds (owner, scroll rounds 1-3): pixel distance from the bottom —
 *  position, not velocity. 96 tolerates a small peek upward without folding;
 *  the dead band vs EXPAND_DIST absorbs trackpad drift. */
export const COLLAPSE_DIST = 96;
export const EXPAND_DIST = 16;
const MUTE_MS = 400;

/** Timestamps of the last geometry change (resize/rewrap re-clamps scrollTop and
 *  emits PHANTOM scroll events) and the last transcript growth (stick-to-bottom
 *  catching up is not the learner leaving). Scroll events right after either are ignored. */
export interface Mutes { geometryAt: number; growthAt: number }

export type FoldAction = "collapse" | "release" | "expand" | null;

/** The fold machine's decision for one scroll position. An open dock folds only when the
 *  distance AND stick-to-bottom agree the learner left; a held fold is released the same way;
 *  a closed dock reopens at the bottom unless a teach check still waits behind its reveal. */
export function foldAction(s: { d: number; expanded: boolean; held: boolean; atBottom: boolean; expandIntent: boolean; revealGated: boolean }): FoldAction {
	if (s.expanded) return s.d > COLLAPSE_DIST && !s.expandIntent && !s.atBottom ? "collapse" : null;
	if (s.held) return s.d > COLLAPSE_DIST && !s.atBottom ? "release" : null;
	return s.d < EXPAND_DIST && !s.revealGated ? "expand" : null;
}

const isMuted = (mutes: Mutes) => Date.now() - Math.max(mutes.geometryAt, mutes.growthAt) < MUTE_MS;

/** What the scroll listener reads at event time (the caller's latest render + refs). */
export interface FoldReading { ownsDock: boolean; mutes: Mutes; state: Omit<Parameters<typeof foldAction>[0], "d"> }

export function useFoldScroll({ scrollRef, scrollToBottom, applyFold, setExpanded, reading }: {
	scrollRef: RefObject<HTMLElement | null>;
	scrollToBottom: () => unknown;
	applyFold: (event: PracticeFoldEvent) => unknown;
	setExpanded: (expanded: boolean) => void;
	reading: { readonly current: () => FoldReading };
}) {
	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		const onScroll = () => {
			const { ownsDock, mutes, state } = reading.current();
			if (!ownsDock || isMuted(mutes)) return;
			const action = foldAction({ ...state, d: el.scrollHeight - el.clientHeight - el.scrollTop });
			if (action === "collapse") setExpanded(false);
			else if (action === "release") applyFold("released");
			else if (action === "expand") { setExpanded(true); void scrollToBottom(); }
		};
		el.addEventListener("scroll", onScroll, { passive: true });
		return () => el.removeEventListener("scroll", onScroll);
	}, [scrollRef, scrollToBottom, applyFold, setExpanded, reading]);
}

/** A ResizeObserver on the scroller's content stamps the growth mute: during a
 *  live turn the transcript grows and stick-to-bottom chases it, and that
 *  transient distance must never fold the dock. Shrinks stamp nothing. */
export function useGrowthMute(scrollRef: RefObject<HTMLElement | null>, mutes: { current: Mutes }) {
	useEffect(() => {
		const el = scrollRef.current;
		const content = el?.firstElementChild;
		if (!el || !content) return;
		let prevH = content.getBoundingClientRect().height;
		const ro = new ResizeObserver(() => {
			const h = content.getBoundingClientRect().height;
			if (h > prevH + 0.5) mutes.current.growthAt = Date.now();
			prevH = Math.max(prevH, h);
		});
		ro.observe(content);
		return () => ro.disconnect();
	}, [scrollRef, mutes]);
}

/** The overlay is a SIBLING of the scroller, so native scroll chaining stops at
 *  it: forward a wheel over the dock to the transcript when nothing under the
 *  cursor can take the delta. */
export function useDockWheel(blockRef: RefObject<HTMLElement | null>, scrollRef: RefObject<HTMLElement | null>) {
	useEffect(() => {
		const root = blockRef.current;
		const el = scrollRef.current;
		if (!root || !el) return;
		const onWheel = (e: WheelEvent) => forwardDockWheel(e, root, el);
		root.addEventListener("wheel", onWheel, { passive: false });
		return () => root.removeEventListener("wheel", onWheel);
	}, [blockRef, scrollRef]);
}

/** Live dictation FINISHES FIRST (the flush lands in its live claim), then the check opens. */
export function openAfterDictation(open: () => void) {
	void finishDictation().then(open, () => {});
}

function isTypingControl(t: HTMLElement): boolean {
	if (t.tagName === "INPUT" && (t as HTMLInputElement).type !== "range") return true;
	return t.tagName === "TEXTAREA" || t.isContentEditable || !!t.closest("button");
}

function isPlainEnter(e: KeyboardEvent): boolean {
	return e.key === "Enter" && !e.altKey && !e.defaultPrevented && !(e.shiftKey && !e.metaKey && !e.ctrlKey);
}

function enterIsOwnedElsewhere(e: KeyboardEvent): boolean {
	return !!rightPanelOrigin(e.target) || pluginQuestionKeySuppressed(e) || composingQuestionKey(e);
}

/** ENTER OPENS THE WAITING CHECK (keyboard round 2026-10-06): while a question
 *  waits with the dock CLOSED, Enter is never dead. Live dictation FINISHES
 *  FIRST (nothing gets lost), then the check opens. A typing surface or a
 *  focused button owns its own Enter — this claims only the dead case. */
export function useEnterOpensCheck({ waiting, blockRef, controller, open }: {
	waiting: boolean;
	blockRef: RefObject<HTMLElement | null>;
	controller: ReturnType<typeof useOptionalInteractionLayers>;
	open: { readonly current: () => void };
}) {
	useEffect(() => {
		if (!waiting) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (!isPlainEnter(e) || enterIsOwnedElsewhere(e) || !isInteractionScopeEligible(blockRef.current, controller)) return;
			const target = e.target as HTMLElement | null;
			if (target && isTypingControl(target)) return;
			e.preventDefault();
			openAfterDictation(() => open.current());
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [waiting, blockRef, controller, open]);
}
