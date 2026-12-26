"use client";

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BrailleSpinner } from "@/components/braille-spinner";
import { HostCloseButton } from "@/components/host-close-button";
import { HostContentRootContext } from "@/components/host-content-root";
import { HostDialog } from "@/components/host-dialog";
import { TopicSplitOutline, type OutlineTopicItem } from "@/components/topic-split-outline";
import { announceTopicSplitToast, formatTopicSplitToast } from "@/components/topic-split-toast";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { SplitDraft, TopicDraft } from "@/src/core";

export interface ComposerOriginRect {
	top: number;
	left: number;
	right: number;
	bottom: number;
	width: number;
	height: number;
	radius: string;
	borderColor?: string;
	borderWidth?: string;
	boxShadow?: string;
}

export interface MainPaneBounds {
	top: number;
	left: number;
	right: number;
	bottom: number;
	width: number;
	height: number;
}

const MORPH_EASING = "cubic-bezier(0.16, 1, 0.3, 1)";
const MORPH_DURATION_DEFAULT_MS = 340;
const BASE_DURATION_TOKEN_MS = 150;
const ANIMATION_FALLBACK_PAD_MS = 120;
const RETARGET_MIN_DURATION_MS = 120;
const GEOMETRY_EPSILON_PX = 0.5;
const PINNED_CLOSE_INSET_REM = 0.75;

export function measureComposerOrigin(element: HTMLElement | null): ComposerOriginRect | null {
	if (!element) return null;
	const rect = element.getBoundingClientRect();
	const style = getComputedStyle(element);
	return {
		top: rect.top,
		left: rect.left,
		right: rect.right,
		bottom: rect.bottom,
		width: rect.width,
		height: rect.height,
		radius: style.borderTopLeftRadius || "16px",
		borderColor: style.borderTopColor || undefined,
		borderWidth: style.borderTopWidth || undefined,
		boxShadow: style.boxShadow || "none",
	};
}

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

