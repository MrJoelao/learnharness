"use client";

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { ArrowUpIcon, CornerDownLeftIcon, FileTextIcon, MicIcon, PaperclipIcon, SquareIcon } from "lucide-react";
import { AnimatePresence, motion, MotionConfig, useReducedMotion } from "motion/react";
import { Value } from "typebox/value";
import { BrailleSpinner } from "@/components/braille-spinner";
import { joinDictation, useDictation, type Dictation } from "@/components/dictation";
import { HostCloseButton } from "@/components/host-close-button";
import { HostContentRootContext } from "@/components/host-content-root";
import { INTERACTION_LAYER_Z_BASE } from "@/components/host-dialog";
import { InteractionLayerOwner, useInteractionLayer } from "@/components/interaction-layers";
import { PlanModelControl, usePlanModelDefault } from "@/components/plan-model-control";
import { syncActionButton } from "@/components/topic-split-chat/controls";
import { PlanChatTurnView } from "@/components/topic-split-chat/turn";
import { TopicSplitOutline, type OutlineTopicItem } from "@/components/topic-split-outline";
import { useTeachingStyles } from "@/components/teaching-style-picker";
import { announceTopicSplitToast, formatTopicSplitToast } from "@/components/topic-split-toast";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { MAX_PLAN_CHAT_TURNS, planChatResponseSchema, type EffectiveModelSpec, type PlanChatTurn, type SplitDraft, type TopicDraft } from "@/src/core";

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
	sentTopics: readonly OutlineTopicItem[];
	serverDraft: SplitDraft;
}): { applied: false } | { applied: true; subject: string; topics: OutlineTopicItem[] } {
	if (input.sentVersion !== input.currentVersion) {
		return { applied: false };
	}
	const selections = new Map(input.sentTopics.map((topic) => [topic.id, topic.selected]));
	return {
		applied: true,
		subject: input.serverDraft.subject,
		topics: input.serverDraft.topics.map((topic) => ({ ...topic, selected: selections.get(topic.id) ?? true })),
	};
}

export interface TopicSplitOverlayProps {
	open: boolean;
	rememberPlan?: boolean;
	mode?: "create" | "add";
	targetGroupId?: string;
	targetGroupName?: string;
	files: readonly File[];
	instructions: string;
	styleId?: string;
	originVolumeLabel?: string;
	origin: ComposerOriginRect | null;
	getOriginRect: () => ComposerOriginRect | null;
	onModelsNeeded: () => void;
	onCloseComplete: (committed: boolean) => void;
}

interface SavedTopicPlan {
	draft: SplitDraft;
	subject: string;
	topics: OutlineTopicItem[];
	conversation: PlanChatTurn[];
	instruction: string;
	hasSentMessage: boolean;
	model: EffectiveModelSpec | undefined;
	styleId: string | undefined;
}

export function TopicSplitOverlay(props: TopicSplitOverlayProps) {
	const [saved, setSaved] = useState<{ files: readonly File[]; plan: SavedTopicPlan } | null>(null);
	const matchingPlan = saved && saved.files.length === props.files.length
		&& saved.files.every((file, index) => file === props.files[index]) ? saved.plan : null;

	if (!props.open) return null;
	return (
		<TopicSplitOverlayInner
			{...props}
			initialPlan={matchingPlan}
			onSavePlan={props.rememberPlan ? (files, plan) => setSaved(plan ? { files, plan } : null) : undefined}
		/>
	);
}

