"use client";

/**
 * The `widget_check` exercise: a question answered by interacting with a
 * widget. The widget is the one the server builds from the call (identity:
 * widgetCheckId), run in the same sandboxed card as an inline widget; it
 * reports its answer to the host (`widget-answer`), and the host owns the
 * summary, the Send button and the result — never the iframe.
 *
 * Pending, it lives in the question dock; answered, in the transcript as a
 * read-only replay (the widget locked, the verdict and the explanation).
 */

import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { MalformedQuestion } from "@/components/malformed-question";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { PathInput } from "@/components/path-input";
import { ThinkingBlock } from "@/components/thinking-block";
import { StatusBadge } from "@/components/ui/status-badge";
import { useDisclosure } from "@/components/disclosure-store";
import { QC_LABEL, QC_QUESTION, QuestionDockBar, questionCardLabel } from "@/components/question-dock";
import { STACKED_AREA_PAD } from "@/components/question-layout";
import { ChatWidgetsContext, loadedCardState, useWidgetThemeCss } from "@/components/widgets/inline-widget";
import { useWidgetRecord, type ChatWidgets } from "@/components/widgets/use-widget-record";
import type { WidgetLoad } from "@/components/widgets/widget-load";
import { WidgetCard, type WidgetCardState } from "@/components/widgets/widget-card";
import type { WidgetExercise } from "@/components/widgets/widget-frame";
import { cn } from "@/lib/utils";
import {
	MAX_WIDGET_RETRIES,
	buildWidgetAnswer,
	parseWidgetCheckInput,
	reduceWidgetAnswer,
	widgetCheckId,
	widgetCheckSpecText,
	type QuestionAnswerData,
	type WidgetAnswer,
	type WidgetCheckToolInput,
	type WidgetId,
} from "@/src/core";

/** A fresh call may be asked for before the server has registered it; a
 *  record still unknown after this long is one the server will not build
 *  (it restarted first). */
export const REGISTRATION_GRACE_MS = 4_000;

const MISSING = "This exercise's visualization is no longer available.";

const NO_MESSAGES = () => {};

/** What a call needs to carry a widget exercise: a `widget_check`, or a practice problem with a widget. */
export type ExerciseWidget = Pick<WidgetCheckToolInput, "widget" | "answerFormat">;

/** The call's widget as a card: its record, the live theme, retry and repair. */
export function useCheckCard(chat: ChatWidgets, toolCallId: string, input: ExerciseWidget, graceMs: number) {
	const themeCss = useWidgetThemeCss();
	const [id, setId] = useState<WidgetId | null>(null);
	const [idError, setIdError] = useState<string | undefined>();
	useEffect(() => {
		let live = true;
		widgetCheckId({ chatId: chat.chatId, toolCallId }).then(
			(next) => { if (live) setId(next); },
			(err: unknown) => { if (live) setIdError(err instanceof Error ? err.message : String(err)); },
		);
		return () => { live = false; };
	}, [chat.chatId, toolCallId]);
	const [settled, setSettled] = useState(graceMs === 0);
	useEffect(() => {
		if (settled) return;
		const timer = window.setTimeout(() => setSettled(true), graceMs);
		return () => window.clearTimeout(timer);
	}, [settled, graceMs]);

	const widget = useWidgetRecord(chat, id, settled);
	const specText = useMemo(() => widgetCheckSpecText(input), [input]);
	const load: WidgetLoad = idError !== undefined ? { kind: "error", error: idError }
		: widget.load.kind === "unknown" ? { kind: "error", error: MISSING } : widget.load;
	const record = load.kind === "record" ? load.record : null;
	const failed = record?.status === "failed" ? record : null;
	const retryable = !widget.retriesExhausted && failed?.kind !== "invalid_spec" && (failed?.retries ?? 0) < MAX_WIDGET_RETRIES;
	const state: WidgetCardState = loadedCardState(input.widget.title, specText, load);
	return {
		state,
		themeCss,
		actionError: widget.actionError ?? undefined,
		generation: widget.generation,
		onRetry: id && retryable ? () => void widget.act("retry") : undefined,
		onRepair: id && record?.status === "ready" ? (error: string) => void widget.act("repair", error) : undefined,
	};
}

