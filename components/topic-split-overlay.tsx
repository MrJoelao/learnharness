"use client";

import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { ArrowUpIcon, CornerDownLeftIcon, FileTextIcon, MicIcon, PaperclipIcon } from "lucide-react";
import { AnimatePresence, motion, MotionConfig, useReducedMotion } from "motion/react";
import { Value } from "typebox/value";
import { BrailleSpinner } from "@/components/braille-spinner";
import { HostCloseButton } from "@/components/host-close-button";
import { HostContentRootContext } from "@/components/host-content-root";
import { INTERACTION_LAYER_Z_BASE } from "@/components/host-dialog";
import { InteractionLayerOwner, useInteractionLayer } from "@/components/interaction-layers";
import { PlanModelControl, usePlanModelDefault } from "@/components/plan-model-control";
import { createTextDraft } from "@/components/text-draft";
import { PlanChatComposer } from "@/components/topic-split-chat/composer";
import { PlanChatTurnView } from "@/components/topic-split-chat/turn";
import { TopicSplitOutline, type OutlineTopicItem } from "@/components/topic-split-outline";
import { useTeachingStyles } from "@/components/teaching-style-picker";
import { announceTopicSplitToast, formatTopicSplitToast } from "@/components/topic-split-toast";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { MAX_PLAN_CHAT_TURNS, planChatResponseSchema, type EffectiveModelSpec, type PlanChatTurn, type SplitDraft, type TopicDraft } from "@/src/core";

import { applyRefineDraftResult, buildRefineRequestBody, readErrorEnvelope, sanitizeClientErrorMessage } from "@/components/topic-split-chat/requests";
import type { ComposerOriginRect } from "@/components/topic-split-origin";

import { morphDurationMs } from "@/components/topic-split-geometry";
import { useTopicSplitMotion } from "@/components/use-topic-split-motion";

export { applyRefineDraftResult, buildRefineRequestBody } from "@/components/topic-split-chat/requests";
export { measureMainPaneBounds, type MainPaneBounds } from "@/components/topic-split-geometry";

const PINNED_CLOSE_INSET_REM = 0.75;

type OverlayPhase = "intro" | "loading" | "ready" | "models-needed" | "error" | "committing";

interface CanonicalCommitPayload {
	draftId: string;
	subject: string;
	topics: TopicDraft[];
	styleId?: string;
}

export interface TopicSplitOverlayProps {
	open: boolean;
	onMounted?: () => void;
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
	onMounted,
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
	useLayoutEffect(() => onMounted?.(), [onMounted]);
	const [initialPlan] = useState(resumePlan);
	const router = useRouter();
	const contentRoot = useContext(HostContentRootContext);
	const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
	const popupRef = useRef<HTMLDivElement>(null);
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
	const [closing, setClosing] = useState(false);
	const planInputsRef = useRef({ mode, targetGroupId, targetGroupName, files, instructions });
	const planAttemptRef = useRef(0);
	const refineAttemptRef = useRef(0);
	const draftVersionRef = useRef(0);
	const modelsNotifiedRef = useRef(false);
	const onModelsNeededRef = useRef(onModelsNeeded);
	const topicsRef = useRef<OutlineTopicItem[]>(initialPlan?.topics ?? []);

	useLayoutEffect(() => {
		onModelsNeededRef.current = onModelsNeeded;
	}, [onModelsNeeded]);