function TopicSplitOverlayInner({
	open,
	mode = "create",
	targetGroupId,
	targetGroupName,
	files,
	instructions,
	styleId,
	originVolumeLabel,
	origin,
	getOriginRect,
	onModelsNeeded,
	onCloseComplete,
	initialPlan: resumePlan,
	onSavePlan,
}: TopicSplitOverlayProps & {
	initialPlan: SavedTopicPlan | null;
	onSavePlan?: (files: readonly File[], plan: SavedTopicPlan | null) => void;
}) {
	const [initialPlan] = useState(resumePlan);
	const router = useRouter();
	const contentRoot = useContext(HostContentRootContext);
	const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
	const popupRef = useRef<HTMLDivElement>(null);
	const frameRef = useRef<HTMLDivElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);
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
		contentRef.current = node;
		setContentNode(node);
	}, []);
	const headingRef = useRef<HTMLHeadingElement>(null);

	useLayoutEffect(() => {
		setPortalTarget(document.body);
	}, []);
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
	const modelsNotifiedRef = useRef(false);
	const onModelsNeededRef = useRef(onModelsNeeded);
	const getOriginRectRef = useRef(getOriginRect);
	const onCloseCompleteRef = useRef(onCloseComplete);
	const topicsRef = useRef<OutlineTopicItem[]>(initialPlan?.topics ?? []);

	useLayoutEffect(() => {
		onModelsNeededRef.current = onModelsNeeded;
		getOriginRectRef.current = getOriginRect;
		onCloseCompleteRef.current = onCloseComplete;
		contentRootRef.current = contentRoot;
	}, [onModelsNeeded, getOriginRect, onCloseComplete, contentRoot]);

	const [phase, setPhase] = useState<OverlayPhase>(initialPlan ? "ready" : "intro");
	const [draft, setDraft] = useState<SplitDraft | null>(initialPlan?.draft ?? null);
	const [subject, setSubject] = useState(initialPlan?.subject ?? "");
	const [topics, setTopics] = useState<OutlineTopicItem[]>(initialPlan?.topics ?? []);
	const [error, setError] = useState<string | null>(null);
	const [planCanSwitchModel, setPlanCanSwitchModel] = useState(false);
	const [commitError, setCommitError] = useState<string | null>(null);
	const [commitConflict, setCommitConflict] = useState(false);
	const [commitLocked, setCommitLocked] = useState(false);
	const [refineInstruction, setRefineInstruction] = useState(initialPlan?.instruction ?? "");
	const [hasSentMessage, setHasSentMessage] = useState(initialPlan?.hasSentMessage ?? false);
	const chatExpanded = hasSentMessage || Boolean(refineInstruction.trim());
	const strongModel = usePlanModelDefault();
	const [planModel, setPlanModel] = useState<EffectiveModelSpec | undefined>(initialPlan?.model);
	const planModelTrigger = useRef<HTMLButtonElement>(null);
	const [conversation, setConversation] = useState<PlanChatTurn[]>(initialPlan?.conversation ?? []);
	const [pendingTurn, setPendingTurn] = useState<{ instruction: string; editing: boolean } | null>(null);
	const refining = pendingTurn !== null;
	const actionButtonRef = useRef<HTMLButtonElement>(null);
	const [selectedPlanStyleId, setSelectedPlanStyleId] = useState(initialPlan?.styleId);
	const transcriptRef = useRef<HTMLDivElement>(null);
	const composerRef = useRef<HTMLTextAreaElement>(null);
	const [refineError, setRefineError] = useState<string | null>(null);
	const [refineCanSwitchModel, setRefineCanSwitchModel] = useState(false);
	const { startStyleId } = useTeachingStyles(true, styleId);
	const planStyleId = selectedPlanStyleId ?? startStyleId ?? styleId;
	const reduceMotion = useReducedMotion();
	const [layoutDuration] = useState(() => morphDurationMs() / 1000);
	const ready = phase === "ready" || phase === "committing";

	useLayoutEffect(() => {
		if (actionButtonRef.current) syncActionButton(actionButtonRef.current, refining);
	}, [ready, refining]);

	useLayoutEffect(() => {
		const transcript = transcriptRef.current;
		if (transcript) transcript.scrollTop = transcript.scrollHeight;
	}, [conversation, pendingTurn]);

	const cancelInFlightRefine = useCallback(() => {
		refineAttemptRef.current++;
		refineAbortRef.current?.abort();
		refineAbortRef.current = null;
		setPendingTurn(null);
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
		setConversation([]);
		setHasSentMessage(false);
		draftVersionRef.current = 0;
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
		const composerChrome = composerChromeRef.current;
		const composerMeta = composerMetaRef.current;
		const composerDivider = composerDividerRef.current;
		const originGhost = originGhostRef.current;
		const scrimEl = scrimRef.current;
		const scrimCardEl = scrimCardRef.current;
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
		const composerChrome = composerChromeRef.current;
		const composerMeta = composerMetaRef.current;
		const composerDivider = composerDividerRef.current;
		const originGhost = originGhostRef.current;
		const scrimEl = scrimRef.current;
		const scrimCardEl = scrimCardRef.current;
		const liveScrim = captureLiveOpacityTransform(scrimEl, "1", "none");
		const liveScrimCard = captureLiveOpacityTransform(scrimCardEl, "1", "translate3d(0px, 0px, 0px) scale(1)");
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
			applyFrameKeyframeInline(frame, originSurfaceKeyframe(targetOrigin));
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
		draftIdRef.current = initialPlan?.draft.draftId ?? null;
		commitAttemptedRef.current = false;
		committingRef.current = false;
		lockedCommitRef.current = null;
		draftVersionRef.current = 0;
		topicsRef.current = initialPlan?.topics ?? [];
		return () => {
			attempts.current++;
			aborts.current?.abort();
			refineAttempts.current++;
			refineAborts.current?.abort();
			refineAborts.current = null;
			cancelActiveAnimations();
		};
	}, [open, initialPlan, cancelActiveAnimations]);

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
		if (!committed && onSavePlan && draft && !commitAttemptedRef.current) {
			onSavePlan(planInputsRef.current.files, {
				draft, subject, topics: topicsRef.current, conversation,
				instruction: refineInstruction, hasSentMessage, model: planModel, styleId: selectedPlanStyleId,
			});
		} else {
			onSavePlan?.(planInputsRef.current.files, null);
			if (!committed) deleteDraftBestEffort(draftIdRef.current);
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
	}, [cancelActiveAnimations, cancelInFlightRefine, deleteDraftBestEffort, startCloseFrameMorph, onSavePlan, draft, subject, conversation, refineInstruction, hasSentMessage, planModel, selectedPlanStyleId]);

	const requestClose = useCallback(() => {
		if (committingRef.current || phase === "committing" || closingRef.current) return "blocked" as const;
		finishClose(false);
		return "closed" as const;
	}, [phase, finishClose]);

	const runRefine = useCallback(async (edit?: { index: number; text: string }) => {
		if (closingRef.current || committingRef.current || refineAbortRef.current || !draft || phase !== "ready" || commitLocked || commitConflict) return;
		const instruction = (edit?.text ?? refineInstruction).trim();
		const history = edit ? conversation.slice(0, edit.index) : conversation;
		if (!instruction) return;
		const attempt = ++refineAttemptRef.current;
		const sentVersion = draftVersionRef.current;
		const sentSubject = subject;
		const sentTopics = topicsRef.current.map((topic) => {
			const editor = Array.from(document.querySelectorAll<HTMLElement>("[data-testid^=topic-split-editor-]")).find((element) => element.dataset.testid === `topic-split-editor-${topic.id}`);
			if (!editor) return topic;
			const title = editor.querySelector<HTMLInputElement>("input")?.value.trim() || topic.title;
			const goal = editor.querySelector<HTMLTextAreaElement>("textarea")?.value.trim() || topic.goal;
			return { ...topic, title, goal };
		});
		const controller = new AbortController();
		refineAbortRef.current = controller;
		setHasSentMessage(true);
		setPendingTurn({ instruction, editing: edit !== undefined });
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
				body: JSON.stringify({
					...payload,
					model: planModel,
					conversation: {
						history: history.slice(-MAX_PLAN_CHAT_TURNS),
						styleId: planStyleId,
						selectedTopicIds: sentTopics.filter((topic) => topic.selected).map((topic) => topic.id),
					},
				}),
				signal: controller.signal,
			});
			if (controller.signal.aborted || attempt !== refineAttemptRef.current || sentVersion !== draftVersionRef.current) return;
			if (!res.ok) {
				const parsed = await readErrorEnvelope(res, `Could not send message (${res.status}).`);
				if (controller.signal.aborted || attempt !== refineAttemptRef.current || sentVersion !== draftVersionRef.current) return;
				if (res.status === 503 && (parsed.code === "models_not_configured" || parsed.code === "provider_key_missing")) {
					setRefineError(parsed.error);
					setRefineCanSwitchModel(true);
					return;
				}
				setRefineError(parsed.error);
				setRefineCanSwitchModel(parsed.canSwitchModel);
				return;
			}
			const body: unknown = await res.json();
			if (controller.signal.aborted || attempt !== refineAttemptRef.current || sentVersion !== draftVersionRef.current) return;
			if (!Value.Check(planChatResponseSchema, body) || !body.reply.trim() || (body.draft && (body.draft.draftId !== draft.draftId || !body.draft.subject.trim() || body.draft.topics.some((topic) => !topic.id.trim() || !topic.title.trim() || !topic.goal.trim()) || new Set(body.draft.topics.map((topic) => topic.id.trim())).size !== body.draft.topics.length))) {
				setRefineError("The planner returned an invalid reply. Try sending your message again.");
				return;
			}
			if (body.draft) {
				const merged = applyRefineDraftResult({
					sentVersion,
					currentVersion: draftVersionRef.current,
					sentTopics,
					serverDraft: body.draft,
				});
				if (!merged.applied) return;
				topicsRef.current = merged.topics;
				setDraft(body.draft);
				setSubject(merged.subject);
				setTopics(merged.topics);
			}
			if (body.styleId) setSelectedPlanStyleId(body.styleId);
			setConversation([...history, { instruction, reply: body.reply }]);
			if (!edit) setRefineInstruction((current) => current.trim() === instruction ? "" : current);
			return true;
		} catch (err) {
			if (controller.signal.aborted || attempt !== refineAttemptRef.current || sentVersion !== draftVersionRef.current) return;
			setRefineError(sanitizeClientErrorMessage(err, "Could not send message. Please retry or switch to another model in Settings."));
			setRefineCanSwitchModel(false);
		} finally {
			if (refineAbortRef.current === controller) {
				refineAbortRef.current = null;
				setPendingTurn(null);
			}
		}
	}, [draft, phase, commitLocked, commitConflict, refineInstruction, subject, conversation, planStyleId, planModel]);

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
			...(planStyleId ? { styleId: planStyleId } : {}),
		};
		void executeCommit(payload);
	}, [draft, phase, commitConflict, topics, subject, planStyleId, executeCommit]);

	const handleSubjectChange = useCallback((next: string) => {
		if (closingRef.current) return;
		markLocalDraftChange();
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
		if (next.title === existing.title && next.goal === existing.goal) return;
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
	const dictation = useDictation({
		append: (text) => {
			setRefineInstruction((current) => joinDictation(current, text));
		},
		destination: "explicit",
		disabled: !ready || refineDisabled || closing,
	});

	const layer = useInteractionLayer({
		kind: "view",
		enabled: !!portalTarget,
		rootRef: frameRef,
		portalRef: popupRef,
		onClose: (reason) => {
			if (reason === "backdrop") return "blocked";
			if (reason === "escape" && refineAbortRef.current) {
				cancelInFlightRefine();
				composerRef.current?.focus({ preventScroll: true });
				return "handled-without-close";
			}
			return requestClose();
		},
	});

	const initialFocusDoneRef = useRef(false);
	useEffect(() => {
		if (!portalTarget || initialFocusDoneRef.current) return;
		initialFocusDoneRef.current = true;
		if (!frameRef.current?.contains(document.activeElement)) {
			(headingRef.current ?? closeButtonRef.current)?.focus({ preventScroll: true });
		}
	}, [portalTarget]);

	if (!portalTarget) return null;

	return createPortal(
		<InteractionLayerOwner.Provider value={layer.id}>
			<div
				data-interaction-layer={layer.id}
				style={{ position: "fixed", inset: 0, zIndex: INTERACTION_LAYER_Z_BASE + layer.order, pointerEvents: "none" }}
			>
				<div
					ref={setFrameElement}
					role="dialog"
					aria-label="Topic outline"
					data-testid="topic-split-overlay"
					data-topic-fullscreen=""
					className="pointer-events-auto fixed overflow-hidden border border-transparent bg-card text-foreground"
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
					"absolute z-10 size-9 rounded-md text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground",
					closing && "pointer-events-none",
				)}
			/>
			<div
				ref={setContentElement}
				inert={closing}
				aria-hidden={closing || undefined}
				className={cn("relative flex h-full flex-col overflow-hidden overscroll-contain", closing && "pointer-events-none")}
			>
				<MotionConfig reducedMotion="user" transition={{ duration: reduceMotion ? 0 : layoutDuration, ease: [0.16, 1, 0.3, 1] }}>
				<div ref={motionRef} data-testid="topic-split-motion" className="relative min-h-0 flex-1 origin-top @container">
				{ready && draft ? (
					<div className="flex h-full min-h-0 flex-col">
						<div
							data-testid="topic-split-workspace"
							data-chat-expanded={chatExpanded}
							className={cn(
								"flex min-h-0 w-full flex-1 flex-col @min-[52rem]:grid @min-[52rem]:grid-rows-[auto_minmax(0,1fr)_auto] @min-[52rem]:px-5",
								"@min-[52rem]:transition-[grid-template-columns] @min-[52rem]:duration-(--lh-duration-300) @min-[52rem]:ease-(--lh-ease) motion-reduce:transition-none",
								chatExpanded
									? "@min-[52rem]:grid-cols-[minmax(0,1fr)_min(21rem,32cqw)_minmax(0,0fr)]"
									: "@min-[52rem]:grid-cols-[minmax(0,1fr)_min(44rem,100%)_minmax(0,1fr)]",
							)}
						>
							<header className={cn(
								"mx-auto grid w-full max-w-[44rem] shrink-0 items-center gap-x-3 gap-y-1 px-4 pt-3 pb-2 sm:px-7 @min-[52rem]:row-start-1",
								chatExpanded
									? "grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1fr)] @min-[52rem]:col-start-1 @min-[52rem]:pr-9 @min-[52rem]:pl-4"
									: "grid-cols-[minmax(0,1fr)_auto] @min-[52rem]:col-start-2",
							)}>
								<input
									type="text"
									spellCheck={false}
									maxLength={80}
									value={subject}
									disabled={refineDisabled}
									aria-label="Subject name"
									data-testid="topic-split-subject"
									onChange={(event) => handleSubjectChange(event.target.value)}
									className={cn(
										"row-start-1 w-full min-w-0 rounded-md bg-transparent font-title leading-tight tracking-tight text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60",
										chatExpanded ? "col-start-2 text-center text-2xl" : "col-start-1 text-[clamp(1.5rem,4vw,2.25rem)]",
									)}
								/>
								<p className={cn(
									"font-ui text-xs tabular-nums text-muted-foreground",
									chatExpanded ? "col-start-1 row-start-1 justify-self-end text-right" : "col-start-2 row-start-2 justify-self-end",
								)}>{draft.documents.length} {draft.documents.length === 1 ? "imported document" : "imported documents"}</p>
								<p className={cn(
									"row-start-1 font-ui text-xs tabular-nums text-muted-foreground",
									chatExpanded ? "col-start-3 pr-8 @min-[52rem]:pr-0" : "col-start-2 justify-self-end pr-12 @min-[52rem]:pr-0",
								)}>{topics.filter((topic) => topic.selected).length}/{topics.length} selected</p>
							</header>
							<section
								aria-label="Study outline"
								className={cn(
									"min-h-0 min-w-0 overflow-y-auto overscroll-contain @min-[52rem]:col-start-2 @min-[52rem]:w-full @min-[52rem]:max-h-full @min-[52rem]:self-start",
									chatExpanded
										? "lh-surface-floating mx-4 mb-3 max-h-[38%] shrink-0 rounded-xl border border-border @min-[52rem]:mx-0 @min-[52rem]:mb-0 @min-[52rem]:row-span-3 @min-[52rem]:row-start-1"
										: "mx-auto flex-1 w-full max-w-[44rem] @min-[52rem]:row-start-2",
								)}
							>
								<TopicSplitOutline
									mode={mode}
									subject={subject}
									topics={topics}
									documents={draft.documents}
									onToggle={handleToggle}
									onInlineInput={markLocalDraftChange}
									onEdit={handleEdit}
									onMove={handleMove}
									onSubmit={handleSubmit}
									compact={chatExpanded}
									committing={phase === "committing"}
									locked={commitLocked}
									conflict={commitConflict}
									error={commitError}
									onRetry={commitLocked && !commitConflict ? handleSubmit : undefined}
								/>
							</section>
							<section
								aria-label="Plan chat"
								className={cn(
									"topic-split-chat flex min-h-0 min-w-0 flex-col",
									chatExpanded
										? "flex-1 @min-[52rem]:col-start-1 @min-[52rem]:row-span-2 @min-[52rem]:row-start-2 @min-[52rem]:pr-5"
										: "shrink-0 @min-[52rem]:col-span-3 @min-[52rem]:row-start-3",
								)}
							>
								<AnimatePresence initial={false}>
									{hasSentMessage && (
										<motion.div
											key="chat-transcript"
											ref={transcriptRef}
											role="log"
											aria-label="Plan conversation"
											initial={reduceMotion ? false : { opacity: 0 }}
											animate={{ opacity: 1 }}
											exit={reduceMotion ? undefined : { opacity: 0 }}
											className="mx-auto flex w-full max-w-[44rem] flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-4 py-4"
										>
											{conversation.map(({ instruction, reply }, index) => (
												<PlanChatTurnView
													key={index}
													instruction={instruction}
													reply={reply}
													locked={refineDisabled || refining || closing}
													hasFollowing
													edit={async (text) => await runRefine({ index, text }) ? null : "Message was not replaced. Try again."}
													remove={async () => {
														if (refineAbortRef.current || committingRef.current || closingRef.current) return "Wait for the current action to finish.";
														setConversation((history) => history.slice(0, index));
														composerRef.current?.focus({ preventScroll: true });
														return null;
													}}
												/>
											))}
											{pendingTurn && !pendingTurn.editing && (
												<PlanChatTurnView
													key={conversation.length}
													instruction={pendingTurn.instruction}
													locked
													hasFollowing={false}
													edit={async () => "Wait for the current reply."}
													remove={async () => "Wait for the current reply."}
												/>
											)}
											{refining && (
												<div role="status">
													<span className="sr-only">Planner is replying…</span>
													<div className="slp-assistant-typing" aria-hidden="true"><span /><span /><span /></div>
												</div>
											)}
										</motion.div>
									)}
								</AnimatePresence>
								<motion.form
									layout={reduceMotion ? false : "position"}
									layoutDependency={chatExpanded}
									data-testid="topic-split-refine-form"
									className="copilot-composer mt-auto"
									onSubmit={(event) => {
										event.preventDefault();
										composerRef.current?.focus({ preventScroll: true });
										void runRefine();
									}}
								>
									{refineError && (
										<div className="mb-1 flex flex-wrap items-center gap-2">
											<p role="alert" data-testid="topic-split-refine-error" className="text-sm text-destructive">{refineError}</p>
											{refineCanSwitchModel && (
												<Button type="button" variant="outline" size="xs" data-testid="topic-split-refine-switch-model" disabled={refineDisabled || refining || closing}
													onClick={() => planModelTrigger.current?.click()}>
													Switch model
												</Button>
											)}
										</div>
									)}
									<div className="copilot-composer-surface">
										{dictation.active ? (
											<ShellDeskDictationMeter dictation={dictation} />
										) : (
											<textarea
												ref={composerRef}
												rows={1}
												value={refineInstruction}
												disabled={refineDisabled}
												maxLength={2000}
												placeholder={conversation.length === 0 ? "What do you want to learn?" : "Ask about the study plan or request a change…"}
												aria-label="Message the planner"
												data-testid="topic-split-refine-input"
												onChange={(event) => setRefineInstruction(event.target.value)}
												onKeyDown={(event) => {
													if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
													event.preventDefault();
													event.currentTarget.form?.requestSubmit();
												}}
												className="copilot-composer-input font-sans lh-no-drag"
											/>
										)}
										<div className="copilot-composer-actions">
											<button
												type="button"
												onClick={dictation.toggle}
												disabled={refineDisabled || closing || dictation.phase === "stopping"}
												aria-label={dictation.active ? "Stop dictation" : "Dictate"}
												aria-pressed={dictation.active}
												data-testid="topic-split-mic"
												className={cn(
													"copilot-btn-pill-mic lh-no-drag",
													dictation.active && "is-recording",
												)}
											>
												{dictation.active ? <SquareIcon aria-hidden="true" className="size-3.5" fill="currentColor" /> : <MicIcon aria-hidden="true" className="size-[18px]" />}
											</button>
											<button
												ref={actionButtonRef}
												type={refining ? "button" : "submit"}
												className="slp-assistant-send lh-no-drag"
												data-testid={refining ? "topic-split-refine-cancel" : "topic-split-refine-submit"}
												disabled={!refining && (refineDisabled || !refineInstruction.trim())}
												aria-disabled={!refining && (refineDisabled || !refineInstruction.trim())}
												onClick={(event) => {
													if (!refining) return;
													event.preventDefault();
													cancelInFlightRefine();
													composerRef.current?.focus({ preventScroll: true });
												}}
											/>
										</div>
									</div>
									<div className="copilot-composer-footer flex min-h-7 flex-wrap items-center gap-1 lh-no-drag">
										<PlanModelControl selected={planModel ?? strongModel} onChange={setPlanModel} triggerRef={planModelTrigger} disabled={refineDisabled || refining || closing} />
									</div>
								</motion.form>
							</section>
						</div>
					</div>
				) : (
					<div className="relative flex h-full min-h-full w-full flex-col overflow-hidden">
						{/* Blurred preview of Screen #2 (full-screen outline) */}
						<div aria-hidden="true" className="pointer-events-none flex flex-1 flex-col pt-14 opacity-70 blur-[3px] select-none">
							<div className="mx-auto flex w-full max-w-[46rem] flex-1 flex-col px-4 pt-3 pb-5">
								<div className="flex items-end justify-between pb-4">
									<div>
										<div className="font-title text-3xl tracking-tight text-foreground/80">Study outline</div>
										<div className="mt-1 text-xs text-muted-foreground">{files.length} {files.length === 1 ? "document" : "documents"}</div>
									</div>
								</div>
								<div className="divide-y divide-border border-y border-border">
									{[
										["1", "Core concepts and foundations", "Build intuition for the main definitions and how they connect.", "pp. 1–24"],
										["2", "Methods and key techniques", "Apply the core procedures step by step on standard examples.", "pp. 25–52"],
										["3", "Worked problems and synthesis", "Combine ideas across sections and verify edge cases.", "pp. 53–78"],
									].map(([num, title, goal, pages]) => (
										<div key={num} className="flex items-start gap-3 py-4">
											<span className="mt-0.5 size-4 rounded border border-border" />
											<div className="min-w-0 flex-1">
												<div className="text-sm font-medium text-foreground/90">{num}  {title}</div>
												<div className="mt-1 text-xs text-muted-foreground">{goal}</div>
												<div className="mt-1.5 font-ui text-[11px] text-muted-foreground/70">{files[0]?.name ?? "document.pdf"} · {pages}</div>
											</div>
										</div>
									))}
								</div>
							</div>
						</div>
					</div>
				)}
				</div>
				{/* Persistent bottom composer bar during intro/loading so "What do you want to learn?"
				    matches the exact pixel geometry (98px height, 44rem width, 16px inset) of the Home
				    composer pill and rides smoothly without vertical overshoot or horizontal snap. */}
				{!(ready && draft) && (
					<div
						aria-hidden="true"
						className="pointer-events-none relative mx-auto flex w-full max-w-[44rem] shrink-0 flex-col gap-1.5 px-4 py-1.5 select-none"
					>
						<div ref={composerDividerRef} className="pointer-events-none absolute inset-x-0 top-0 border-t border-border/80" />
						<div className="flex min-h-10 items-end gap-2">
							<span className="lh-input min-h-10 flex-1 truncate py-2 text-muted-foreground">
								{instructions.trim() || "What do you want to learn?"}
							</span>
							<div ref={composerChromeRef} className="flex shrink-0 items-center gap-2">
								<span className="inline-flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground">
									<MicIcon aria-hidden="true" className="size-[18px]" />
								</span>
								<span className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
									<ArrowUpIcon aria-hidden="true" className="size-[18px]" />
								</span>
							</div>
						</div>
						<div className="relative flex h-10 items-center">
							<div ref={composerMetaRef} className="flex flex-wrap items-center gap-1">
								<PlanModelControl selected={strongModel} disabled />
							</div>
							{/* Ghost of the originating Home composer action row during morph transitions
							    so attach/files/volume/Split-into-topics/send glide out and back in smoothly. */}
							<div
								ref={originGhostRef}
								style={{ display: "none" }}
								className="pointer-events-none absolute inset-0 -mx-2.5 items-center gap-1.5"
							>
								<span className="inline-flex size-10 shrink-0 items-center justify-center rounded-md text-muted-foreground">
									<PaperclipIcon aria-hidden="true" className="size-4" />
								</span>
								{files.length > 0 && (
									<div className="flex min-w-0 flex-1 items-center gap-1.5">
										<span className="flex h-9 min-w-0 max-w-full items-center gap-1.5 px-1.5 font-ui text-xs text-muted-foreground">
											<FileTextIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
											<span className="min-w-0 truncate">{files[files.length - 1]!.name}</span>
											{files.length > 1 && (
												<span className="shrink-0 tabular-nums text-muted-foreground">
													+{files.length - 1}
												</span>
											)}
										</span>
									</div>
								)}
								{originVolumeLabel && (
									<div className="flex shrink-0 items-center gap-2">
										<span className="hidden font-ui text-xs tabular-nums text-muted-foreground sm:inline">
											{originVolumeLabel}
										</span>
										<span className="flex h-9 shrink-0 items-center px-2 font-ui text-xs font-medium text-foreground">
											Split into topics
										</span>
									</div>
								)}
								<span className="inline-flex size-10 shrink-0 items-center justify-center rounded-(--lh-radius-2xl-in6) bg-primary/40 text-primary-foreground">
									<CornerDownLeftIcon aria-hidden="true" className="size-5" />
								</span>
							</div>
						</div>
					</div>
				)}
				{/* Full-bleed scrim + confirmation popup covering the entire frame (including bottom composer) */}
				<AnimatePresence>
					{!(ready && draft) && (
						<motion.div
							key="topic-split-scrim"
							initial={false}
							animate={{ opacity: 1 }}
							exit={reduceMotion ? undefined : { opacity: 0 }}
							className="absolute inset-0 z-[5]"
						>
							<div
								ref={scrimRef}
								className="lh-scrim flex h-full w-full items-center justify-center p-4 sm:p-8"
							>
								<div
									ref={scrimCardRef}
									className="lh-surface-raised w-full max-w-2xl rounded-2xl border border-border p-6 sm:p-8"
								>
								<header className="flex flex-col gap-1.5">
									<h2 ref={headingRef} tabIndex={-1} className="font-title text-2xl font-medium tracking-tight text-foreground outline-none">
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

								<div className="mt-4">
									{phase === "intro" ? (
										<div data-testid="topic-split-intro" className="flex flex-col gap-5">
											<p className="font-prose text-sm leading-relaxed text-muted-foreground">
												{mode === "add"
													? `To open the interactive outline for ${targetGroupName?.trim() ? `“${targetGroupName.trim()}”` : "this folder"}, the AI needs to analyze the ${files.length === 1 ? "document" : `${files.length} documents`} below first. You will be able to edit and discuss the plan before creating any sessions.`
													: `To open the editable topic outline, the AI needs to analyze the ${files.length === 1 ? "document" : `${files.length} documents`} below first. You can review and refine the plan before creating any sessions.`}
											</p>
											{files.length > 0 && (
												<ul
													data-testid="topic-split-intro-files"
													className="lh-surface-subtle max-h-64 divide-y divide-border/60 overflow-y-auto rounded-xl border border-border"
												>
													{files.map((file, index) => (
														<li key={`${file.name}-${file.size}-${index}`} className="flex items-center gap-3 px-3.5 py-2.5 text-sm">
															<FileTextIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
															<span className="min-w-0 flex-1 truncate font-prose text-foreground">{file.name}</span>
															{file.size > 0 && (
																<span className="shrink-0 font-ui text-xs tabular-nums text-muted-foreground">
																	{file.size >= 1024 * 1024
																		? `${(file.size / (1024 * 1024)).toFixed(1)} MB`
																		: `${Math.max(1, Math.round(file.size / 1024))} KB`}
																</span>
															)}
														</li>
													))}
												</ul>
											)}
											<div className="flex items-center justify-end gap-2">
												<Button
													type="button"
													variant="ghost"
													disabled={closing}
													onClick={() => void requestClose()}
												>
													Cancel
												</Button>
												<Button
													type="button"
													data-testid="topic-split-start-plan"
													disabled={closing}
													onClick={() => void runPlan()}
												>
													Plan topics
												</Button>
											</div>
										</div>
									) : phase === "loading" ? (
										<div role="status" data-testid="topic-split-loading" className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm text-muted-foreground">
											<span className="flex items-center gap-2.5">
												<BrailleSpinner />
												<span>Reading document outlines and proposing topics…</span>
											</span>
											<Button type="button" variant="ghost" disabled={closing} onClick={() => void requestClose()}>Cancel</Button>
										</div>
									) : (
										<div className="flex flex-col gap-4">
											<p role="alert" data-testid="topic-split-error" className="text-sm text-destructive">
												{error ?? "Could not plan topics."}
											</p>
											<div className="flex flex-wrap items-center justify-end gap-2">
												<Button type="button" variant="ghost" disabled={closing} onClick={() => void requestClose()}>
													Cancel
												</Button>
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
											</div>
										</div>
									)}
								</div>
								</div>
							</div>
						</motion.div>
					)}
				</AnimatePresence>
				</MotionConfig>
			</div>
				</div>
				<div
					ref={popupRef}
					data-interaction-popup-host={layer.id}
					className="pointer-events-auto"
					style={{ isolation: "isolate" }}
				/>
			</div>
		</InteractionLayerOwner.Provider>,
		portalTarget,
	);
}