export function CheckWidget({ card, exercise }: { card: ReturnType<typeof useCheckCard>; exercise: WidgetExercise }) {
	const { state, themeCss, actionError, onRetry, onRepair, generation } = card;
	return (
		<div className="[&>*]:my-0">
			<WidgetCard
				key={state.kind === "ready" ? generation : "pending"}
				state={state}
				themeCss={themeCss}
				actionError={actionError}
				onRetry={onRetry}
				onRepair={onRepair}
				exercise={exercise}
			/>
		</div>
	);
}

// ─── pending: the dock ──────────────────────────────────────────────────────

export function WidgetCheckDock({ toolCallId, input, expanded, onExpand, onSubmit, onSkip, compactionRunning = false }: {
	toolCallId: string;
	input: unknown;
	/** Collapse state, owned by the DockOverlay. */
	expanded: boolean;
	onExpand: () => void;
	onSubmit: (output: QuestionAnswerData) => void;
	onSkip: () => void;
	compactionRunning?: boolean;
}) {
	const chat = useContext(ChatWidgetsContext);
	const parsed = useMemo(() => parseWidgetCheckInput(input), [input]);
	if (!parsed || !chat) return <MalformedQuestion />;
	return (
		<>
			{!expanded && <QuestionDockBar toolName="widget_check" question={parsed.question} onExpand={onExpand} />}
			<div className={expanded ? "dock-variant" : "invisible h-0 overflow-hidden"}>
				<WidgetCheckForm chat={chat} toolCallId={toolCallId} input={parsed} onSubmit={onSubmit} onSkip={onSkip} compactionRunning={compactionRunning} />
			</div>
		</>
	);
}