function prefersReducedMotion(): boolean {
	return typeof window !== "undefined"
		&& typeof window.matchMedia === "function"
		&& window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function morphDurationMs(): number {
	if (typeof window === "undefined") return 0;
	const raw = getComputedStyle(document.documentElement).getPropertyValue("--lh-duration").trim();
	const parsed = Number.parseFloat(raw);
	if (!Number.isFinite(parsed) || parsed < 0) return MORPH_DURATION_DEFAULT_MS;
	const baseMs = raw.endsWith("s") && !raw.endsWith("ms") ? parsed * 1000 : parsed;
	if (baseMs === 0) return 0;
	return Math.round(baseMs * (MORPH_DURATION_DEFAULT_MS / BASE_DURATION_TOKEN_MS));
}

function applyFrameBounds(frame: HTMLElement, bounds: MainPaneBounds): void {
	frame.style.top = `${bounds.top}px`;
	frame.style.left = `${bounds.left}px`;
	frame.style.width = `${bounds.width}px`;
	frame.style.height = `${bounds.height}px`;
	frame.style.borderRadius = "0px";
	frame.style.borderWidth = "0px";
	frame.style.borderColor = "transparent";
	frame.style.boxShadow = "none";
}

function bubbleStartShiftY(origin: ComposerOriginRect, motionEl: HTMLElement | null): number {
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

function originSurfaceKeyframe(origin: ComposerOriginRect): Keyframe {
	return {
		top: `${origin.top}px`,
		left: `${origin.left}px`,
		width: `${origin.width}px`,
		height: `${origin.height}px`,
		borderRadius: origin.radius || "16px",
		borderWidth: origin.borderWidth || "1px",
		borderColor: origin.borderColor || "var(--border)",
		boxShadow: origin.boxShadow || "none",
	};
}

function settledSurfaceKeyframe(bounds: MainPaneBounds): Keyframe {
	return {
		top: `${bounds.top}px`,
		left: `${bounds.left}px`,
		width: `${bounds.width}px`,
		height: `${bounds.height}px`,
		borderRadius: "0px",
		borderWidth: "0px",
		borderColor: "transparent",
		boxShadow: "none",
	};
}

function hasPositiveRect(rect: { width: number; height: number }): boolean {
	return rect.width > 0.5 && rect.height > 0.5;
}

function sameBounds(a: MainPaneBounds, b: MainPaneBounds): boolean {
	return Math.abs(a.top - b.top) <= GEOMETRY_EPSILON_PX
		&& Math.abs(a.left - b.left) <= GEOMETRY_EPSILON_PX
		&& Math.abs(a.width - b.width) <= GEOMETRY_EPSILON_PX
		&& Math.abs(a.height - b.height) <= GEOMETRY_EPSILON_PX;
}

function sameOrigin(a: ComposerOriginRect, b: ComposerOriginRect): boolean {
	return Math.abs(a.top - b.top) <= GEOMETRY_EPSILON_PX
		&& Math.abs(a.left - b.left) <= GEOMETRY_EPSILON_PX
		&& Math.abs(a.width - b.width) <= GEOMETRY_EPSILON_PX
		&& Math.abs(a.height - b.height) <= GEOMETRY_EPSILON_PX
		&& (a.radius || "16px") === (b.radius || "16px");
}

function applyFrameKeyframeInline(frame: HTMLElement, kf: Keyframe): void {
	if (kf.top !== undefined) frame.style.top = String(kf.top);
	if (kf.left !== undefined) frame.style.left = String(kf.left);
	if (kf.width !== undefined) frame.style.width = String(kf.width);
	if (kf.height !== undefined) frame.style.height = String(kf.height);
	if (kf.borderRadius !== undefined) frame.style.borderRadius = String(kf.borderRadius);
	if (kf.borderWidth !== undefined) frame.style.borderWidth = String(kf.borderWidth);
	if (kf.borderColor !== undefined) frame.style.borderColor = String(kf.borderColor);
	if (kf.boxShadow !== undefined) frame.style.boxShadow = String(kf.boxShadow);
}

function captureLiveFrameState(frame: HTMLElement, fallback: Keyframe): { keyframe: Keyframe; rect: DOMRect | null } {
	const liveStyle = getComputedStyle(frame);
	const liveRect = frame.getBoundingClientRect();
	if (!hasPositiveRect(liveRect)) return { keyframe: fallback, rect: null };
	return {
		rect: liveRect,
		keyframe: {
			top: `${liveRect.top}px`,
			left: `${liveRect.left}px`,
			width: `${liveRect.width}px`,
			height: `${liveRect.height}px`,
			borderRadius: liveStyle.borderTopLeftRadius || "0px",
			borderWidth: liveStyle.borderTopWidth || "0px",
			borderColor: liveStyle.borderTopColor || "transparent",
			boxShadow: liveStyle.boxShadow || "none",
		},
	};
}

function captureLiveOpacityTransform(element: HTMLElement | null, defaultOpacity: string, defaultTransform: string): { opacity: string; transform: string } {
	if (!element) return { opacity: defaultOpacity, transform: defaultTransform };
	const style = getComputedStyle(element);
	return {
		opacity: style.opacity || defaultOpacity,
		transform: style.transform && style.transform !== "none" ? style.transform : defaultTransform,
	};
}

function nowMs(): number {
	return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}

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

type OverlayPhase = "intro" | "loading" | "ready" | "models-needed" | "error" | "committing";

interface CanonicalCommitPayload {
	draftId: string;
	subject: string;
	topics: TopicDraft[];
	styleId?: string;
}

const SWITCH_MODEL_CODES = new Set(["quota_exceeded", "rate_limited", "provider_auth", "model_unavailable"]);

function looksLikeRawProviderBody(message: string): boolean {
	const trimmed = message.trim();
	if (!trimmed) return true;
	if (/^[{[<]/.test(trimmed)) return true;
	if (/<!doctype|<html\b|<head\b|<body\b/i.test(trimmed)) return true;
	if (/"(?:error|message|status|details|code)"\s*:/i.test(trimmed)) return true;
	if (/\{[\s\S]*"[\w-]+"[\s\S]*:/.test(trimmed)) return true;
	return false;
}

function sanitizeClientErrorMessage(raw: unknown, fallback: string, status?: number): string {
	const text = typeof raw === "string" ? raw.trim() : raw instanceof Error ? raw.message.trim() : "";
	if (!text || looksLikeRawProviderBody(text)) {
		if (status === 429 || /RESOURCE_EXHAUSTED|\b429\b/i.test(text)) {
			return "Model quota or rate limit reached. Retry later or switch to another model in Settings.";
		}
		return fallback;
	}
	return text;
}

async function readErrorEnvelope(res: Response, fallback: string): Promise<{ error: string; code?: string; canSwitchModel: boolean }> {
	let text = "";
	try {
		text = await res.text();
		const data = JSON.parse(text) as { error?: unknown; code?: unknown };
		const code = typeof data?.code === "string" ? data.code : undefined;
		const error = sanitizeClientErrorMessage(data?.error, fallback, res.status);
		return {
			error,
			code,
			canSwitchModel: res.status === 429 || (code !== undefined && SWITCH_MODEL_CODES.has(code)),
		};
	} catch {
		return {
			error: sanitizeClientErrorMessage(text, fallback, res.status),
			canSwitchModel: res.status === 429,
		};
	}
}

export interface TopicSplitManualEdits {
	subject?: boolean;
	rows: ReadonlyMap<string, { title?: boolean; goal?: boolean }>;
}

/** Build the `/api/topic-split/refine` payload from the visible outline,
 *  preserving row order, current text, and all rows including unchecked ones. */
export function buildRefineRequestBody(input: {
	draftId: string;
	subject: string;
	fallbackSubject: string;
	topics: readonly OutlineTopicItem[];
	instruction: string;
}) {
	return {
		draftId: input.draftId,
		subject: input.subject.trim() || input.fallbackSubject,
		topics: input.topics.map(({ id, title, goal, material }) => ({
			id,
			title: title.trim(),
			goal: goal.trim(),
			material,
		})),
		instruction: input.instruction.trim(),
	};
}

/** Merge a `/api/topic-split/refine` response onto the draft snapshot that was
 *  sent. Discards stale responses after any further local draft change. */
export function applyRefineDraftResult(input: {
	sentVersion: number;
	currentVersion: number;
	sentSubject: string;
	sentTopics: readonly OutlineTopicItem[];
	manualEdits: TopicSplitManualEdits;
	serverDraft: SplitDraft;
}): { applied: false } | { applied: true; subject: string; topics: OutlineTopicItem[] } {
	if (input.sentVersion !== input.currentVersion) {
		return { applied: false };
	}
	const sentById = new Map(input.sentTopics.map((topic) => [topic.id, topic]));
	const nextTopics: OutlineTopicItem[] = input.serverDraft.topics.map((serverTopic) => {
		const prev = sentById.get(serverTopic.id);
		if (!prev) {
			return { ...serverTopic, selected: true };
		}
		const edited = input.manualEdits.rows.get(serverTopic.id);
		return {
			...serverTopic,
			title: edited?.title ? prev.title : serverTopic.title,
			goal: edited?.goal ? prev.goal : serverTopic.goal,
			selected: prev.selected,
		};
	});
	return {
		applied: true,
		subject: input.manualEdits.subject ? input.sentSubject : input.serverDraft.subject,
		topics: nextTopics,
	};
}

export interface TopicSplitOverlayProps {
	open: boolean;
	mode?: "create" | "add";
	targetGroupId?: string;
	targetGroupName?: string;
	files: readonly File[];
	instructions: string;
	styleId?: string;
	origin: ComposerOriginRect | null;
	getOriginRect: () => ComposerOriginRect | null;
	onModelsNeeded: () => void;
	onCloseComplete: (committed: boolean) => void;
}

export function TopicSplitOverlay(props: TopicSplitOverlayProps) {
	if (!props.open) return null;
	return <TopicSplitOverlayInner {...props} />;
}

function TopicSplitOverlayInner({
	open,
	mode = "create",
	targetGroupId,
	targetGroupName,
	files,
	instructions,
	styleId,
	origin,
	getOriginRect,
	onModelsNeeded,
	onCloseComplete,
}: TopicSplitOverlayProps) {
	const router = useRouter();
	const contentRoot = useContext(HostContentRootContext);
	const frameRef = useRef<HTMLDivElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);
	const motionRef = useRef<HTMLDivElement>(null);
	const closeButtonRef = useRef<HTMLButtonElement>(null);
	const [frameNode, setFrameNode] = useState<HTMLDivElement | null>(null);
	const [contentNode, setContentNode] = useState<HTMLDivElement | null>(null);
	const [scrollbarOffset, setScrollbarOffset] = useState(0);
	const setFrameElement = useCallback((node: HTMLDivElement | null) => {
		frameRef.current = node;
		setFrameNode(node);
	}, []);
	const setContentElement = useCallback((node: HTMLDivElement | null) => {
		contentRef.current = node;
		setContentNode(node);
	}, []);
	const headingRef = useRef<HTMLHeadingElement>(null);
	const planAbortRef = useRef<AbortController | null>(null);
	const refineAbortRef = useRef<AbortController | null>(null);
	const draftIdRef = useRef<string | null>(null);
	const commitAttemptedRef = useRef(false);
	const committingRef = useRef(false);
	const lockedCommitRef = useRef<CanonicalCommitPayload | null>(null);
	const closingRef = useRef(false);
	const closeCompletedRef = useRef(false);
	const [closing, setClosing] = useState(false);
	const openAnimatedRef = useRef(false);
	const openingOriginRef = useRef(origin);
	const animationsRef = useRef<Animation[]>([]);
	const morphStateRef = useRef<ActiveMorphState | null>(null);
	const animTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const contentRootRef = useRef<HTMLElement | null>(contentRoot);
	const planInputsRef = useRef({ mode, targetGroupId, targetGroupName, files, instructions });
	const planAttemptRef = useRef(0);
	const refineAttemptRef = useRef(0);
	const draftVersionRef = useRef(0);
	const manualEditsRef = useRef<{ subject: boolean; rows: Map<string, { title?: boolean; goal?: boolean }> }>({
		subject: false,
		rows: new Map(),
	});
	const modelsNotifiedRef = useRef(false);
	const onModelsNeededRef = useRef(onModelsNeeded);
	const getOriginRectRef = useRef(getOriginRect);
	const onCloseCompleteRef = useRef(onCloseComplete);
	const topicsRef = useRef<OutlineTopicItem[]>([]);

	useLayoutEffect(() => {
		onModelsNeededRef.current = onModelsNeeded;
		getOriginRectRef.current = getOriginRect;
		onCloseCompleteRef.current = onCloseComplete;
		contentRootRef.current = contentRoot;
	}, [onModelsNeeded, getOriginRect, onCloseComplete, contentRoot]);

	const [phase, setPhase] = useState<OverlayPhase>("intro");
	const [draft, setDraft] = useState<SplitDraft | null>(null);
	const [subject, setSubject] = useState("");
	const [topics, setTopics] = useState<OutlineTopicItem[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [planCanSwitchModel, setPlanCanSwitchModel] = useState(false);
	const [commitError, setCommitError] = useState<string | null>(null);
	const [commitConflict, setCommitConflict] = useState(false);
	const [commitLocked, setCommitLocked] = useState(false);
	const [refineInstruction, setRefineInstruction] = useState("");
	const [refining, setRefining] = useState(false);
	const [refineError, setRefineError] = useState<string | null>(null);
	const [refineCanSwitchModel, setRefineCanSwitchModel] = useState(false);

	const cancelInFlightRefine = useCallback(() => {
		refineAttemptRef.current++;
		refineAbortRef.current?.abort();
		refineAbortRef.current = null;
		setRefining(false);
	}, []);

	const markLocalDraftChange = useCallback(() => {
		draftVersionRef.current++;
		if (refineAbortRef.current) {
			cancelInFlightRefine();
		}
		setRefineError(null);
	}, [cancelInFlightRefine]);

	const deleteDraftBestEffort = useCallback((draftId: string | null) => {
		if (!draftId || commitAttemptedRef.current) return;
		void fetch(`/api/topic-split/drafts/${encodeURIComponent(draftId)}`, {
			method: "DELETE",
			keepalive: true,
		}).catch(() => {});
	}, []);

	const runPlan = useCallback(async () => {
		if (closingRef.current) return;
		const { mode: openMode, targetGroupId: openTargetGroupId, targetGroupName: openTargetGroupName, files: openFiles, instructions: openInstructions } = planInputsRef.current;
		planAbortRef.current?.abort();
		cancelInFlightRefine();
		const attempt = ++planAttemptRef.current;
		const controller = new AbortController();
		planAbortRef.current = controller;
		setPhase("loading");
		setError(null);
		setPlanCanSwitchModel(false);
		setCommitError(null);
		setCommitConflict(false);
		setCommitLocked(false);
		setRefineError(null);
		setRefineCanSwitchModel(false);
		setRefineInstruction("");
		draftVersionRef.current = 0;
		manualEditsRef.current = { subject: false, rows: new Map() };
		lockedCommitRef.current = null;
		commitAttemptedRef.current = false;
		committingRef.current = false;
		modelsNotifiedRef.current = false;

		try {
			const form = new FormData();
			for (const file of openFiles) form.append("files", file);
			const trimmed = openInstructions.trim();
			const requestMeta: { targetGroupId?: string; instructions?: string } = {};
			if (openTargetGroupId) requestMeta.targetGroupId = openTargetGroupId;
			if (trimmed) requestMeta.instructions = trimmed;
			if (Object.keys(requestMeta).length > 0) {
				form.append("request", JSON.stringify(requestMeta));
			}
			const res = await fetch("/api/topic-split/plan", {
				method: "POST",
				body: form,
				signal: controller.signal,
			});
			if (controller.signal.aborted || attempt !== planAttemptRef.current) return;
			if (!res.ok) {
				const parsed = await readErrorEnvelope(res, `Could not plan topics (${res.status}).`);
				if (controller.signal.aborted || attempt !== planAttemptRef.current) return;
				if (res.status === 503 && (parsed.code === "models_not_configured" || parsed.code === "provider_key_missing")) {
					setError(parsed.error);
					setPhase("models-needed");
					if (!modelsNotifiedRef.current) {
						modelsNotifiedRef.current = true;
						onModelsNeededRef.current();
					}
					return;
				}
				setError(parsed.error);
				setPlanCanSwitchModel(parsed.canSwitchModel);
				setPhase("error");
				return;
			}
			const body = await res.json() as { draft?: SplitDraft };
			if (controller.signal.aborted || attempt !== planAttemptRef.current) {
				if (body?.draft?.draftId) deleteDraftBestEffort(body.draft.draftId);
				return;
			}
			if (!body?.draft?.draftId || !Array.isArray(body.draft.topics) || body.draft.topics.length === 0) {
				setError("The planner returned an empty topic outline.");
				setPlanCanSwitchModel(false);
				setPhase("error");
				return;
			}
			draftIdRef.current = body.draft.draftId;
			draftVersionRef.current = 0;
			manualEditsRef.current = { subject: false, rows: new Map() };
			const nextTopics = body.draft.topics.map((topic) => ({ ...topic, selected: true }));
			topicsRef.current = nextTopics;
			setDraft(body.draft);
			setSubject(openMode === "add" && openTargetGroupName?.trim() ? openTargetGroupName.trim() : body.draft.subject);
			setTopics(nextTopics);
			setPhase("ready");
		} catch (err) {
			if (controller.signal.aborted || attempt !== planAttemptRef.current) return;
			setError(sanitizeClientErrorMessage(err, "Could not plan topics. Please retry or switch to another model in Settings."));
			setPlanCanSwitchModel(false);
			setPhase("error");
		}
	}, [deleteDraftBestEffort, cancelInFlightRefine]);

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
		startKeyframe: Keyframe,
		targetPane: MainPaneBounds,
		startMotion: { opacity: string; transform: string },
		startClose: { opacity: string; transform: string },
		duration: number,
		fullDuration: number,
		isRetarget: boolean,
	) => {
		const motionEl = motionRef.current;
		const closeBtn = closeButtonRef.current;
		const endTransform = "translate3d(0px, 0px, 0px) scale(1)";
		if (isRetarget) {
			applyFrameKeyframeInline(frame, startKeyframe);
		}
		frame.style.willChange = "top, left, width, height, border-radius";
		const track = frame.animate(
			[startKeyframe, settledSurfaceKeyframe(targetPane)],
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
		currentFrameKeyframe: Keyframe,
		targetPane: MainPaneBounds,
		targetOrigin: ComposerOriginRect,
		startMotion: { opacity: string; transform: string },
		startClose: { opacity: string; transform: string },
		committed: boolean,
		duration: number,
		fullDuration: number,
	) => {
		const endShiftY = bubbleStartShiftY(targetOrigin, motionEl);
		applyFrameKeyframeInline(frame, currentFrameKeyframe);
		frame.style.willChange = "top, left, width, height, border-radius";
		motionEl.style.willChange = "opacity, transform";
		const track = frame.animate(
			[currentFrameKeyframe, originSurfaceKeyframe(targetOrigin)],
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
			applyFrameKeyframeInline(frame, originSurfaceKeyframe(targetOrigin));
			motionEl.style.opacity = "0";
			if (closeBtn) closeBtn.style.opacity = "0";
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

	// Reset refs per opening without starting /plan automatically.
	// Planning only runs after the user clicks "Plan topics" (or "Retry").
	useEffect(() => {
		if (!open) return;
		const attempts = planAttemptRef;
		const aborts = planAbortRef;
		const refineAttempts = refineAttemptRef;
		const refineAborts = refineAbortRef;
		closingRef.current = false;
		closeCompletedRef.current = false;
		draftIdRef.current = null;
		commitAttemptedRef.current = false;
		committingRef.current = false;
		lockedCommitRef.current = null;
		draftVersionRef.current = 0;
		manualEditsRef.current = { subject: false, rows: new Map() };
		topicsRef.current = [];
		return () => {
			attempts.current++;
			aborts.current?.abort();
			refineAttempts.current++;
			refineAborts.current?.abort();
			refineAborts.current = null;
			cancelActiveAnimations();
		};
	}, [open, cancelActiveAnimations]);

	// Keep the overlay aligned to the real content pane / docked sidebar,
	// retarget active opening/closing morphs smoothly when destination geometry
	// changes, and shift the pinned top-right X clear of any layout scrollbar.
	useEffect(() => {
		if (!open || !frameNode || !contentNode) return;
		const syncGeometry = () => {
			const nextScrollbar = Math.max(0, contentNode.offsetWidth - contentNode.clientWidth);
			setScrollbarOffset((prev) => (prev === nextScrollbar ? prev : nextScrollbar));

			const freshPane = measureMainPaneBounds(contentRootRef.current);
			const activeMorph = morphStateRef.current;

			if (!activeMorph || animationsRef.current.length === 0) {
				if (!closingRef.current && hasPositiveRect(freshPane)) {
					applyFrameBounds(frameNode, freshPane);
				}
				return;
			}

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
				const liveFrame = captureLiveFrameState(frameNode, settledSurfaceKeyframe(activeMorph.targetPane));
				const liveMotion = captureLiveOpacityTransform(motionRef.current, "1", "translate3d(0px, 0px, 0px) scale(1)");
				const liveClose = captureLiveOpacityTransform(closeButtonRef.current, "1", "scale(1)");
				const remaining = Math.max(
					RETARGET_MIN_DURATION_MS,
					Math.min(activeMorph.fullDuration, Math.round(activeMorph.startedAt + activeMorph.duration - nowMs())),
				);
				cancelActiveAnimations();
				startOpenFrameMorph(frameNode, liveFrame.keyframe, freshPane, liveMotion, liveClose, remaining, activeMorph.fullDuration, true);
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
			const liveFrame = captureLiveFrameState(frameNode, settledSurfaceKeyframe(freshPane));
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
				liveFrame.keyframe,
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
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(syncGeometry);
		if (observer) {
			observer.observe(contentNode);
			if (contentRootRef.current) observer.observe(contentRootRef.current);
			const aside = document.querySelector<HTMLElement>("aside[data-sidebar]");
			if (aside) observer.observe(aside);
		}
		window.addEventListener("resize", syncGeometry);
		return () => {
			observer?.disconnect();
			window.removeEventListener("resize", syncGeometry);
		};
	}, [open, frameNode, contentNode, contentRoot, phase, cancelActiveAnimations, startOpenFrameMorph, startCloseFrameMorph]);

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
			originSurfaceKeyframe(openingOrigin),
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
	}, [open, frameNode, contentNode, cancelActiveAnimations, startOpenFrameMorph]);

	const finishClose = useCallback((committed: boolean) => {
		if (closingRef.current) return;
		if (!committed && committingRef.current) return;
		closingRef.current = true;
		setClosing(true);
		planAttemptRef.current++;
		planAbortRef.current?.abort();
		cancelInFlightRefine();
		if (!committed) {
			deleteDraftBestEffort(draftIdRef.current);
		}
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
		const liveFrame = captureLiveFrameState(frame, settledSurfaceKeyframe(paneBounds));
		const liveMotion = captureLiveOpacityTransform(motionEl, "1", "translate3d(0px, 0px, 0px) scale(1)");
		const liveClose = captureLiveOpacityTransform(closeBtn, "1", "scale(1)");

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
		const curDist = liveFrame.rect
			? Math.hypot(liveFrame.rect.width - targetOrigin.width, liveFrame.rect.height - targetOrigin.height)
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
			liveFrame.keyframe,
			paneBounds,
			targetOrigin,
			liveMotion,
			liveClose,
			committed,
			closeDuration,
			fullDuration,
		);
	}, [cancelActiveAnimations, cancelInFlightRefine, deleteDraftBestEffort, startCloseFrameMorph]);

	const requestClose = useCallback(() => {
		if (committingRef.current || phase === "committing" || closingRef.current) return "blocked" as const;
		finishClose(false);
		return "closed" as const;
	}, [phase, finishClose]);

	const runRefine = useCallback(async () => {
		if (closingRef.current || committingRef.current || !draft || phase !== "ready" || commitLocked || commitConflict) return;
		const instruction = refineInstruction.trim();
		if (!instruction) return;
		cancelInFlightRefine();
		const attempt = refineAttemptRef.current;
		const sentVersion = draftVersionRef.current;
		const sentSubject = subject;
		const sentTopics = topics.slice();
		const controller = new AbortController();
		refineAbortRef.current = controller;
		setRefining(true);
		setRefineError(null);
		setRefineCanSwitchModel(false);

		try {
			const payload = buildRefineRequestBody({
				draftId: draft.draftId,
				subject: sentSubject,
				fallbackSubject: draft.subject,
				topics: sentTopics,
				instruction,
			});
			const res = await fetch("/api/topic-split/refine", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
				signal: controller.signal,
			});
			if (controller.signal.aborted || attempt !== refineAttemptRef.current || sentVersion !== draftVersionRef.current) return;
			if (!res.ok) {
				const parsed = await readErrorEnvelope(res, `Could not refine topics (${res.status}).`);
				if (controller.signal.aborted || attempt !== refineAttemptRef.current || sentVersion !== draftVersionRef.current) return;
				if (res.status === 503 && (parsed.code === "models_not_configured" || parsed.code === "provider_key_missing")) {
					setRefineError(parsed.error);
					setRefineCanSwitchModel(true);
					onModelsNeededRef.current();
					return;
				}
				setRefineError(parsed.error);
				setRefineCanSwitchModel(parsed.canSwitchModel);
				return;
			}
			const body = await res.json() as { draft?: SplitDraft };
			if (controller.signal.aborted || attempt !== refineAttemptRef.current || sentVersion !== draftVersionRef.current) return;
			if (!body?.draft?.draftId || !Array.isArray(body.draft.topics) || body.draft.topics.length === 0) {
				setRefineError("The planner returned an empty topic outline.");
				setRefineCanSwitchModel(false);
				return;
			}
			const merged = applyRefineDraftResult({
				sentVersion,
				currentVersion: draftVersionRef.current,
				sentSubject,
				sentTopics,
				manualEdits: manualEditsRef.current,
				serverDraft: body.draft,
			});
			if (!merged.applied) return;
			const survivingIds = new Set(merged.topics.map((topic) => topic.id));
			for (const id of manualEditsRef.current.rows.keys()) {
				if (!survivingIds.has(id)) manualEditsRef.current.rows.delete(id);
			}
			topicsRef.current = merged.topics;
			setDraft(body.draft);
			setSubject(merged.subject);
			setTopics(merged.topics);
			setRefineInstruction("");
			setRefineError(null);
			setRefineCanSwitchModel(false);
		} catch (err) {
			if (controller.signal.aborted || attempt !== refineAttemptRef.current || sentVersion !== draftVersionRef.current) return;
			setRefineError(sanitizeClientErrorMessage(err, "Could not refine topics. Please retry or switch to another model in Settings."));
			setRefineCanSwitchModel(false);
		} finally {
			if (refineAbortRef.current === controller) {
				refineAbortRef.current = null;
				setRefining(false);
			}
		}
	}, [draft, phase, commitLocked, commitConflict, refineInstruction, cancelInFlightRefine, subject, topics]);

	const executeCommit = useCallback(async (payload: CanonicalCommitPayload) => {
		if (closingRef.current || committingRef.current) return;
		committingRef.current = true;
		cancelInFlightRefine();
		lockedCommitRef.current = payload;
		commitAttemptedRef.current = true;
		setPhase("committing");
		setCommitError(null);
		setCommitConflict(false);
		try {
			const res = await fetch("/api/topic-split/commit", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
			});
			if (!res.ok) {
				const parsed = await readErrorEnvelope(res, `Could not create topics (${res.status}).`);
				committingRef.current = false;
				if (closingRef.current) return;
				if (res.status === 409 && parsed.code === "commit_conflict") {
					setCommitConflict(true);
					setCommitLocked(true);
					setCommitError(parsed.error);
					setPhase("ready");
					return;
				}
				if (res.status === 400) {
					commitAttemptedRef.current = false;
					lockedCommitRef.current = null;
					setCommitLocked(false);
					setCommitError(parsed.error);
					setPhase("ready");
					return;
				}
				// Network / 5xx / 409 restore: keep canonical payload locked for safe idempotent retry.
				setCommitLocked(true);
				setCommitError(parsed.error);
				setPhase("ready");
				return;
			}
			const result = await res.json() as { groupId: string; firstChatId: string; chatIds: string[] };
			if (!result?.firstChatId || !Array.isArray(result.chatIds) || result.chatIds.length === 0) {
				committingRef.current = false;
				if (closingRef.current) return;
				setCommitLocked(true);
				setCommitError("Could not confirm the created topics. Retry to resume safely.");
				setPhase("ready");
				return;
			}
			announceTopicSplitToast(
				result.firstChatId,
				formatTopicSplitToast({
					mode,
					count: result.chatIds.length,
					subject: mode === "add" ? (targetGroupName?.trim() || payload.subject) : payload.subject,
				}),
			);
			finishClose(true);
			router.push(`/chat/${encodeURIComponent(result.firstChatId)}`);
		} catch {
			committingRef.current = false;
			if (closingRef.current) return;
			setCommitLocked(true);
			setCommitError("Network error while creating topics. Retry to resume safely.");
			setPhase("ready");
		}
	}, [cancelInFlightRefine, finishClose, mode, router, targetGroupName]);

	const handleSubmit = useCallback(() => {
		if (closingRef.current || committingRef.current || !draft || phase === "committing" || commitConflict) return;
		if (lockedCommitRef.current) {
			void executeCommit(lockedCommitRef.current);
			return;
		}
		const selected = topics
			.filter((topic) => topic.selected)
			.map(({ id, title, goal, material }) => ({ id, title: title.trim(), goal: goal.trim(), material }));
		const cleanSubject = subject.trim();
		if (selected.length === 0 || !cleanSubject) return;
		const payload: CanonicalCommitPayload = {
			draftId: draft.draftId,
			subject: cleanSubject,
			topics: selected,
			...(styleId ? { styleId } : {}),
		};
		void executeCommit(payload);
	}, [draft, phase, commitConflict, topics, subject, styleId, executeCommit]);

	const handleSubjectChange = useCallback((next: string) => {
		if (closingRef.current) return;
		markLocalDraftChange();
		manualEditsRef.current.subject = true;
		setSubject(next);
	}, [markLocalDraftChange]);

	const handleToggle = useCallback((id: string) => {
		if (closingRef.current) return;
		markLocalDraftChange();
		const next = topicsRef.current.map((topic) => (topic.id === id ? { ...topic, selected: !topic.selected } : topic));
		topicsRef.current = next;
		setTopics(next);
	}, [markLocalDraftChange]);

	const handleEdit = useCallback((id: string, next: { title: string; goal: string }) => {
		if (closingRef.current) return;
		const current = topicsRef.current;
		const existing = current.find((topic) => topic.id === id);
		if (!existing) return;
		const titleChanged = next.title !== existing.title;
		const goalChanged = next.goal !== existing.goal;
		if (!titleChanged && !goalChanged) return;
		const prevEdits = manualEditsRef.current.rows.get(id) ?? {};
		manualEditsRef.current.rows.set(id, {
			title: prevEdits.title || titleChanged,
			goal: prevEdits.goal || goalChanged,
		});
		markLocalDraftChange();
		const updated = current.map((topic) => (topic.id === id ? { ...topic, title: next.title, goal: next.goal } : topic));
		topicsRef.current = updated;
		setTopics(updated);
	}, [markLocalDraftChange]);

	const handleMove = useCallback((index: number, direction: -1 | 1) => {
		if (closingRef.current) return;
		const current = topicsRef.current;
		const target = index + direction;
		if (index < 0 || index >= current.length || target < 0 || target >= current.length) return;
		markLocalDraftChange();
		const next = current.slice();
		const [item] = next.splice(index, 1);
		next.splice(target, 0, item!);
		topicsRef.current = next;
		setTopics(next);
	}, [markLocalDraftChange]);

	const refineDisabled = phase === "committing" || commitLocked || commitConflict;

	return (
		<HostDialog
			open={open}
			aria-label="Topic outline"
			headingRef={headingRef}
			onClose={(reason) => {
				if (reason === "backdrop") return "blocked";
				return requestClose();
			}}
			backdropProps={{ className: "fixed inset-0" }}
			frame={
				<div
					ref={setFrameElement}
					data-testid="topic-split-overlay"
					data-topic-fullscreen=""
					className="fixed overflow-hidden border border-transparent bg-card text-foreground"
				/>
			}
		>
			<HostCloseButton
				ref={closeButtonRef}
				aria-label="Close topic outline"
				data-testid="topic-split-close"
				disabled={phase === "committing" || closing}
				inert={closing || undefined}
				onClick={() => void requestClose()}
				style={{
					top: `${PINNED_CLOSE_INSET_REM}rem`,
					right: `calc(${PINNED_CLOSE_INSET_REM}rem + var(--lh-wco-right, 0px) + ${scrollbarOffset}px)`,
				}}
				className={cn(
					"absolute z-10 size-9 rounded-md border border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground",
					closing && "pointer-events-none",
				)}
			/>
			<div
				ref={setContentElement}
				inert={closing}
				aria-hidden={closing || undefined}
				className={cn("h-full overflow-y-auto overscroll-contain", closing && "pointer-events-none")}
			>
				<div ref={motionRef} data-testid="topic-split-motion" className="min-h-full origin-top">
				{(phase === "ready" || phase === "committing") && draft ? (
					<TopicSplitOutline
						mode={mode}
						subject={subject}
						onSubjectChange={handleSubjectChange}
						topics={topics}
						documents={draft.documents}
						onToggle={handleToggle}
						onInlineInput={markLocalDraftChange}
						onEdit={handleEdit}
						onMove={handleMove}
						onSubmit={handleSubmit}
						onClose={() => void requestClose()}
						hideCloseButton
						committing={phase === "committing"}
						locked={commitLocked}
						conflict={commitConflict}
						error={commitError}
						onRetry={commitLocked && !commitConflict ? handleSubmit : undefined}
						refineSlot={
							<form
								data-testid="topic-split-refine-form"
								className="mt-4 flex flex-col gap-2"
								onSubmit={(event) => {
									event.preventDefault();
									void runRefine();
								}}
							>
								<div className="flex flex-wrap items-center gap-2">
									<input
										type="text"
										value={refineInstruction}
										disabled={refineDisabled}
										maxLength={2000}
										placeholder="Refine outline (e.g. split topic 2, merge 3 and 4)…"
										aria-label="Refinement instruction"
										data-testid="topic-split-refine-input"
										onChange={(event) => setRefineInstruction(event.target.value)}
										className="h-9 min-w-[12rem] flex-1 rounded-md border border-border lh-field px-3 font-prose text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
									/>
									{refining ? (
										<Button
											type="button"
											variant="outline"
											size="sm"
											data-testid="topic-split-refine-cancel"
											onClick={cancelInFlightRefine}
										>
											<BrailleSpinner />
											Cancel
										</Button>
									) : (
										<Button
											type="submit"
											variant="outline"
											size="sm"
											data-testid="topic-split-refine-submit"
											disabled={refineDisabled || !refineInstruction.trim()}
										>
											Refine
										</Button>
									)}
								</div>
								{refineError && (
									<div className="flex flex-wrap items-center gap-2">
										<p role="alert" data-testid="topic-split-refine-error" className="text-sm text-destructive">
											{refineError}
										</p>
										{refineCanSwitchModel && (
											<Button
												type="button"
												variant="outline"
												size="xs"
												data-testid="topic-split-refine-switch-model"
												disabled={closing}
												onClick={() => { if (!closingRef.current) onModelsNeededRef.current(); }}
											>
												Switch model
											</Button>
										)}
									</div>
								)}
							</form>
						}
					/>
				) : (
					<div className="mx-auto flex w-full max-w-[48rem] flex-col px-4 pt-[clamp(1.5rem,7dvh,4rem)] pb-6">
						<header className="flex items-center justify-between gap-2 pr-12 pb-4">
							<h2 ref={headingRef} tabIndex={-1} className="font-title text-[clamp(1.5rem,5vw,2.25rem)] leading-tight tracking-tight text-foreground outline-none">
								{phase === "intro"
									? (mode === "add"
										? (targetGroupName?.trim() ? `Add topics to ${targetGroupName.trim()}` : "Add topics")
										: "Split into topics")
									: phase === "loading"
										? "Planning topics…"
										: phase === "models-needed"
											? "Model setup required"
											: "Could not plan topics"}
							</h2>
						</header>

						<div className="border-y border-border py-8">
							{phase === "intro" ? (
								<div data-testid="topic-split-intro" className="flex flex-col gap-5">
									<p className="font-prose text-sm leading-relaxed text-foreground">
										{mode === "add"
											? `This will read your selected ${files.length === 1 ? "document" : "documents"} to propose an editable outline for ${targetGroupName?.trim() ? `“${targetGroupName.trim()}”` : "this folder"} before creating any new topics.`
											: `This will read your attached ${files.length === 1 ? "document" : "documents"} to propose an editable topic outline before creating any sessions.`}
									</p>
									{files.length > 0 && (
										<ul data-testid="topic-split-intro-files" className="flex flex-col gap-1 text-xs text-muted-foreground">
											{files.map((file, index) => (
												<li key={`${file.name}-${file.size}-${index}`} className="truncate font-ui">
													{file.name}
												</li>
											))}
										</ul>
									)}
									<div className="flex flex-wrap items-center gap-2">
										<Button
											type="button"
											data-testid="topic-split-start-plan"
											disabled={closing}
											onClick={() => void runPlan()}
										>
											Plan topics
										</Button>
										<Button
											type="button"
											variant="ghost"
											disabled={closing}
											onClick={() => void requestClose()}
										>
											Cancel
										</Button>
									</div>
								</div>
							) : phase === "loading" ? (
								<div role="status" data-testid="topic-split-loading" className="flex items-center gap-3 text-sm text-muted-foreground">
									<BrailleSpinner />
									<span>Reading document outlines and proposing topics…</span>
								</div>
							) : (
								<div className="flex flex-col gap-4">
									<p role="alert" data-testid="topic-split-error" className="text-sm text-destructive">
										{error ?? "Could not plan topics."}
									</p>
									<div className="flex flex-wrap items-center gap-2">
										{phase === "models-needed" && (
											<Button type="button" data-testid="topic-split-open-setup" disabled={closing} onClick={() => { if (!closingRef.current) onModelsNeededRef.current(); }}>
												Set up your models
											</Button>
										)}
										{phase === "error" && planCanSwitchModel && (
											<Button type="button" variant="outline" data-testid="topic-split-switch-model" disabled={closing} onClick={() => { if (!closingRef.current) onModelsNeededRef.current(); }}>
												Switch model
											</Button>
										)}
										<Button type="button" variant={phase === "models-needed" ? "outline" : "default"} data-testid="topic-split-retry-plan" disabled={closing} onClick={() => void runPlan()}>
											Retry
										</Button>
										<Button type="button" variant="ghost" disabled={closing} onClick={() => void requestClose()}>
											Cancel
										</Button>
									</div>
								</div>
							)}
						</div>
					</div>
				)}
				</div>
			</div>
		</HostDialog>
	);
}
