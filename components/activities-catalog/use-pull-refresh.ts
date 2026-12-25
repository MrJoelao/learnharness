import { useEffect, useRef, useState } from "react";

export const PULL_DEADZONE = 24;
export const PULL_THRESHOLD = 100;
const MAX_PULL_DISTANCE = 124;

const NO_PULL_TARGET = "button, input, textarea, a, [data-testid^='activities-mode-card-']";

type TimeoutHandle = ReturnType<typeof setTimeout>;

function clearTimer(ref: { current: TimeoutHandle | null }) {
	if (ref.current) clearTimeout(ref.current);
}

/** Pull-to-refresh gestures (mouse drag, touch drag, wheel) over the catalog's scroll container. */
export function usePullRefresh({ busy, onRefresh }: { busy: boolean; onRefresh: () => void }) {
	const scrollContainerRef = useRef<HTMLDivElement>(null);
	const [pullDistance, setPullDistance] = useState(0);
	const pullDistanceRef = useRef(0);
	const [isPulling, setIsPulling] = useState(false);
	const [isPullRefreshing, setIsPullRefreshing] = useState(false);
	const dragStartYRef = useRef<number | null>(null);
	const isDraggingRef = useRef(false);
	const wasPullingRef = useRef(false);
	const wheelTimeoutRef = useRef<TimeoutHandle | null>(null);
	const pullRefreshTimeoutRef = useRef<TimeoutHandle | null>(null);
	const rafRef = useRef<number | null>(null);
	const cleanupMouseDragRef = useRef<(() => void) | null>(null);

	const cancelPullFrame = () => {
		if (rafRef.current !== null && typeof cancelAnimationFrame === "function") {
			cancelAnimationFrame(rafRef.current);
		}
		rafRef.current = null;
	};

	const schedulePullDistance = () => {
		if (typeof requestAnimationFrame !== "function") {
			setPullDistance(pullDistanceRef.current);
			return;
		}
		if (rafRef.current !== null) return;
		rafRef.current = requestAnimationFrame(() => {
			rafRef.current = null;
			setPullDistance(pullDistanceRef.current);
		});
	};

	useEffect(() => {
		return () => {
			cleanupMouseDragRef.current?.();
			cancelPullFrame();
			clearTimer(wheelTimeoutRef);
			clearTimer(pullRefreshTimeoutRef);
		};
	}, []);

	const resetPull = () => {
		cancelPullFrame();
		pullDistanceRef.current = 0;
		setPullDistance(0);
		setIsPulling(false);
	};

	const triggerPullRefresh = () => {
		setIsPullRefreshing(true);
		onRefresh();
		clearTimer(pullRefreshTimeoutRef);
		pullRefreshTimeoutRef.current = setTimeout(() => {
			setIsPullRefreshing(false);
		}, 750);
	};

	const atScrollTop = () => {
		const el = scrollContainerRef.current;
		return Boolean(el) && (el?.scrollTop ?? 0) <= 0;
	};

	const beginDrag = (clientY: number) => {
		if (!atScrollTop()) return false;
		dragStartYRef.current = clientY;
		isDraggingRef.current = true;
		wasPullingRef.current = false;
		return true;
	};

	const trackDrag = (clientY: number) => {
		if (!isDraggingRef.current || dragStartYRef.current === null) return;
		if (!atScrollTop()) {
			if (pullDistanceRef.current > 0) resetPull();
			return;
		}
		const diff = clientY - dragStartYRef.current;
		if (diff <= PULL_DEADZONE) {
			resetPull();
			return;
		}
		setIsPulling(true);
		if (diff > PULL_DEADZONE + 12) wasPullingRef.current = true;
		const distance = Math.min(MAX_PULL_DISTANCE, (diff - PULL_DEADZONE) * 0.32);
		pullDistanceRef.current = distance;
		schedulePullDistance();
	};

	const finishDrag = () => {
		cancelPullFrame();
		isDraggingRef.current = false;
		setIsPulling(false);
		dragStartYRef.current = null;
		const shouldRetry = pullDistanceRef.current >= PULL_THRESHOLD && !busy;
		pullDistanceRef.current = 0;
		setPullDistance(0);
		if (shouldRetry) {
			triggerPullRefresh();
		}
		setTimeout(() => {
			wasPullingRef.current = false;
		}, 100);
	};

	const listenForMouseDrag = () => {
		const onMove = (ev: MouseEvent) => trackDrag(ev.clientY);
		const onUp = () => {
			cleanupMouseDragRef.current?.();
			if (!isDraggingRef.current) return;
			finishDrag();
		};
		const onDragStart = (ev: DragEvent) => {
			if (isDraggingRef.current) {
				ev.preventDefault();
			}
		};
		window.addEventListener("mousemove", onMove);
		window.addEventListener("mouseup", onUp);
		window.addEventListener("dragstart", onDragStart);
		cleanupMouseDragRef.current = () => {
			window.removeEventListener("mousemove", onMove);
			window.removeEventListener("mouseup", onUp);
			window.removeEventListener("dragstart", onDragStart);
			cleanupMouseDragRef.current = null;
		};
	};

	const onMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
		if (e.button !== 0) return;
		if ((e.target as HTMLElement | null)?.closest?.(NO_PULL_TARGET)) return;
		if (!beginDrag(e.clientY)) return;
		cleanupMouseDragRef.current?.();
		listenForMouseDrag();
	};

	const onTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
		const touch = e.touches[0];
		if (touch) beginDrag(touch.clientY);
	};

	const onTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
		const touch = e.touches[0];
		if (touch) trackDrag(touch.clientY);
	};

	const onTouchEnd = () => {
		if (isDraggingRef.current) finishDrag();
	};

	const pullByWheel = (deltaY: number) => {
		const step = Math.min(32, Math.abs(deltaY) * 0.18);
		const next = Math.min(MAX_PULL_DISTANCE, pullDistanceRef.current + step);
		pullDistanceRef.current = next;
		setIsPulling(true);
		schedulePullDistance();
		clearTimer(wheelTimeoutRef);
		const reachedThreshold = next >= PULL_THRESHOLD;
		wheelTimeoutRef.current = setTimeout(() => {
			const shouldRetry = reachedThreshold && pullDistanceRef.current >= PULL_THRESHOLD;
			resetPull();
			if (shouldRetry) triggerPullRefresh();
		}, reachedThreshold ? 180 : 260);
	};

	const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
		const scrollTop = scrollContainerRef.current?.scrollTop ?? 0;
		if (scrollTop <= 0 && e.deltaY < 0 && !busy) {
			pullByWheel(e.deltaY);
		} else if (e.deltaY > 0 && pullDistanceRef.current > 0) {
			resetPull();
			clearTimer(wheelTimeoutRef);
		}
	};

	return {
		scrollContainerRef,
		wasPullingRef,
		pullDistance,
		isPulling,
		isPullRefreshing,
		handlers: { onMouseDown, onTouchStart, onTouchMove, onTouchEnd, onWheel },
	};
}