function WidgetCheckForm({ chat, toolCallId, input, onSubmit, onSkip, compactionRunning }: {
	chat: ChatWidgets;
	toolCallId: string;
	input: WidgetCheckToolInput;
	onSubmit: (output: QuestionAnswerData) => void;
	onSkip: () => void;
	compactionRunning: boolean;
}) {
	const card = useCheckCard(chat, toolCallId, input, REGISTRATION_GRACE_MS);
	const { exercise, answer, canSend: answerable } = useWidgetAnswer(card, undefined);
	// "I don't know" is a toggle, as in the quiz: while on, the widget is set
	// aside (not locked: the kit cannot unlock) and Send sends the gap.
	const [dontKnow, setDontKnow] = useState(false);
	const [thinking, setThinking] = useState("");
	const thinkingRef = useRef("");
	const canSend = (dontKnow || answerable) && !compactionRunning;
	const send = () => {
		if (!canSend) return;
		if (!dontKnow && !answer) return;
		onSubmit(buildWidgetAnswer(input, dontKnow ? null : answer, { thinking: thinkingRef.current }));
	};
	return (
		<div data-testid="widget-check-dock" className="relative">
			<div data-dock-scroll-area="" data-session-find-root="" className={cn("max-h-[var(--dock-max-h,55dvh)] overflow-y-auto overscroll-contain", STACKED_AREA_PAD)}>
				<div className={QC_LABEL}>{questionCardLabel(undefined, "widget", undefined)}</div>
				<div className={QC_QUESTION}>
					<ToolContentResponse>{input.question}</ToolContentResponse>
				</div>
				<div data-testid="widget-check-exercise" inert={dontKnow} className={cn("transition-opacity", dontKnow && "opacity-40")}>
					<CheckWidget card={card} exercise={exercise} />
				</div>
			</div>
			<form
				className="border-t border-border p-1.5"
				onSubmit={(e) => {
					e.preventDefault();
					send();
				}}
			>
				<div data-testid="thinking-field" className="rounded-(--lh-radius-2xl-in6) border border-border lh-field transition-colors focus-within:border-primary/50">
					<div className="px-2.5 pt-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">YOUR THINKING</div>
					<PathInput
						value={thinking}
						onValueChange={(value) => {
							thinkingRef.current = value;
							setThinking(value);
						}}
						onKeyDown={(e) => {
							// The standard chord: Enter sends, Shift+Enter is a newline, ⌘/Ctrl+Enter too.
							if (e.key === "Enter" && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
								e.preventDefault();
								send();
							}
						}}
						placeholder="Why this answer? Whatever comes to mind."
						className="field-sizing-content lh-input max-h-48 min-h-10 w-full resize-none bg-transparent px-2.5 py-2 outline-none placeholder:text-muted-foreground/70"
					/>
					<div className="flex items-center gap-2 p-1 pl-2.5">
						<WidgetAnswerSummary card={card} answer={answer} dontKnow={dontKnow} />
						<Button
							type="button"
							variant="ghost"
							aria-pressed={dontKnow}
							onClick={() => setDontKnow((v) => !v)}
							className={cn("h-9 rounded-(--lh-radius-2xl-in10) border border-dashed px-3 text-sm font-medium", dontKnow ? "border-primary text-foreground" : "border-border text-muted-foreground")}
						>
							I don't know
						</Button>
						<Button type="button" variant="ghost" onClick={onSkip} className="h-9 rounded-(--lh-radius-2xl-in10) px-3 text-sm font-medium text-muted-foreground">
							Skip
						</Button>
						<Button type="submit" disabled={!canSend} className="h-9 rounded-(--lh-radius-2xl-in10) px-3.5 text-sm font-medium">
							Send answer
						</Button>
					</div>
				</div>
			</form>
		</div>
	);
}

/** The answer the shown document has reported. It belongs to the document that
 *  reported it: a retry, repair or rebuild replaces the iframe, and the old
 *  one's answer must not be sent. `restoreValue` is shown again, unlocked, in
 *  each document the exercise loads as. */
export function useWidgetAnswer(card: ReturnType<typeof useCheckCard>, restoreValue: WidgetAnswer["value"] | undefined) {
	const doc = card.state.kind === "ready" ? `${card.generation}\u0000${card.state.html}` : null;
	const [reported, setReported] = useState<{ doc: string | null; answer: WidgetAnswer | null }>({ doc: null, answer: null });
	const answer = reported.doc === doc ? reported.answer : null;
	// Like QuestionDock: the dock stays interactive and a successful send
	// unmounts it (the answered transcript card locks the widget); a refused
	// send leaves the learner able to try again.
	const restoreRef = useRef(restoreValue);
	restoreRef.current = restoreValue;
	const exercise = useMemo<WidgetExercise>(() => ({
		locked: false,
		get restoreValue() { return restoreRef.current; },
		onMessage: (data) => setReported((current) => ({ doc, answer: reduceWidgetAnswer(current.doc === doc ? current.answer : null, data) })),
		onReplace: () => setReported((current) => ({ doc: current.doc, answer: null })),
	}), [doc]);
	// A building record's draft preview is shown, but only a checked document can be answered.
	const verifying = card.state.kind === "ready" && card.state.verifying === true;
	return { exercise, answer, canSend: doc !== null && answer !== null && !verifying };
}

