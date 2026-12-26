"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BrailleSpinner } from "@/components/braille-spinner";
import { HostCloseButton } from "@/components/host-close-button";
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
}

export function measureComposerOrigin(element: HTMLElement | null): ComposerOriginRect | null {
	if (!element) return null;
	const rect = element.getBoundingClientRect();
	const radius = getComputedStyle(element).borderTopLeftRadius || "16px";
	return {
		top: rect.top,
		left: rect.left,
		right: rect.right,
		bottom: rect.bottom,
		width: rect.width,
		height: rect.height,
		radius,
	};
}

function prefersReducedMotion(): boolean {
	return typeof window !== "undefined"
		&& typeof window.matchMedia === "function"
		&& window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function transitionDurationMs(): number {
	if (typeof window === "undefined") return 0;
	const raw = getComputedStyle(document.documentElement).getPropertyValue("--lh-duration-300").trim();
	const parsed = Number.parseFloat(raw);
	return Number.isFinite(parsed) && parsed >= 0 ? (raw.endsWith("s") && !raw.endsWith("ms") ? parsed * 1000 : parsed) : 300;
}

function insetClipForRect(origin: ComposerOriginRect | null, frame?: HTMLElement | null): string {
	if (!origin || typeof window === "undefined") return "inset(0px 0px 0px 0px round 0px)";
	const frameRect = frame?.getBoundingClientRect();
	const hasFrameRect = frameRect !== undefined && frameRect.width > 0 && frameRect.height > 0;
	const boundsTop = hasFrameRect ? frameRect.top : 0;
	const boundsLeft = hasFrameRect ? frameRect.left : 0;
	const boundsRight = hasFrameRect ? frameRect.right : window.innerWidth;
	const boundsBottom = hasFrameRect ? frameRect.bottom : window.innerHeight;
	const top = Math.max(0, origin.top - boundsTop);
	const left = Math.max(0, origin.left - boundsLeft);
	const right = Math.max(0, boundsRight - origin.right);
	const bottom = Math.max(0, boundsBottom - origin.bottom);
	return `inset(${top}px ${right}px ${bottom}px ${left}px round ${origin.radius})`;
}

type OverlayPhase = "loading" | "ready" | "models-needed" | "error" | "committing";

interface CanonicalCommitPayload {
	draftId: string;
	subject: string;
	topics: TopicDraft[];
	styleId?: string;
}

async function readErrorEnvelope(res: Response, fallback: string): Promise<{ error: string; code?: string }> {
	try {
		const data = await res.json() as { error?: unknown; code?: unknown };
		return {
			error: typeof data?.error === "string" && data.error.trim() ? data.error : fallback,
			code: typeof data?.code === "string" ? data.code : undefined,
		};
	} catch {
		return { error: fallback };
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
	const frameRef = useRef<HTMLDivElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);
	const [frameNode, setFrameNode] = useState<HTMLDivElement | null>(null);
	const [contentNode, setContentNode] = useState<HTMLDivElement | null>(null);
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
	const [closing, setClosing] = useState(false);
	const openAnimatedRef = useRef(false);
	const openingOriginRef = useRef(origin);
	const animationsRef = useRef<Animation[]>([]);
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
	}, [onModelsNeeded, getOriginRect, onCloseComplete]);

	const [phase, setPhase] = useState<OverlayPhase>("loading");
	const [draft, setDraft] = useState<SplitDraft | null>(null);
	const [subject, setSubject] = useState("");
	const [topics, setTopics] = useState<OutlineTopicItem[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [commitError, setCommitError] = useState<string | null>(null);
	const [commitConflict, setCommitConflict] = useState(false);
	const [commitLocked, setCommitLocked] = useState(false);
	const [refineInstruction, setRefineInstruction] = useState("");
	const [refining, setRefining] = useState(false);
	const [refineError, setRefineError] = useState<string | null>(null);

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
		setCommitError(null);
		setCommitConflict(false);
		setCommitLocked(false);
		setRefineError(null);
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
			setError(err instanceof Error && err.message ? err.message : "Could not plan topics.");
			setPhase("error");
		}
	}, [deleteDraftBestEffort, cancelInFlightRefine]);

	const cancelActiveAnimations = useCallback(() => {
		for (const animation of animationsRef.current) animation.cancel();
		animationsRef.current = [];
	}, []);

	// Reset state and kick off planning once per opening (deferred by a microtask
	// so React StrictMode's mount-cleanup-remount cycle issues only one /plan).
	useEffect(() => {
		if (!open) return;
		let cancelled = false;
		const attempts = planAttemptRef;
		const aborts = planAbortRef;
		const refineAttempts = refineAttemptRef;
		const refineAborts = refineAbortRef;
		closingRef.current = false;
		draftIdRef.current = null;
		commitAttemptedRef.current = false;
		committingRef.current = false;
		lockedCommitRef.current = null;
		draftVersionRef.current = 0;
		manualEditsRef.current = { subject: false, rows: new Map() };
		topicsRef.current = [];
		queueMicrotask(() => {
			if (cancelled || closingRef.current) return;
			void runPlan();
		});
		return () => {
			cancelled = true;
			attempts.current++;
			aborts.current?.abort();
			refineAttempts.current++;
			refineAborts.current?.abort();
			refineAborts.current = null;
		};
	}, [open, runPlan]);

	// Opening transform from measured composer rect to full viewport.
	// Waits for HostDialog's portal frame and content refs to mount, runs once
	// per opening (not on parent rerenders), and still replays cleanly under
	// StrictMode because openAnimatedRef is only latched upon completion.
	useLayoutEffect(() => {
		if (!open || !frameNode || !contentNode || openAnimatedRef.current || closingRef.current) return;
		cancelActiveAnimations();
		const full = "inset(0px 0px 0px 0px round 0px)";
		const duration = prefersReducedMotion() ? 0 : transitionDurationMs();
		if (duration <= 0 || typeof frameNode.animate !== "function") {
			frameNode.style.clipPath = full;
			contentNode.style.opacity = "1";
			openAnimatedRef.current = true;
			return;
		}
		const openingOrigin = openingOriginRef.current;
		if (!openingOrigin) {
			frameNode.style.clipPath = full;
			const fade = contentNode.animate(
				[{ opacity: 0 }, { opacity: 1 }],
				{ duration, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: "both" },
			);
			const active = [fade];
			animationsRef.current = active;
			fade.addEventListener("finish", () => {
				if (animationsRef.current !== active) return;
				contentNode.style.opacity = "1";
				fade.cancel();
				animationsRef.current = [];
				openAnimatedRef.current = true;
			});
			return () => {
				fade.cancel();
				if (animationsRef.current === active) animationsRef.current = [];
			};
		}
		const compact = insetClipForRect(openingOrigin, frameNode);
		const track = frameNode.animate(
			[{ clipPath: compact }, { clipPath: full }],
			{ duration, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: "both" },
		);
		const fade = contentNode.animate(
			[{ opacity: 0 }, { opacity: 0, offset: 0.55 }, { opacity: 1 }],
			{ duration, fill: "both" },
		);
		const active = [track, fade];
		animationsRef.current = active;
		track.addEventListener("finish", () => {
			if (animationsRef.current !== active) return;
			frameNode.style.clipPath = full;
			contentNode.style.opacity = "1";
			track.cancel();
			fade.cancel();
			animationsRef.current = [];
			openAnimatedRef.current = true;
		});
		return () => {
			track.cancel();
			fade.cancel();
			if (animationsRef.current === active) animationsRef.current = [];
		};
	}, [open, frameNode, contentNode, cancelActiveAnimations]);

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
		const content = contentRef.current;
		const targetOrigin = getOriginRectRef.current() ?? openingOriginRef.current;
		const duration = committed || prefersReducedMotion() ? 0 : transitionDurationMs();
		if (!frame || !content || duration <= 0 || typeof frame.animate !== "function") {
			onCloseCompleteRef.current(committed);
			return;
		}
		cancelActiveAnimations();
		if (!targetOrigin) {
			const fade = content.animate(
				[{ opacity: 1 }, { opacity: 0 }],
				{ duration, easing: "cubic-bezier(0.4, 0, 0.2, 1)", fill: "both" },
			);
			const active = [fade];
			animationsRef.current = active;
			fade.addEventListener("finish", () => {
				if (animationsRef.current !== active) return;
				fade.cancel();
				animationsRef.current = [];
				onCloseCompleteRef.current(committed);
			});
			return;
		}
		const target = insetClipForRect(targetOrigin, frame);
		const full = "inset(0px 0px 0px 0px round 0px)";
		const track = frame.animate(
			[{ clipPath: full }, { clipPath: target }],
			{ duration, easing: "cubic-bezier(0.4, 0, 0.2, 1)", fill: "both" },
		);
		const fade = content.animate(
			[{ opacity: 1 }, { opacity: 0, offset: 0.25 }, { opacity: 0 }],
			{ duration, fill: "both" },
		);
		const active = [track, fade];
		animationsRef.current = active;
		track.addEventListener("finish", () => {
			if (animationsRef.current !== active) return;
			track.cancel();
			fade.cancel();
			animationsRef.current = [];
			onCloseCompleteRef.current(committed);
		});
	}, [cancelActiveAnimations, cancelInFlightRefine, deleteDraftBestEffort]);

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
					onModelsNeededRef.current();
					return;
				}
				setRefineError(parsed.error);
				return;
			}
			const body = await res.json() as { draft?: SplitDraft };
			if (controller.signal.aborted || attempt !== refineAttemptRef.current || sentVersion !== draftVersionRef.current) return;
			if (!body?.draft?.draftId || !Array.isArray(body.draft.topics) || body.draft.topics.length === 0) {
				setRefineError("The planner returned an empty topic outline.");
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
		} catch (err) {
			if (controller.signal.aborted || attempt !== refineAttemptRef.current || sentVersion !== draftVersionRef.current) return;
			setRefineError(err instanceof Error && err.message ? err.message : "Could not refine topics.");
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
					className="fixed inset-0 h-dvh w-screen overflow-hidden bg-card text-foreground"
				/>
			}
		>
			<div
				ref={setContentElement}
				inert={closing}
				aria-hidden={closing || undefined}
				className={cn("h-full overflow-y-auto overscroll-contain", closing && "pointer-events-none")}
			>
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
									<p role="alert" data-testid="topic-split-refine-error" className="text-sm text-destructive">
										{refineError}
									</p>
								)}
							</form>
						}
					/>
				) : (
					<div className="mx-auto flex w-full max-w-[48rem] flex-col px-4 pt-[clamp(1.5rem,7dvh,4rem)] pb-6">
						<header className="flex items-center justify-between gap-2 pb-4">
							<h2 ref={headingRef} tabIndex={-1} className="font-title text-[clamp(1.5rem,5vw,2.25rem)] leading-tight tracking-tight text-foreground outline-none">
								{phase === "loading" ? "Planning topics…" : phase === "models-needed" ? "Model setup required" : "Could not plan topics"}
							</h2>
							<HostCloseButton
								aria-label="Close topic outline"
								data-testid="topic-split-close"
								onClick={() => void requestClose()}
								className="size-9 rounded-md border border-border text-muted-foreground hover:bg-accent hover:text-foreground"
							/>
						</header>

						<div className="border-y border-border py-8">
							{phase === "loading" ? (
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
		</HostDialog>
	);
}
