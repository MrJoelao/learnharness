"use client";

import type React from "react";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ViewReaderRef } from "./session-view-readers";
import { ChevronRightIcon } from "lucide-react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { joinDictation, useDictationTarget } from "@/components/dictation";
import { useEnterSubmits } from "@/components/enter-submits";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { afterPathInputComposition, isPathInputComposing, PathInput } from "@/components/path-input";
import { restoreSubmittedText, type PrepareThinkingSubmission } from "./plugin-submission-adapters";
import { LearnerImageStrip, useLearnerImageClipboard } from "./learner-image-clipboard";
import { ChatWidgetsContext } from "@/components/widgets/inline-widget";
import { CheckWidget, REGISTRATION_GRACE_MS, useCheckCard, useWidgetAnswer } from "@/components/widgets/widget-check";
import { useAppearance } from "@/components/settings/appearance";
import { cn } from "@/lib/utils";
import { jsonEqual, parseProblemWidget, type WidgetAnswer } from "@/src/core";

/**
 * The practice dock (practice sessions, owner design 2026-10-04): an
 * ACTIVE problem replaces the chat composer — the persistent bottom blob
 * morphs into the problem. The agent's statement above; the learner's
 * half below — "Your thinking", a labeled field with ONE Send button
 * (owner round 2, 2026-10-05): Enter sends, Shift+Enter makes a newline.
 * There are no lanes — whether a submission claims an answer is apparent
 * from the thinking itself; the agent reads it. One problem may carry
 * many submissions; each starts a turn.
 *
 * Collapse (scroll-up → slim bar) is owned by the DockOverlay; this
 * component is content only, and the expanded form stays MOUNTED while
 * collapsed (hidden) so a half-written trace survives scrolling.
 *
 * The commitment (modelSolution, decisionPoints, …) rides the tool call's
 * arguments and is NOT rendered here — only the statement is the
 * learner's. Esc dismisses the problem (the layered-Esc chain; the
 * confirm dialog then the silent route) — claimed by the page, not here.
 */

export interface PracticeDockProps {
	viewReader?: ViewReaderRef<string>;
	/** The active problem's tool-call id (submissions target it). */
	problemCallId: string;
	/** The pose's arguments — only the statement is the learner's (the
	 *  mode badge would edge toward announcing the target; dropped). */
	input: { statement: string; widget?: unknown; answerFormat?: unknown };
	/** The answer last submitted through the problem's widget: the widget shows
	 *  it again, still editable, whenever it is mounted afresh. */
	restoreAnswer?: WidgetAnswer;
	/** Collapse state, owned by the DockOverlay. */
	expanded: boolean;
	onExpand: () => void;
	/** text — POST {type:"thinking"} (one lane; the register is read from the text). */
	onSubmit: (text: string, widgetAnswer?: WidgetAnswer) => void;
	onPrepareSubmission?: PrepareThinkingSubmission;
	/** Host-owned alternative editor. The native statement/thinking/controls stay shared. */
	customInput?: {
		editor: ReactNode;
		thinking: string;
		onThinkingChange(value: string): void;
		ready: boolean;
		prepare: PrepareThinkingSubmission;
	};
	hasPendingInput?: boolean;
	preparing?: boolean;
	/** Escape in the thinking field stops dictation (threaded from the page). */
	onEscape?: () => void;
	/** Compaction is running for this chat (owner round 14): the thinking
	 *  POST would block on the server's compaction gate — disable submit
	 *  and say so in the hint row. The server registry is the real gate;
	 *  this is the affordance. */
	compactionRunning?: boolean;
}