/** The footer line of an answerable exercise: the live answer, or what to do next. */
export function WidgetAnswerSummary({ card, answer, dontKnow = false }: { card: ReturnType<typeof useCheckCard>; answer: WidgetAnswer | null; dontKnow?: boolean }) {
	const verifying = card.state.kind === "ready" && card.state.verifying === true;
	return (
		<p aria-live="polite" aria-atomic="true" data-testid="widget-answer-summary" className="min-w-0 flex-1 text-sm wrap-anywhere">
			{dontKnow ? (
				<>
					<span className="text-muted-foreground">Your answer: </span>
					<span className="font-medium">I don't know</span>
				</>
			) : answer && !verifying ? (
				<>
					<span className="text-muted-foreground">Your answer: </span>
					<span className="font-medium">{answer.summary.trim() || "ready to send"}</span>
				</>
			) : (
				<span className="text-muted-foreground">{footerHint(card.state)}</span>
			)}
		</p>
	);
}

function footerHint(state: WidgetCardState): string {
	switch (state.kind) {
		case "ready": return state.verifying ? "Checking the exercise…" : "Interact with the widget to answer";
		case "building": return "Building the exercise…";
		case "failed": return "This exercise can’t be answered right now";
	}
}

// ─── answered: the transcript replay ────────────────────────────────────────

/** The answered exercise: the widget locked as it was left, the verdict (when
 *  the call carried a correct answer), the submitted summary, the explanation. */
export function WidgetCheckAnswered({ answer, input, toolCallId }: { answer: QuestionAnswerData; input?: unknown; toolCallId?: string }) {
	const chat = useContext(ChatWidgetsContext);
	const parsed = useMemo(() => parseWidgetCheckInput(input), [input]);
	const [whyOpen, setWhyOpen] = useDisclosure("why");
	const lockValue = answer.widget?.value;
	const exercise = useMemo<WidgetExercise>(() => ({ locked: true, lockValue, onMessage: NO_MESSAGES }), [lockValue]);
	return (
		<div className="rounded-xl border bg-card p-4 text-card-foreground" data-testid="answered-widget-card" data-correct={answer.correct === undefined ? undefined : String(answer.correct)}>
			<div className="mb-1 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
				{questionCardLabel(answer.tool, answer.kind, answer.questionType)}
				{answer.correct !== undefined && (answer.correct
					? <StatusBadge text="correct" color="var(--lh-success)" />
					: <StatusBadge text="incorrect" color="var(--lh-error)" />)}
			</div>
			<div className="mb-3 font-medium">
				<ToolContentResponse>{answer.questionText}</ToolContentResponse>
			</div>
			{parsed && chat && toolCallId && <LockedWidget chat={chat} toolCallId={toolCallId} input={parsed} exercise={exercise} />}
			{answer.widget && (
				<div className="mt-3 text-sm wrap-anywhere" data-testid="answered-widget-summary">
					<span className="text-muted-foreground">Your answer: </span>
					<span className="font-medium">{answer.widget.summary.trim() || "sent"}</span>
				</div>
			)}
			{answer.dontKnow && <div className="mt-3 text-sm text-muted-foreground" data-testid="answered-widget-dont-know">Answered “I don't know”.</div>}
			{answer.thinking && <ThinkingBlock testId="your-thinking" label="YOUR THINKING" text={answer.thinking} inCard />}
			{answer.explanation && (
				<div className="mt-2" data-testid="tucked-explanation">
					<button type="button" onClick={() => setWhyOpen((v) => !v)} className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground">
						{whyOpen ? "Hide why" : "Why"}
					</button>
					{whyOpen && (
						<div className="mt-1.5 rounded-lg bg-muted py-2 text-sm text-foreground/50">
							<span className="font-medium text-muted-foreground">Why: </span>
							<ToolContentResponse className="inline [&>p:first-child]:inline [&>p:first-child]:m-0">{answer.explanation}</ToolContentResponse>
						</div>
					)}
				</div>
			)}
		</div>
	);
}

export function LockedWidget({ chat, toolCallId, input, exercise }: { chat: ChatWidgets; toolCallId: string; input: ExerciseWidget; exercise: WidgetExercise }) {
	const card = useCheckCard(chat, toolCallId, input, 0);
	return <CheckWidget card={card} exercise={exercise} />;
}
