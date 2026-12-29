import type { ComposerOriginRect } from "@/components/topic-split-origin";

export interface MainPaneBounds {
	top: number;
	left: number;
	right: number;
	bottom: number;
	width: number;
	height: number;
}

export const MORPH_EASING = "cubic-bezier(0.16, 1, 0.3, 1)";
const MORPH_DURATION_DEFAULT_MS = 340;
const BASE_DURATION_TOKEN_MS = 150;
export const ANIMATION_FALLBACK_PAD_MS = 120;
export const RETARGET_MIN_DURATION_MS = 120;
const GEOMETRY_EPSILON_PX = 0.5;

/** Measure the visible main content pane excluding any visible left sidebar
 *  and root scroll gutter. Falls back to viewport dimensions when rendered standalone. */
export function measureMainPaneBounds(contentRoot?: HTMLElement | null): MainPaneBounds {
	if (typeof window === "undefined") {
		return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
	}
	const vw = document.documentElement.clientWidth || window.innerWidth;
	const vh = document.documentElement.clientHeight || window.innerHeight;
	const root = (contentRoot?.isConnected ? contentRoot : null)
		?? document.querySelector<HTMLElement>('[data-testid="file-path-drop-zone"]');
	let top = 0;
	let left = 0;
	let right = vw;
	let bottom = vh;
	if (root) {
		const rect = root.getBoundingClientRect();
		if (rect.width > 0 && rect.height > 0) {
			top = Math.max(0, rect.top);
			left = Math.max(0, rect.left);
			right = Math.min(vw, rect.right);
			bottom = Math.min(vh, rect.bottom);
			// `html { scrollbar-gutter: stable }` reserves an empty right strip on
			// `body` even when the document itself does not scroll. Extend to the
			// real viewport edge in that case so no empty seam sits beside the X.
			const hasRootScrollbar = document.documentElement.scrollHeight > document.documentElement.clientHeight + 1;
			const bodyClientWidth = document.body?.clientWidth || vw;
			if (!hasRootScrollbar && Math.abs(rect.right - bodyClientWidth) <= 1) {
				right = vw;
			}
		}
	}
	const aside = document.querySelector<HTMLElement>("aside[data-sidebar]");
	if (aside && aside.getAttribute("aria-hidden") !== "true") {
		const asideRect = aside.getBoundingClientRect();
		const asideStyle = getComputedStyle(aside);
		const isInFlow = asideStyle.position !== "fixed" && asideStyle.position !== "absolute";
		if (
			isInFlow
			&& asideRect.width > 0.5
			&& asideRect.height > 0
			&& asideStyle.visibility !== "hidden"
			&& asideStyle.display !== "none"
			&& asideRect.left <= left + 1
			&& asideRect.right > left
			&& asideRect.right < right
		) {
			left = Math.max(left, asideRect.right);
		}
	}
	return {
		top,
		left,
		right,
		bottom,
		width: Math.max(0, right - left),
		height: Math.max(0, bottom - top),
	};
}

export function prefersReducedMotion(): boolean {
	return typeof window !== "undefined"
		&& typeof window.matchMedia === "function"
		&& window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function morphDurationMs(): number {
	if (typeof window === "undefined") return 0;
	const raw = getComputedStyle(document.documentElement).getPropertyValue("--lh-duration").trim();
	const parsed = Number.parseFloat(raw);
	if (!Number.isFinite(parsed) || parsed < 0) return MORPH_DURATION_DEFAULT_MS;
	const baseMs = raw.endsWith("s") && !raw.endsWith("ms") ? parsed * 1000 : parsed;
	if (baseMs === 0) return 0;
	return Math.round(baseMs * (MORPH_DURATION_DEFAULT_MS / BASE_DURATION_TOKEN_MS));
}

export function applyFrameBounds(frame: HTMLElement, bounds: MainPaneBounds): void {
	frame.style.top = `${bounds.top}px`;
	frame.style.left = `${bounds.left}px`;
	frame.style.width = `${bounds.width}px`;
	frame.style.height = `${bounds.height}px`;
	frame.style.borderRadius = "0px";
	frame.style.borderWidth = "0px";
	frame.style.borderColor = "transparent";
	frame.style.boxShadow = "none";
}

export function bubbleStartShiftY(origin: ComposerOriginRect, motionEl: HTMLElement | null): number {
	const header = motionEl?.querySelector<HTMLElement>("header");
	const headerRect = header?.getBoundingClientRect();
	const motionRect = motionEl?.getBoundingClientRect();
	if (headerRect && motionRect && headerRect.height > 0 && motionRect.height > 0) {
		const headerOffset = headerRect.top - motionRect.top;
		const desiredTop = Math.max(8, Math.min(20, (origin.height - headerRect.height) * 0.35));
		return Math.round(Math.max(-64, Math.min(0, desiredTop - headerOffset)));
	}
	return -36;
}

export function applyCollapsedFrame(frame: HTMLElement, origin: ComposerOriginRect): void {
	frame.style.top = `${origin.top}px`;
	frame.style.left = `${origin.left}px`;
	frame.style.width = `${origin.width}px`;
	frame.style.height = `${origin.height}px`;
	frame.style.borderRadius = origin.radius || "16px";
	frame.style.borderWidth = origin.borderWidth || "1px";
	frame.style.borderColor = origin.borderColor || "var(--border)";
	frame.style.boxShadow = origin.boxShadow || "none";
}

export function hasPositiveRect(rect: { width: number; height: number }): boolean {
	return rect.width > 0.5 && rect.height > 0.5;
}

export function sameBounds(a: MainPaneBounds, b: MainPaneBounds): boolean {
	return Math.abs(a.top - b.top) <= GEOMETRY_EPSILON_PX
		&& Math.abs(a.left - b.left) <= GEOMETRY_EPSILON_PX
		&& Math.abs(a.width - b.width) <= GEOMETRY_EPSILON_PX
		&& Math.abs(a.height - b.height) <= GEOMETRY_EPSILON_PX;
}

export function sameOrigin(a: ComposerOriginRect, b: ComposerOriginRect): boolean {
	return Math.abs(a.top - b.top) <= GEOMETRY_EPSILON_PX
		&& Math.abs(a.left - b.left) <= GEOMETRY_EPSILON_PX
		&& Math.abs(a.width - b.width) <= GEOMETRY_EPSILON_PX
		&& Math.abs(a.height - b.height) <= GEOMETRY_EPSILON_PX
		&& (a.radius || "16px") === (b.radius || "16px");
}

export function captureLiveOpacityTransform(element: HTMLElement | null, defaultOpacity: string, defaultTransform: string): { opacity: string; transform: string } {
	if (!element) return { opacity: defaultOpacity, transform: defaultTransform };
	const style = getComputedStyle(element);
	return {
		opacity: style.opacity || defaultOpacity,
		transform: style.transform && style.transform !== "none" ? style.transform : defaultTransform,
	};
}

export function nowMs(): number {
	return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}

export type FrameRect = Pick<MainPaneBounds, "top" | "left" | "width" | "height">;

export function frameTransform(bounds: FrameRect, base: MainPaneBounds): Keyframe {
	const x = bounds.width > 0 && base.width > 0 ? bounds.width / base.width : 1;
	const y = bounds.height > 0 && base.height > 0 ? bounds.height / base.height : 1;
	return {
		transform: `translate3d(${bounds.left - base.left}px, ${bounds.top - base.top}px, 0) scale(${x}, ${y})`,
	};
}
