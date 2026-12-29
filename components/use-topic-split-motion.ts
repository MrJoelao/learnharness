import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ComposerOriginRect } from "@/components/topic-split-origin";
import {
	ANIMATION_FALLBACK_PAD_MS, MORPH_EASING, RETARGET_MIN_DURATION_MS, applyFrameBounds,
	applyCollapsedFrame, bubbleStartShiftY, captureLiveOpacityTransform,
	frameTransform, hasPositiveRect, measureMainPaneBounds, morphDurationMs, nowMs,
	prefersReducedMotion, sameBounds, sameOrigin, type FrameRect, type MainPaneBounds,
} from "@/components/topic-split-geometry";

type ActiveMorphState =
	| {
		kind: "open";
		hasFrameMorph: boolean;
		targetPane: MainPaneBounds;
		startedAt: number;
		duration: number;
		fullDuration: number;
	}
	| {
		kind: "close";
		hasFrameMorph: boolean;
		targetPane: MainPaneBounds;
		targetOrigin: ComposerOriginRect | null;
		committed: boolean;
		startedAt: number;
		duration: number;
		fullDuration: number;
	};

export function useTopicSplitMotion({
	open, origin, contentRoot, closingRef, getOriginRect, onCloseComplete,
}: {
	open: boolean;
	origin: ComposerOriginRect | null;
	contentRoot: HTMLElement | null;
	closingRef: RefObject<boolean>;
	getOriginRect: () => ComposerOriginRect | null;
	onCloseComplete: (committed: boolean) => void;
}) {
	const frameRef = useRef<HTMLDivElement>(null);
	const motionRef = useRef<HTMLDivElement>(null);
	const closeButtonRef = useRef<HTMLButtonElement>(null);
	const composerChromeRef = useRef<HTMLDivElement>(null);
	const composerMetaRef = useRef<HTMLDivElement>(null);
	const composerDividerRef = useRef<HTMLDivElement>(null);
	const originGhostRef = useRef<HTMLDivElement>(null);
	const scrimRef = useRef<HTMLDivElement>(null);
	const scrimCardRef = useRef<HTMLDivElement>(null);
	const [frameNode, setFrameNode] = useState<HTMLDivElement | null>(null);
	const [contentNode, setContentNode] = useState<HTMLDivElement | null>(null);
	const [scrollbarOffset, setScrollbarOffset] = useState(0);
	const setFrameElement = useCallback((node: HTMLDivElement | null) => {
		frameRef.current = node;
		setFrameNode(node);
	}, []);
	const setContentElement = useCallback((node: HTMLDivElement | null) => {
		setContentNode(node);
	}, []);
	const closeCompletedRef = useRef(false);
	const openAnimatedRef = useRef(false);
	const openingOriginRef = useRef(origin);
	const animationsRef = useRef<Animation[]>([]);
	const morphStateRef = useRef<ActiveMorphState | null>(null);
	const animTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const contentRootRef = useRef<HTMLElement | null>(contentRoot);
	const getOriginRectRef = useRef(getOriginRect);
	const onCloseCompleteRef = useRef(onCloseComplete);

	useLayoutEffect(() => {
		getOriginRectRef.current = getOriginRect;
		onCloseCompleteRef.current = onCloseComplete;
		contentRootRef.current = contentRoot;
	}, [getOriginRect, onCloseComplete, contentRoot]);

	useEffect(() => {
		if (open) closeCompletedRef.current = false;
	}, [open]);

	const cancelActiveAnimations = useCallback(() => {
		if (animTimerRef.current !== null) {
			clearTimeout(animTimerRef.current);
			animTimerRef.current = null;
		}
		for (const animation of animationsRef.current) animation.cancel();
		animationsRef.current = [];
		morphStateRef.current = null;
		if (frameRef.current) frameRef.current.style.willChange = "";
		if (motionRef.current) motionRef.current.style.willChange = "";
	}, []);

	const startOpenFrameMorph = useCallback((
		frame: HTMLElement,
		startRect: FrameRect,
		targetPane: MainPaneBounds,
		startMotion: { opacity: string; transform: string },
		startClose: { opacity: string; transform: string },
		duration: number,
		fullDuration: number,
		isRetarget: boolean,
	) => {
		const motionEl = motionRef.current;
		const closeBtn = closeButtonRef.current;
		const composerChrome = composerChromeRef.current;
		const composerMeta = composerMetaRef.current;
		const composerDivider = composerDividerRef.current;
		const originGhost = originGhostRef.current;
		const scrimEl = scrimRef.current;
		const scrimCardEl = scrimCardRef.current;
		const endTransform = "translate3d(0px, 0px, 0px) scale(1)";
		if (isRetarget) applyFrameBounds(frame, targetPane);
		frame.style.willChange = "transform";
		const track = frame.animate(
			[frameTransform(startRect, targetPane), frameTransform(targetPane, targetPane)],
			{ duration, easing: MORPH_EASING, fill: "both" },
		);
		const active: Animation[] = [track];
		if (motionEl) {
			motionEl.style.willChange = "opacity, transform";
			const motionFrames: Keyframe[] = isRetarget
				? [
					{ opacity: Number(startMotion.opacity), transform: startMotion.transform },
					{ opacity: 1, transform: endTransform },
				]
				: [
					{ opacity: 0, transform: startMotion.transform },
					{ opacity: 0.6, offset: 0.25 },
					{ opacity: 0.92, offset: 0.6 },
					{ opacity: 1, transform: endTransform },
				];
			active.push(motionEl.animate(motionFrames, { duration, easing: MORPH_EASING, fill: "both" }));
		}
		if (closeBtn) {
			const closeFrames: Keyframe[] = isRetarget
				? [
					{ opacity: Number(startClose.opacity), transform: startClose.transform },
					{ opacity: 1, transform: "scale(1)" },
				]
				: [
					{ opacity: 0, transform: "scale(0.92)" },
					{ opacity: 0.65, offset: 0.35 },
					{ opacity: 1, transform: "scale(1)" },
				];
			active.push(closeBtn.animate(closeFrames, { duration, easing: MORPH_EASING, fill: "both" }));
		}
		if (!isRetarget) {
			if (composerChrome) {
				active.push(composerChrome.animate(
					[
						{ opacity: 0, transform: "translate3d(6px, 0px, 0px) scale(0.92)" },
						{ opacity: 0.85, offset: 0.55 },
						{ opacity: 1, transform: "translate3d(0px, 0px, 0px) scale(1)" },
					],
					{ duration, easing: MORPH_EASING, fill: "both" },
				));
			}
			if (composerMeta) {
				active.push(composerMeta.animate(
					[
						{ opacity: 0, transform: "translate3d(0px, 6px, 0px)" },
						{ opacity: 0, transform: "translate3d(0px, 6px, 0px)", offset: 0.35 },
						{ opacity: 1, transform: "translate3d(0px, 0px, 0px)" },
					],
					{ duration, easing: MORPH_EASING, fill: "both" },
				));
			}
			if (composerDivider) {
				active.push(composerDivider.animate(
					[
						{ opacity: 0, transform: "scaleX(0.92)" },
						{ opacity: 1, transform: "scaleX(1)" },
					],
					{ duration, easing: MORPH_EASING, fill: "both" },
				));
			}
			if (originGhost) {
				originGhost.style.display = "flex";
				active.push(originGhost.animate(
					[
						{ opacity: 1, transform: "translate3d(0px, 0px, 0px) scale(1)" },
						{ opacity: 0, transform: "translate3d(0px, 6px, 0px) scale(0.98)" },
					],
					{ duration: Math.round(duration * 0.48), easing: MORPH_EASING, fill: "both" },
				));
			}
			if (scrimEl) {
				active.push(scrimEl.animate(
					[
						{ opacity: 0 },
						{ opacity: 0, offset: 0.28 },
						{ opacity: 1 },
					],
					{ duration, easing: MORPH_EASING, fill: "both" },
				));
			}
			if (scrimCardEl) {
				active.push(scrimCardEl.animate(
					[
						{ opacity: 0, transform: "translate3d(0px, 12px, 0px) scale(0.96)" },
						{ opacity: 0, transform: "translate3d(0px, 12px, 0px) scale(0.96)", offset: 0.34 },
						{ opacity: 1, transform: "translate3d(0px, 0px, 0px) scale(1)" },
					],
					{ duration, easing: MORPH_EASING, fill: "both" },
				));
			}
		}
		animationsRef.current = active;
		morphStateRef.current = {
			kind: "open",
			hasFrameMorph: true,
			targetPane,
			startedAt: nowMs(),
			duration,
			fullDuration,
		};
		const finish = () => {
			if (animationsRef.current !== active) return;
			if (animTimerRef.current !== null) {
				clearTimeout(animTimerRef.current);
				animTimerRef.current = null;
			}
			frame.style.willChange = "";
			applyFrameBounds(frame, measureMainPaneBounds(contentRootRef.current));
			if (motionEl) {
				motionEl.style.opacity = "1";
				motionEl.style.transform = "none";
				motionEl.style.willChange = "";
			}
			if (closeBtn) {
				closeBtn.style.opacity = "1";
				closeBtn.style.transform = "none";
			}
			if (scrimEl) scrimEl.style.opacity = "1";
			if (scrimCardEl) {
				scrimCardEl.style.opacity = "1";
				scrimCardEl.style.transform = "none";
			}
			if (composerDivider) composerDivider.style.opacity = "1";
			if (composerChrome) composerChrome.style.opacity = "1";
			if (composerMeta) composerMeta.style.opacity = "1";
			if (originGhost) originGhost.style.display = "none";
			for (const anim of active) anim.cancel();
			animationsRef.current = [];
			morphStateRef.current = null;
			openAnimatedRef.current = true;
		};
		track.addEventListener("finish", finish);
		animTimerRef.current = setTimeout(finish, duration + ANIMATION_FALLBACK_PAD_MS);
		return active;
	}, []);

	const startCloseFrameMorph = useCallback((
		frame: HTMLElement,
		motionEl: HTMLElement,
		closeBtn: HTMLButtonElement | null,
		currentRect: FrameRect,
		targetPane: MainPaneBounds,
		targetOrigin: ComposerOriginRect,
		startMotion: { opacity: string; transform: string },
		startClose: { opacity: string; transform: string },
		committed: boolean,
		duration: number,
		fullDuration: number,
	) => {
		const endShiftY = bubbleStartShiftY(targetOrigin, motionEl);
		const composerChrome = composerChromeRef.current;
		const composerMeta = composerMetaRef.current;
		const composerDivider = composerDividerRef.current;
		const originGhost = originGhostRef.current;
		const scrimEl = scrimRef.current;
		const scrimCardEl = scrimCardRef.current;
		const liveScrim = captureLiveOpacityTransform(scrimEl, "1", "none");
		const liveScrimCard = captureLiveOpacityTransform(scrimCardEl, "1", "translate3d(0px, 0px, 0px) scale(1)");
		applyFrameBounds(frame, targetPane);
		frame.style.willChange = "transform";
		motionEl.style.willChange = "opacity, transform";
		const track = frame.animate(
			[frameTransform(currentRect, targetPane), frameTransform(targetOrigin, targetPane)],
			{ duration, easing: MORPH_EASING, fill: "both" },
		);
		const active: Animation[] = [track];
		active.push(motionEl.animate(
			[
				{ opacity: startMotion.opacity, transform: startMotion.transform },
				{ opacity: 0, offset: 0.72 },
				{ opacity: 0, transform: `translate3d(0px, ${endShiftY}px, 0px) scale(0.94)` },
			],
			{ duration, easing: MORPH_EASING, fill: "both" },
		));
		if (closeBtn) {
			active.push(closeBtn.animate(
				[
					{ opacity: startClose.opacity, transform: startClose.transform },
					{ opacity: 0, transform: "scale(0.92)" },
				],
				{ duration: Math.round(duration * 0.7), easing: MORPH_EASING, fill: "both" },
			));
		}
		if (composerChrome) {
			active.push(composerChrome.animate(
				[
					{ opacity: 1, transform: "translate3d(0px, 0px, 0px) scale(1)" },
					{ opacity: 0, transform: "translate3d(6px, 0px, 0px) scale(0.92)" },
				],
				{ duration: Math.round(duration * 0.65), easing: MORPH_EASING, fill: "both" },
			));
		}
		if (composerMeta) {
			active.push(composerMeta.animate(
				[
					{ opacity: 1, transform: "translate3d(0px, 0px, 0px)" },
					{ opacity: 0, transform: "translate3d(0px, 6px, 0px)" },
				],
				{ duration: Math.round(duration * 0.42), easing: MORPH_EASING, fill: "both" },
			));
		}
		if (composerDivider) {
			active.push(composerDivider.animate(
				[
					{ opacity: 1, transform: "scaleX(1)" },
					{ opacity: 0, transform: "scaleX(0.92)" },
				],
				{ duration: Math.round(duration * 0.55), easing: MORPH_EASING, fill: "both" },
			));
		}
		if (originGhost) {
			originGhost.style.display = "flex";
			active.push(originGhost.animate(
				[
					{ opacity: 0, transform: "translate3d(0px, 6px, 0px) scale(0.98)" },
					{ opacity: 0, transform: "translate3d(0px, 6px, 0px) scale(0.98)", offset: 0.36 },
					{ opacity: 1, transform: "translate3d(0px, 0px, 0px) scale(1)" },
				],
				{ duration, easing: MORPH_EASING, fill: "both" },
			));
		}
		if (scrimCardEl) {
			active.push(scrimCardEl.animate(
				[
					{ opacity: liveScrimCard.opacity, transform: liveScrimCard.transform },
					{ opacity: 0, transform: "translate3d(0px, 6px, 0px) scale(0.95)" },
				],
				{ duration: Math.max(60, Math.round(duration * 0.3)), easing: MORPH_EASING, fill: "both" },
			));
		}
		if (scrimEl) {
			active.push(scrimEl.animate(
				[
					{ opacity: liveScrim.opacity },
					{ opacity: 0 },
				],
				{ duration: Math.max(80, Math.round(duration * 0.38)), easing: MORPH_EASING, fill: "both" },
			));
		}
		animationsRef.current = active;
		morphStateRef.current = {
			kind: "close",
			hasFrameMorph: true,
			targetPane,
			targetOrigin,
			committed,
			startedAt: nowMs(),
			duration,
			fullDuration,
		};
		let done = false;
		const finish = () => {
			if (done || animationsRef.current !== active) return;
			done = true;
			if (animTimerRef.current !== null) {
				clearTimeout(animTimerRef.current);
				animTimerRef.current = null;
			}
			// Commit the collapsed bubble geometry inline before cancelling WAAPI
			// animations so the panel cannot flash back to fullscreen for a frame
			// while React unmounts it.
			applyCollapsedFrame(frame, targetOrigin);
			motionEl.style.opacity = "0";
			if (closeBtn) closeBtn.style.opacity = "0";
			if (scrimEl) scrimEl.style.opacity = "0";
			if (scrimCardEl) scrimCardEl.style.opacity = "0";
			if (composerDivider) composerDivider.style.opacity = "0";
			if (composerChrome) composerChrome.style.opacity = "0";
			if (composerMeta) composerMeta.style.opacity = "0";
			if (originGhost) {
				originGhost.style.display = "flex";
				originGhost.style.opacity = "1";
			}
			frame.style.willChange = "";
			motionEl.style.willChange = "";
			for (const anim of active) anim.cancel();
			animationsRef.current = [];
			morphStateRef.current = null;
			if (!closeCompletedRef.current) {
				closeCompletedRef.current = true;
				onCloseCompleteRef.current(committed);
			}
		};
		track.addEventListener("finish", finish);
		animTimerRef.current = setTimeout(finish, duration + ANIMATION_FALLBACK_PAD_MS);
	}, []);

	// Keep the overlay aligned to the real content pane / docked sidebar,
	// retarget active opening/closing morphs smoothly when destination geometry
	// changes, and shift the pinned top-right X clear of any layout scrollbar.
	useEffect(() => {
		if (!open || !frameNode || !contentNode) return;
		let lastIdleBounds: ReturnType<typeof measureMainPaneBounds> | undefined;
		const syncGeometry = () => {
			const nextScrollbar = Math.max(0, contentNode.offsetWidth - contentNode.clientWidth);
			setScrollbarOffset((prev) => (prev === nextScrollbar ? prev : nextScrollbar));

			const freshPane = measureMainPaneBounds(contentRootRef.current);
			const activeMorph = morphStateRef.current;

			if (!activeMorph || animationsRef.current.length === 0) {
				if (!closingRef.current && hasPositiveRect(freshPane) && (!lastIdleBounds || !sameBounds(freshPane, lastIdleBounds))) {
					applyFrameBounds(frameNode, freshPane);
					lastIdleBounds = freshPane;
				}
				return;
			}

			lastIdleBounds = undefined;
			if (prefersReducedMotion()) {
				cancelActiveAnimations();
				if (activeMorph.kind === "open") {
					if (hasPositiveRect(freshPane)) applyFrameBounds(frameNode, freshPane);
					if (motionRef.current) {
						motionRef.current.style.opacity = "1";
						motionRef.current.style.transform = "none";
					}
					if (closeButtonRef.current) {
						closeButtonRef.current.style.opacity = "1";
						closeButtonRef.current.style.transform = "none";
					}
					openAnimatedRef.current = true;
				} else if (!closeCompletedRef.current) {
					closeCompletedRef.current = true;
					onCloseCompleteRef.current(activeMorph.committed);
				}
				return;
			}

			if (activeMorph.kind === "open") {
				if (!hasPositiveRect(freshPane) || sameBounds(freshPane, activeMorph.targetPane)) return;
				if (!activeMorph.hasFrameMorph) {
					applyFrameBounds(frameNode, freshPane);
					activeMorph.targetPane = freshPane;
					return;
				}
				const liveFrame = frameNode.getBoundingClientRect();
				const liveMotion = captureLiveOpacityTransform(motionRef.current, "1", "translate3d(0px, 0px, 0px) scale(1)");
				const liveClose = captureLiveOpacityTransform(closeButtonRef.current, "1", "scale(1)");
				const remaining = Math.max(
					RETARGET_MIN_DURATION_MS,
					Math.min(activeMorph.fullDuration, Math.round(activeMorph.startedAt + activeMorph.duration - nowMs())),
				);
				cancelActiveAnimations();
				startOpenFrameMorph(frameNode, hasPositiveRect(liveFrame) ? liveFrame : activeMorph.targetPane, freshPane, liveMotion, liveClose, remaining, activeMorph.fullDuration, true);
				return;
			}

			// Closing morph retargeting
			if (!activeMorph.hasFrameMorph || !activeMorph.targetOrigin) {
				if (hasPositiveRect(freshPane) && !sameBounds(freshPane, activeMorph.targetPane)) {
					applyFrameBounds(frameNode, freshPane);
					activeMorph.targetPane = freshPane;
				}
				return;
			}
			const freshOrigin = getOriginRectRef.current();
			if (!freshOrigin || !hasPositiveRect(freshOrigin) || sameOrigin(freshOrigin, activeMorph.targetOrigin)) return;
			const motionEl = motionRef.current;
			if (!motionEl) return;
			const liveFrame = frameNode.getBoundingClientRect();
			const liveMotion = captureLiveOpacityTransform(motionEl, "1", "translate3d(0px, 0px, 0px) scale(1)");
			const liveClose = captureLiveOpacityTransform(closeButtonRef.current, "1", "scale(1)");
			const remaining = Math.max(
				RETARGET_MIN_DURATION_MS,
				Math.min(activeMorph.fullDuration, Math.round(activeMorph.startedAt + activeMorph.duration - nowMs())),
			);
			cancelActiveAnimations();
			startCloseFrameMorph(
				frameNode,
				motionEl,
				closeButtonRef.current,
				hasPositiveRect(liveFrame) ? liveFrame : freshPane,
				freshPane,
				freshOrigin,
				liveMotion,
				liveClose,
				activeMorph.committed,
				remaining,
				activeMorph.fullDuration,
			);
		};
		syncGeometry();
		let scheduled: number | null = null;
		const scheduleGeometry = () => {
			if (scheduled !== null) return;
			scheduled = window.requestAnimationFrame(() => {
				scheduled = null;
				syncGeometry();
			});
		};
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleGeometry);
		if (observer) {
			if (contentRootRef.current) observer.observe(contentRootRef.current);
			const aside = document.querySelector<HTMLElement>("aside[data-sidebar]");
			if (aside) observer.observe(aside);
		}
		window.addEventListener("resize", scheduleGeometry);
		return () => {
			if (scheduled !== null) window.cancelAnimationFrame(scheduled);
			observer?.disconnect();
			window.removeEventListener("resize", scheduleGeometry);
		};
	}, [open, frameNode, contentNode, contentRoot, closingRef, cancelActiveAnimations, startOpenFrameMorph, startCloseFrameMorph]);

	// Organic expand from the measured Home composer bubble to the main content
	// pane (excluding any visible docked sidebar). Uses real panel bounds/radius
	// and smooth content rise+fade from inside the bubble — never clip-path.
	// Waits for HostDialog's portal frame and content refs to mount, runs once
	// per opening, and replays cleanly under StrictMode.
	useLayoutEffect(() => {
		if (!open || !frameNode || !contentNode || openAnimatedRef.current || closingRef.current) return;
		cancelActiveAnimations();
		const paneBounds = measureMainPaneBounds(contentRootRef.current);
		const motionEl = motionRef.current;
		const closeBtn = closeButtonRef.current;
		applyFrameBounds(frameNode, paneBounds);
		const duration = prefersReducedMotion() ? 0 : morphDurationMs();
		if (duration <= 0 || typeof frameNode.animate !== "function") {
			if (motionEl) {
				motionEl.style.opacity = "1";
				motionEl.style.transform = "none";
			}
			if (closeBtn) closeBtn.style.opacity = "1";
			openAnimatedRef.current = true;
			return;
		}
		const openingOrigin = openingOriginRef.current;
		if (!openingOrigin) {
			const active: Animation[] = [];
			if (motionEl) {
				motionEl.style.willChange = "opacity, transform";
				active.push(motionEl.animate(
					[
						{ opacity: 0, transform: "translate3d(0px, 8px, 0px)" },
						{ opacity: 1, transform: "translate3d(0px, 0px, 0px)" },
					],
					{ duration, easing: MORPH_EASING, fill: "both" },
				));
			}
			if (closeBtn) {
				active.push(closeBtn.animate(
					[{ opacity: 0 }, { opacity: 1 }],
					{ duration, easing: MORPH_EASING, fill: "both" },
				));
			}
			animationsRef.current = active;
			morphStateRef.current = {
				kind: "open",
				hasFrameMorph: false,
				targetPane: paneBounds,
				startedAt: nowMs(),
				duration,
				fullDuration: duration,
			};
			const finish = () => {
				if (animationsRef.current !== active) return;
				if (animTimerRef.current !== null) {
					clearTimeout(animTimerRef.current);
					animTimerRef.current = null;
				}
				applyFrameBounds(frameNode, measureMainPaneBounds(contentRootRef.current));
				if (motionEl) {
					motionEl.style.opacity = "1";
					motionEl.style.transform = "none";
					motionEl.style.willChange = "";
				}
				if (closeBtn) closeBtn.style.opacity = "1";
				for (const anim of active) anim.cancel();
				animationsRef.current = [];
				morphStateRef.current = null;
				openAnimatedRef.current = true;
			};
			active[0]?.addEventListener("finish", finish);
			animTimerRef.current = setTimeout(finish, duration + ANIMATION_FALLBACK_PAD_MS);
			return () => {
				if (animTimerRef.current !== null) {
					clearTimeout(animTimerRef.current);
					animTimerRef.current = null;
				}
				if (motionEl) motionEl.style.willChange = "";
				for (const anim of active) anim.cancel();
				if (animationsRef.current === active) {
					animationsRef.current = [];
					morphStateRef.current = null;
				}
			};
		}

		const startShiftY = bubbleStartShiftY(openingOrigin, motionEl);
		const active = startOpenFrameMorph(
			frameNode,
			openingOrigin,
			paneBounds,
			{ opacity: "0", transform: `translate3d(0px, ${startShiftY}px, 0px) scale(0.94)` },
			{ opacity: "0", transform: "scale(0.92)" },
			duration,
			duration,
			false,
		);
		return () => {
			if (animTimerRef.current !== null) {
				clearTimeout(animTimerRef.current);
				animTimerRef.current = null;
			}
			frameNode.style.willChange = "";
			if (motionEl) motionEl.style.willChange = "";
			for (const anim of active) anim.cancel();
			if (animationsRef.current === active) {
				animationsRef.current = [];
				morphStateRef.current = null;
			}
		};
	}, [open, frameNode, contentNode, closingRef, cancelActiveAnimations, startOpenFrameMorph]);

	const animateClose = useCallback((committed: boolean) => {
		const frame = frameRef.current;
		const motionEl = motionRef.current;
		const closeBtn = closeButtonRef.current;
		const paneBounds = measureMainPaneBounds(contentRootRef.current);
		const targetOrigin = getOriginRectRef.current() ?? openingOriginRef.current;
		const fullDuration = committed || prefersReducedMotion() ? 0 : morphDurationMs();
		if (!frame || !motionEl || fullDuration <= 0 || typeof frame.animate !== "function") {
			cancelActiveAnimations();
			if (!closeCompletedRef.current) {
				closeCompletedRef.current = true;
				onCloseCompleteRef.current(committed);
			}
			return;
		}

		// Capture live mid-animation geometry BEFORE cancelling active animations
		// so rapid X/Esc reverses smoothly from the exact current visual state.
		const liveFrame = frame.getBoundingClientRect();
		const liveMotion = captureLiveOpacityTransform(motionEl, "1", "translate3d(0px, 0px, 0px) scale(1)");
		const liveClose = captureLiveOpacityTransform(closeBtn, "1", "scale(1)");
		const scrimEl = scrimRef.current;
		const scrimCardEl = scrimCardRef.current;
		const liveScrim = captureLiveOpacityTransform(scrimEl, "1", "none");
		const liveScrimCard = captureLiveOpacityTransform(scrimCardEl, "1", "translate3d(0px, 0px, 0px) scale(1)");

		cancelActiveAnimations();
		if (!targetOrigin) {
			const active: Animation[] = [];
			motionEl.style.willChange = "opacity, transform";
			const fade = motionEl.animate(
				[
					{ opacity: liveMotion.opacity, transform: liveMotion.transform },
					{ opacity: 0, transform: "translate3d(0px, 6px, 0px)" },
				],
				{ duration: fullDuration, easing: MORPH_EASING, fill: "both" },
			);
			active.push(fade);
			if (closeBtn) {
				active.push(closeBtn.animate(
					[{ opacity: liveClose.opacity }, { opacity: 0 }],
					{ duration: fullDuration, easing: MORPH_EASING, fill: "both" },
				));
			}
			if (scrimCardEl) {
				active.push(scrimCardEl.animate(
					[
						{ opacity: liveScrimCard.opacity, transform: liveScrimCard.transform },
						{ opacity: 0, transform: "translate3d(0px, 6px, 0px) scale(0.96)" },
					],
					{ duration: Math.round(fullDuration * 0.7), easing: MORPH_EASING, fill: "both" },
				));
			}
			if (scrimEl) {
				active.push(scrimEl.animate(
					[{ opacity: liveScrim.opacity }, { opacity: 0 }],
					{ duration: fullDuration, easing: MORPH_EASING, fill: "both" },
				));
			}
			animationsRef.current = active;
			morphStateRef.current = {
				kind: "close",
				hasFrameMorph: false,
				targetPane: paneBounds,
				targetOrigin: null,
				committed,
				startedAt: nowMs(),
				duration: fullDuration,
				fullDuration,
			};
			let done = false;
			const finish = () => {
				if (done || animationsRef.current !== active) return;
				done = true;
				if (animTimerRef.current !== null) {
					clearTimeout(animTimerRef.current);
					animTimerRef.current = null;
				}
				motionEl.style.opacity = "0";
				if (closeBtn) closeBtn.style.opacity = "0";
				if (scrimEl) scrimEl.style.opacity = "0";
				if (scrimCardEl) scrimCardEl.style.opacity = "0";
				motionEl.style.willChange = "";
				for (const anim of active) anim.cancel();
				animationsRef.current = [];
				morphStateRef.current = null;
				if (!closeCompletedRef.current) {
					closeCompletedRef.current = true;
					onCloseCompleteRef.current(committed);
				}
			};
			fade.addEventListener("finish", finish);
			animTimerRef.current = setTimeout(finish, fullDuration + ANIMATION_FALLBACK_PAD_MS);
			return;
		}

		const fullDist = Math.max(1, Math.hypot(paneBounds.width - targetOrigin.width, paneBounds.height - targetOrigin.height));
		const curDist = hasPositiveRect(liveFrame)
			? Math.hypot(liveFrame.width - targetOrigin.width, liveFrame.height - targetOrigin.height)
			: fullDist;
		const progress = Math.min(1, Math.max(0, curDist / fullDist));
		const closeDuration = curDist < 2 ? 0 : Math.round(fullDuration * (0.45 + 0.55 * progress));
		if (closeDuration <= 0) {
			if (!closeCompletedRef.current) {
				closeCompletedRef.current = true;
				onCloseCompleteRef.current(committed);
			}
			return;
		}

		startCloseFrameMorph(
			frame,
			motionEl,
			closeBtn,
			hasPositiveRect(liveFrame) ? liveFrame : paneBounds,
			paneBounds,
			targetOrigin,
			liveMotion,
			liveClose,
			committed,
			closeDuration,
			fullDuration,
		);
	}, [cancelActiveAnimations, startCloseFrameMorph]);

	return {
		frameRef, motionRef, closeButtonRef, composerChromeRef, composerMetaRef, composerDividerRef, originGhostRef, scrimRef, scrimCardRef,
		setFrameElement, setContentElement, scrollbarOffset, animateClose, cancelActiveAnimations,
	};
}