const SHELLDESK_METER_CELLS = 40;

function ShellDeskDictationMeter({ dictation }: { dictation: Dictation }) {
	const [levels, setLevels] = useState<number[]>(() => new Array(SHELLDESK_METER_CELLS).fill(0));
	useEffect(() => {
		const id = window.setInterval(() => {
			const rms = dictation.levelRef.current;
			const normalized = Math.min(1, Math.max(0, rms * 3.5));
			setLevels((prev) => [...prev.slice(1), normalized]);
		}, 60);
		return () => window.clearInterval(id);
	}, [dictation.levelRef]);

	return (
		<div
			role="status"
			aria-label="Recording voice input"
			data-testid="topic-split-dictation-bar"
			className="lh-shelldesk-dictation-bar flex min-h-9 min-w-0 flex-1 items-center gap-2 py-2"
		>
			<span aria-hidden="true" className="lh-shelldesk-dictation-dot size-1.5 shrink-0 rounded-full bg-destructive" />
			<div aria-hidden="true" className="lh-shelldesk-dictation-meter flex h-4 min-w-0 flex-1 items-center gap-[2px]">
				{levels.map((level, index) => (
					<span
						key={index}
						className="min-w-0 flex-1 rounded-full bg-destructive/70"
						style={{ height: `${2 + Math.round(level * 14)}px`, ["--i" as string]: index }}
					/>
				))}
			</div>
		</div>
	);
}