	const [phase, setPhase] = useState<OverlayPhase>(initialPlan ? "ready" : "intro");
	const [draft, setDraft] = useState<SplitDraft | null>(initialPlan?.draft ?? null);
	const [subject, setSubjectState] = useState(initialPlan?.subject ?? "");
	const subjectRef = useRef(subject);
	const setSubject = useCallback((value: string) => {
		subjectRef.current = value;
		setSubjectState(value);
	}, []);
	const [topics, setTopics] = useState<OutlineTopicItem[]>(initialPlan?.topics ?? []);
	const [error, setError] = useState<string | null>(null);
	const [planCanSwitchModel, setPlanCanSwitchModel] = useState(false);
	const [commitError, setCommitError] = useState<string | null>(null);
	const [commitConflict, setCommitConflict] = useState(false);
	const [commitLocked, setCommitLocked] = useState(false);
	const [instructionDraft] = useState(() => createTextDraft(initialPlan?.instruction ?? ""));
	const hasInstruction = useSyncExternalStore(instructionDraft.subscribe, instructionDraft.hasText, instructionDraft.hasText);
	const [hasSentMessage, setHasSentMessage] = useState(initialPlan?.hasSentMessage ?? false);
	const chatExpanded = hasSentMessage || hasInstruction;
	const strongModel = usePlanModelDefault();
	const [planModel, setPlanModel] = useState<EffectiveModelSpec | undefined>(initialPlan?.model);
	const planModelTrigger = useRef<HTMLButtonElement>(null);
	const [conversation, setConversation] = useState<PlanChatTurn[]>(initialPlan?.conversation ?? []);
	const [pendingTurn, setPendingTurn] = useState<{ instruction: string; editing: boolean } | null>(null);
	const refining = pendingTurn !== null;
	const [selectedPlanStyleId, setSelectedPlanStyleId] = useState(initialPlan?.styleId);
	const transcriptRef = useRef<HTMLDivElement>(null);
	const composerRef = useRef<HTMLTextAreaElement>(null);
	const [refineError, setRefineError] = useState<string | null>(null);
	const [refineCanSwitchModel, setRefineCanSwitchModel] = useState(false);
	const { startStyleId } = useTeachingStyles(!styleId, styleId);
	const planStyleId = selectedPlanStyleId ?? startStyleId ?? styleId;
	const reduceMotion = useReducedMotion();
	const [layoutDuration] = useState(() => morphDurationMs() / 1000);
	const ready = phase === "ready" || phase === "committing";
	const { frameRef, motionRef, closeButtonRef, composerChromeRef, composerMetaRef, composerDividerRef, originGhostRef, scrimRef, scrimCardRef,
		setFrameElement, setContentElement, scrollbarOffset, animateClose, cancelActiveAnimations } = useTopicSplitMotion({
		open, origin, contentRoot, closingRef, getOriginRect, onCloseComplete,
	});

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
		instructionDraft.set("");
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
	}, [instructionDraft, deleteDraftBestEffort, cancelInFlightRefine, setSubject]);


	useEffect(() => {
		if (!open) return;
		const attempts = planAttemptRef;
		const aborts = planAbortRef;
		const refineAttempts = refineAttemptRef;
		const refineAborts = refineAbortRef;
		closingRef.current = false;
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
				instruction: instructionDraft.get(), hasSentMessage, model: planModel, styleId: selectedPlanStyleId,
			});
		} else {
			onSavePlan?.(planInputsRef.current.files, null);
			if (!committed) deleteDraftBestEffort(draftIdRef.current);
		}
		animateClose(committed);
	}, [instructionDraft, animateClose, cancelInFlightRefine, deleteDraftBestEffort, onSavePlan, draft, subject, conversation, hasSentMessage, planModel, selectedPlanStyleId]);

	const requestClose = useCallback(() => {
		if (committingRef.current || phase === "committing" || closingRef.current) return "blocked" as const;
		finishClose(false);
		return "closed" as const;
	}, [phase, finishClose]);

	const runRefine = useCallback(async (text: string, editIndex?: number) => {
		if (closingRef.current || committingRef.current || refineAbortRef.current || !draft || phase !== "ready" || commitLocked || commitConflict) return;
		const instruction = text.trim();
		const history = editIndex === undefined ? conversation : conversation.slice(0, editIndex);
		if (!instruction) return;
		const attempt = ++refineAttemptRef.current;
		const sentVersion = draftVersionRef.current;
		const sentSubject = subjectRef.current;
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
		setPendingTurn({ instruction, editing: editIndex !== undefined });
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
			if (editIndex === undefined) instructionDraft.set((current) => current.trim() === instruction ? "" : current);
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
	}, [instructionDraft, draft, phase, commitLocked, commitConflict, setSubject, conversation, planStyleId, planModel]);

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
		const cleanSubject = subjectRef.current.trim();
		if (selected.length === 0 || !cleanSubject) return;
		const payload: CanonicalCommitPayload = {
			draftId: draft.draftId,
			subject: cleanSubject,
			topics: selected,
			...(planStyleId ? { styleId: planStyleId } : {}),
		};
		void executeCommit(payload);
	}, [draft, phase, commitConflict, topics, planStyleId, executeCommit]);

	const handleSubjectChange = useCallback((next: string) => {
		if (closingRef.current) return;
		markLocalDraftChange();
		setSubject(next);
	}, [markLocalDraftChange, setSubject]);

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
	}, [portalTarget, closeButtonRef, frameRef]);

	const transcriptTurns = useMemo(() => conversation.map(({ instruction, reply }, index) => (
		<PlanChatTurnView
			key={index}
			instruction={instruction}
			reply={reply}
			locked={refineDisabled || refining || closing}
			hasFollowing
			edit={async (text) => await runRefine(text, index) ? null : "Message was not replaced. Try again."}
			remove={async () => {
				if (refineAbortRef.current || committingRef.current || closingRef.current) return "Wait for the current action to finish.";
				setConversation((history) => history.slice(0, index));
				composerRef.current?.focus({ preventScroll: true });
				return null;
			}}
		/>
	)), [conversation, refineDisabled, refining, closing, runRefine]);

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
					className="pointer-events-auto fixed origin-top-left overflow-hidden border border-transparent bg-card text-foreground"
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
									hasSubject={subject.trim().length > 0}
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
											{transcriptTurns}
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
								<PlanChatComposer instruction={instructionDraft} composerRef={composerRef} planModelTrigger={planModelTrigger}
									model={planModel ?? strongModel} onModelChange={setPlanModel} hasConversation={conversation.length > 0}
									reduceMotion={reduceMotion} chatExpanded={chatExpanded} refining={refining} closing={closing}
									refineDisabled={refineDisabled} refineError={refineError} refineCanSwitchModel={refineCanSwitchModel}
									runRefine={runRefine} cancelInFlightRefine={cancelInFlightRefine} />
							</section>
						</div>
					</div>
				) : (
					<div className="relative flex h-full min-h-full w-full flex-col overflow-hidden">
						{/* Blurred preview of Screen #2 (full-screen outline) */}
						<div aria-hidden="true" className="pointer-events-none flex flex-1 flex-col pt-14 opacity-70 select-none">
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
								<PlanModelControl selected={strongModel} disabled preview />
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