export function PracticeDock({ viewReader, problemCallId, input, restoreAnswer, expanded, onExpand, onSubmit, onPrepareSubmission, customInput, hasPendingInput = false, preparing = false, onEscape, compactionRunning = false }: PracticeDockProps) {
	const controller = useOptionalInteractionLayers();
	const clipboard = useLearnerImageClipboard(Boolean(expanded && onPrepareSubmission && !customInput));
	const rootRef = useRef<HTMLElement>(null);
	const [nativeThinking, setNativeThinking] = useState("");
	const custom = useRef(customInput); custom.current = customInput;
	const thinking = customInput ? customInput.thinking : nativeThinking;
	const setThinking = (value: string) => { if (custom.current) custom.current.onThinkingChange(value); else setNativeThinking(value); };
	// Ref MIRRORS the field ("nothing gets lost", the question-dock
	// discipline): a submit resuming after `await finishDictation()` reads
	// the tail, never a stale closure.
	const thinkingRef = useRef(thinking); thinkingRef.current = thinking;
	const editRevision = useRef(0);
	const inputRef = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		if (!viewReader) return;
		const read = () => thinkingRef.current;
		viewReader.current = read;
		return () => { if (viewReader.current === read) viewReader.current = null; };
	}, [viewReader]);

	useDictationTarget(
		useCallback(
			(t: string) => {
				const v = joinDictation(thinkingRef.current, t);
				thinkingRef.current = v; editRevision.current++;
				setThinking(v);
			},
			[],
		),
		true,
	);

	useLayoutEffect(() => { viewReader?.changed?.(); }, [viewReader, thinking]);
	const chat = useContext(ChatWidgetsContext);
	const widget = useMemo(() => (customInput ? undefined : parseProblemWidget(input)), [customInput, input]);
	const submit = (widgetAnswer?: WidgetAnswer) => {
		if (compactionRunning || preparing) return;
		const prepare = customInput?.prepare ?? onPrepareSubmission;
		if (prepare) {
			if (customInput ? !customInput.ready : (!widgetAnswer && !thinkingRef.current.trim() && !hasPendingInput && !clipboard.images.length)) return;
			let capturedRevision = editRevision.current;
			prepare(() => { capturedRevision = editRevision.current; return customInput ? thinkingRef.current : thinkingRef.current.trim(); }, captured => {
				if (isPathInputComposing(inputRef.current) || editRevision.current !== capturedRevision || (customInput ? thinkingRef.current : thinkingRef.current.trim()) !== captured) return;
				const previous = thinkingRef.current;
				thinkingRef.current = "";
				setThinking("");
				return settled => afterPathInputComposition(inputRef.current, () => {
					thinkingRef.current = restoreSubmittedText(previous, thinkingRef.current);
					setThinking(thinkingRef.current);
					settled();
				});
			}, customInput ? undefined : clipboard.capture, widgetAnswer);
			return;
		}
		const text = thinkingRef.current.trim();
		if (text.length === 0 && !widgetAnswer) return;
		thinkingRef.current = "";
		setThinking("");
		onSubmit(text, widgetAnswer);
	};

	/* The widget's answer rides the one send. The "YOUR THINKING" label
	 * switches it: by default (sendWidgetWithThinking) it is on for a ready
	 * answer that differs from the last one sent; a click overrides that
	 * until the widget's answer or the last sent one changes. */
	const { sendWidgetWithThinking } = useAppearance().appearance;
	const [readyAnswer, setReadyAnswer] = useState<WidgetAnswer | null>(null);
	const answerKey = readyAnswer ? `${JSON.stringify(readyAnswer.value)}\u0000${JSON.stringify(restoreAnswer?.value ?? null)}` : null;
	const [override, setOverride] = useState<{ key: string; attach: boolean } | null>(null);
	const autoAttach = sendWidgetWithThinking && !(readyAnswer && restoreAnswer && jsonEqual(readyAnswer.value, restoreAnswer.value));
	const attachAnswer = widget && readyAnswer && answerKey && (override?.key === answerKey ? override.attach : autoAttach) ? readyAnswer : undefined;
	const toggleAttach = () => { if (answerKey) setOverride({ key: answerKey, attach: !attachAnswer }); };
	const submitThinking = () => submit(customInput ? undefined : attachAnswer);

	/* ENTER SUBMITS FROM ANYWHERE (owner round 6, 2026-10-05): dictation
	 * means the field is often never focused — the window-level Enter
	 * (typing surfaces and buttons excluded) submits the trace. Mounted
	 * while the dock is — collapsed bar included (the trace survives). */
	useEnterSubmits(() => submitThinking(), rootRef);

	/* ── the collapsed bar ── */
	const bar = (
			<button
				ref={element => { if (!customInput) rootRef.current = element; }}
				type="button"
				data-testid="practice-dock-bar"
				onClick={onExpand}
				className="flex w-full cursor-pointer items-center gap-2 px-4 py-3 text-left text-sm text-muted-foreground transition-colors hover:text-foreground"
			>
				<ChevronRightIcon className="size-4 shrink-0 rotate-90" />
				<span className="font-medium">Problem</span>
				<span className="min-w-0 flex-1 truncate">{input.statement}</span>
			</button>
		);
	// A widget stays mounted while folded (its unsent edits and frame survive), invisible like the teacher dock's.
	if (!expanded && !customInput && !widget) return bar;

	/* ── the expanded form ── */
	return (
		<div ref={element => { rootRef.current = element; }} data-testid="practice-dock" data-problem={problemCallId}>
			{!expanded && bar}
			<div className={expanded ? undefined : "invisible h-0 overflow-hidden"}>
			{/* The agent's half: the 'Problem' eyebrow (mirroring the quiz
			    cards' label row — owner round, 2026-10-05) + the statement,
			    markdown + LaTeX rendered, capped by the measured column
			    (--dock-max-h; the old fixed 40vh cut long problems short). */}
			<div data-dock-scroll-area="" className="max-h-[var(--dock-max-h,40vh)] overflow-y-auto overscroll-contain px-4 pt-3 pb-2">
				<div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Problem</div>
				<div className="lh-prose text-[15px]">
					<ToolContentResponse>{input.statement}</ToolContentResponse>
				</div>
				{widget && chat && !customInput && (
					<PracticeWidget chat={chat} problemCallId={problemCallId} widget={widget} restoreAnswer={restoreAnswer} onReadyAnswer={setReadyAnswer} />
				)}
			</div>

			{customInput?.editor}

			{/* The learner's half: Enter SENDS (owner round 2, 2026-10-05);
			    Shift+Enter makes a newline — less to decide about. */}
			<div
				data-testid="practice-thinking-field"
				className="m-1.5 rounded-(--lh-radius-2xl-in6) border border-border lh-field transition-colors focus-within:border-primary/50"
			>
				{widget && readyAnswer ? (
					<button
						type="button"
						data-testid="practice-attach-toggle"
						aria-pressed={Boolean(attachAnswer)}
						onClick={toggleAttach}
						className="block cursor-pointer px-2.5 pt-2 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground"
					>
						{attachAnswer ? "YOUR THINKING + ANSWER" : "YOUR THINKING"}
					</button>
				) : (
					<div className="px-2.5 pt-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
						YOUR THINKING
					</div>
				)}
				<LearnerImageStrip clipboard={clipboard} />
				<PathInput
					ref={inputRef}
					onPasteImages={clipboard.onPasteImages}
					value={thinking}
					onValueChange={(value) => {
						thinkingRef.current = value; editRevision.current++;
						setThinking(value);
					}}
					onKeyDown={(e) => {
						if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
						// Esc ends dictation — stopPropagation claims it (the
						// keyboard machine) so the window chain doesn't also fire.
						if (e.key === "Escape" && onEscape) {
							controller?.claimEscape(e);
							e.preventDefault();
							e.stopPropagation();
							onEscape();
							return;
						}
						// Enter SENDS — the single lane (owner round 2, 2026-10-05);
						// Shift+Enter is the newline, ⌘/Ctrl+Enter the chord too.
						if (e.key === "Enter" && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
							e.preventDefault();
							submitThinking();
						}
					}}
					placeholder="Work here, think out loud."
					className={cn(
						"field-sizing-content lh-input max-h-64 min-h-16 w-full resize-none bg-transparent px-2.5 pb-2 outline-none placeholder:text-muted-foreground",
					)}
				/>
				{/* The submit row (owner round 4, 2026-10-05): IDENTICAL to the
				    question dock's — hint left, the SAME Button (h-9, px-3.5),
				    one p-1 row. Corner radii concentric: shell 16 − m-1.5 (6) =
				    field 10 − p-1 (4) = button 6. */}
				<div className="flex items-center justify-between gap-2 p-1">
					<span aria-hidden className="pl-1.5 text-xs text-muted-foreground">
						{compactionRunning ? "compacting session…" : "↵ submits · ⇧↵ newline"}
					</span>
					<Button
						type="button"
						data-testid="practice-send"
						disabled={(customInput ? !customInput.ready : (!thinking.trim() && !hasPendingInput && !clipboard.images.length && !attachAnswer)) || compactionRunning || preparing}
						onClick={() => submitThinking()}
						className="ml-auto h-9 rounded-(--lh-radius-2xl-in10) px-3.5 text-sm font-medium"
					>
						{customInput ? "Submit" : attachAnswer ? (thinking.trim() || clipboard.images.length ? "Submit thinking + answer" : "Submit answer") : "Submit thinking"}
					</Button>
				</div>
			</div>
			</div>
		</div>
	);
}

/** The problem's widget in the learner's half: it reports its ready answer
 *  up, and the thinking send carries it when the label says so. Mounted for
 *  as long as the dock, so the learner's state survives the turns between
 *  submissions. */
function PracticeWidget({ chat, problemCallId, widget, restoreAnswer, onReadyAnswer }: {
	chat: NonNullable<React.ContextType<typeof ChatWidgetsContext>>;
	problemCallId: string;
	widget: NonNullable<ReturnType<typeof parseProblemWidget>>;
	restoreAnswer: WidgetAnswer | undefined;
	/** The answer the widget could send right now, or null. */
	onReadyAnswer: (answer: WidgetAnswer | null) => void;
}) {
	const card = useCheckCard(chat, problemCallId, widget, REGISTRATION_GRACE_MS);
	const { exercise, answer, canSend } = useWidgetAnswer(card, restoreAnswer?.value);
	const ready = canSend ? answer : null;
	useEffect(() => { onReadyAnswer(ready); }, [ready, onReadyAnswer]);
	useEffect(() => () => onReadyAnswer(null), [onReadyAnswer]);
	return (
		<div data-testid="practice-widget">
			<CheckWidget card={card} exercise={exercise} />
		</div>
	);
}
