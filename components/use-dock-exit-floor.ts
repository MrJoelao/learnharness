import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { StickToBottomContext } from "use-stick-to-bottom";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** The dock's reserved transcript tail, and the floor that keeps a shrinking
 * dock exit from clamping the reader's scroll position upward. */
export function useDockExitFloor({ transcriptElement, scrollContextRef, reclaim }: {
	transcriptElement: HTMLElement | null;
	scrollContextRef: React.RefObject<StickToBottomContext | null>;
	/** No reply is running locally (or it failed): the floor may be given back. */
	reclaim: boolean;
}) {
	// 208 ≈ gradient(96) + composer block(~112): the SSR/pre-hydration
	// guess so the static paint has a sane tail. The first layout effect
	// replaces it with the measured truth before paint.
	const [dockReserve, setDockReserve] = useState(208);
	const [dockExitFloor, setDockExitFloor] = useState(0);
	const transcriptColumnRef = useRef<HTMLDivElement>(null);
	const reportDockReserve = useCallback((height: number, exitFloor?: number) => {
		setDockReserve(height);
		if (exitFloor !== undefined) setDockExitFloor(floor => Math.max(floor, exitFloor));
	}, []);
	// Release without moving the viewport as soon as growth, scrolling, or
	// a resize makes it safe. At settle, only a learner actually at the
	// bottom should move with the remainder of an undersized reply's floor.
	useIsoLayoutEffect(() => {
		const column = transcriptColumnRef.current;
		const content = column?.parentElement;
		if (!dockExitFloor || !transcriptElement || !column || !content) return;
		const clearFloor = () => setDockExitFloor(0);
		let animation: Animation | undefined;
		const cancelReclaim = () => {
			if (!animation) return;
			animation.onfinish = null;
			animation.cancel();
			animation = undefined;
		};
		const bottomTolerance = 2; // The library targets scrollHeight - clientHeight - 1.
		const updateFloor = () => {
			const { scrollTop, scrollHeight, clientHeight } = transcriptElement;
			const viewportEnd = Math.ceil(scrollTop + clientHeight);
			// From the content's top: the title and topic row sit above the column.
			const naturalHeight = column.getBoundingClientRect().bottom - content.getBoundingClientRect().top + dockReserve;
			// Use physical distance, not stick-to-bottom's near-bottom zone.
			const reading = reclaim && scrollHeight - viewportEnd > bottomTolerance;
			if (reading) {
				cancelReclaim();
				// The library can reattach on a shrink near the bottom. Keep it
				// from following our own floor adjustment over the reader's input.
				scrollContextRef.current?.stopScroll();
			}
			if (scrollTop <= 0 || naturalHeight >= viewportEnd) { clearFloor(); return; }
			if (!reclaim) return;
			if (reading) {
				// Leave a few pixels beyond the reader so trimming the floor
				// can't masquerade as the learner returning to the bottom.
				const retainedFloor = viewportEnd + bottomTolerance + 1;
				if (retainedFloor < dockExitFloor) setDockExitFloor(retainedFloor);
				return;
			}
			if (animation) return;
			if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { clearFloor(); return; }
			animation = content.animate([
				{ minHeight: `${dockExitFloor}px` },
				{ minHeight: `${Math.max(clientHeight, naturalHeight)}px` },
			], { duration: 120, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: "forwards" });
			animation.onfinish = clearFloor;
		};
		const observer = new ResizeObserver(updateFloor);
		observer.observe(column);
		if (column.previousElementSibling) observer.observe(column.previousElementSibling);
		observer.observe(transcriptElement);
		if (reclaim) observer.observe(content);
		transcriptElement.addEventListener("scroll", updateFloor, { passive: true });
		updateFloor();
		return () => {
			observer.disconnect();
			transcriptElement.removeEventListener("scroll", updateFloor);
			cancelReclaim();
		};
	}, [dockExitFloor, dockReserve, reclaim, transcriptElement, scrollContextRef]);
	return { dockReserve, dockExitFloor, transcriptColumnRef, reportDockReserve };
}
