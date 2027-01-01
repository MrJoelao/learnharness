"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useSafeRouter } from "@/components/use-safe-router";
import {
	ArrowLeftIcon,
	ArrowRightIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	ChevronUpIcon,
	ClipboardCheckIcon,
	ClockIcon,
	MessageSquareIcon,
	MicIcon,
	SquareIcon,
	XIcon,
} from "lucide-react";
import type {
	AssessmentClarificationMessage,
	AssessmentQuestionGrade,
	AssessmentResponse,
	ClientAssessmentQuestion,
	ClientColdAssessment,
	PracticeMissClass,
} from "@/src/core";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { ConfidenceControl } from "@/components/confidence-rail";
import { joinDictation, useDictation, type Dictation } from "@/components/dictation";
import { HostDialog } from "@/components/host-dialog";
import { SessionStarter } from "@/components/start-session";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const DEFAULT_CONFIDENCE = 50;
const SHELLDESK_METER_CELLS = Array.from({ length: 40 }, (_, index) => index);

function ExamDictationMeter({ dictation }: { dictation: Dictation }) {
	const meterRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const meter = meterRef.current;
		if (!meter) return;
		const bars = Array.from(meter.querySelectorAll("span"));
		const levels = new Uint8Array(bars.length).fill(2);
		const id = window.setInterval(() => {
			const normalized = Math.min(1, Math.max(0, dictation.levelRef.current * 3.5));
			const next = 2 + Math.round(normalized * 14);
			bars.forEach((bar, index) => {
				const height = levels[index + 1] ?? next;
				if (levels[index] !== height) bar.style.scale = `1 ${height / 16}`;
				levels[index] = height;
			});
		}, 60);
		return () => window.clearInterval(id);
	}, [dictation.levelRef]);

	return (
		<div
			role="status"
			aria-label="Recording voice input"
			data-testid="cold-dictation-bar"
			className="lh-shelldesk-dictation-bar flex h-8 min-w-0 flex-1 items-center gap-2"
		>
			<span aria-hidden="true" className="lh-shelldesk-dictation-dot size-1.5 shrink-0 rounded-full bg-destructive" />
			<div ref={meterRef} aria-hidden="true" className="lh-shelldesk-dictation-meter flex h-4 min-w-0 flex-1 items-center gap-[2px]">
				{SHELLDESK_METER_CELLS.map((index) => (
					<span
						key={index}
						className="h-full min-w-0 flex-1 rounded-full bg-destructive/70"
						style={{ scale: "1 0.125", ["--i" as string]: index }}
					/>
				))}
			</div>
		</div>
	);
}

function formatElapsed(seconds: number): string {
	const safe = Math.max(0, Math.floor(seconds));
	const mins = Math.floor(safe / 60);
	const secs = safe % 60;
	return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function emptyResponse(questionId: string): AssessmentResponse {
	return {
		questionId,
		answerText: "",
		thinking: "",
		confidence: DEFAULT_CONFIDENCE,
		dontKnow: false,
		updatedAt: new Date().toISOString(),
	};
}

function isResponseAnswered(resp: AssessmentResponse | undefined): boolean {
	if (!resp) return false;
	if (resp.dontKnow) return true;
	return resp.answerText.trim().length > 0 || Boolean(resp.widgetAnswer);
}

function verdictMeta(verdict: AssessmentQuestionGrade["verdict"]): { label: string; color: string } {
	switch (verdict) {
		case "correct":
			return { label: "Correct", color: "var(--lh-success)" };
		case "partial":
			return { label: "Partial", color: "var(--lh-warning)" };
		case "dont_know":
			return { label: "Don't know", color: "var(--muted-foreground)" };
		case "incorrect":
			return { label: "Incorrect", color: "var(--lh-error)" };
	}
}

function missClassLabel(cls: PracticeMissClass): string | null {
	switch (cls) {
		case "discrimination":
			return "Discrimination";
		case "cue":
			return "Cue";
		case "execution":
			return "Execution";
		case "careless":
			return "Careless";
		case "structural":
			return "Structural";
		default:
			return null;
	}
}

function debriefRowTitle(question: ClientAssessmentQuestion): string {
	if (question.revealedPropositions && question.revealedPropositions.length > 0) {
		return question.revealedPropositions
			.slice(0, 2)
			.map((p) => p.name)
			.join(" · ");
	}
	if (question.revealedTopic) return question.revealedTopic;
	const firstLine = question.prompt.split(/\r?\n/).find((line) => line.trim().length > 0) ?? question.prompt;
	return firstLine.replace(/[`*_#]/g, "").trim();
}

function AssessmentWidgetBox({
	question,
	onAnswer,
}: {
	question: ClientAssessmentQuestion;
	onAnswer: (answer: { summary: string; value: unknown }) => void;
}) {
	const iframeRef = useRef<HTMLIFrameElement>(null);

	useEffect(() => {
		const handler = (event: MessageEvent) => {
			if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
			const data = event.data as { type?: unknown; value?: unknown; summary?: unknown } | null;
			if (!data || typeof data !== "object" || data.type !== "widget-answer") return;
			const summary = typeof data.summary === "string" ? data.summary : JSON.stringify(data.value);
			onAnswer({ value: data.value, summary });
		};
		window.addEventListener("message", handler);
		return () => window.removeEventListener("message", handler);
	}, [onAnswer]);

	if (!question.widget) return null;

	return (
		<div className="grid gap-2 rounded-xl border border-border bg-card p-3">
			<div className="text-xs font-medium text-muted-foreground">{question.widget.title}</div>
			<iframe
				ref={iframeRef}
				title={question.widget.title}
				sandbox="allow-scripts"
				srcDoc={question.widget.html}
				className="h-72 w-full rounded-md border border-border bg-background"
			/>
		</div>
	);
}

export function ColdAssessmentView({
	initialAssessment,
	courseHref,
}: {
	initialAssessment: ClientColdAssessment;
	courseHref?: string;
}) {
	const router = useSafeRouter();
	const [assessment, setAssessment] = useState<ClientColdAssessment>(initialAssessment);
	const [activeIndex, setActiveIndex] = useState(0);
	const [responses, setResponses] = useState<Record<string, AssessmentResponse>>(() => {
		const init: Record<string, AssessmentResponse> = {};
		for (const q of initialAssessment.questions) {
			init[q.id] = initialAssessment.responses[q.id] ?? emptyResponse(q.id);
		}
		return init;
	});
	const [thinkingOpenById, setThinkingOpenById] = useState<Record<string, boolean>>(() => {
		const init: Record<string, boolean> = {};
		for (const q of initialAssessment.questions) {
			const existing = initialAssessment.responses[q.id];
			if (existing?.thinking?.trim()) {
				init[q.id] = true;
			}
		}
		return init;
	});
	const [elapsedSeconds, setElapsedSeconds] = useState(initialAssessment.elapsedSeconds);
	const [confirmOpen, setConfirmOpen] = useState(false);
	const [submitting, setSubmitting] = useState(initialAssessment.status === "grading");
	const [staleGrading, setStaleGrading] = useState(initialAssessment.status === "grading");
	const [submitError, setSubmitError] = useState<string | null>(null);

	const responsesRef = useRef(responses);
	responsesRef.current = responses;
	const elapsedRef = useRef(elapsedSeconds);
	elapsedRef.current = elapsedSeconds;
	const submittingRef = useRef(false);
	const saveTimerRef = useRef<number | null>(null);
	const dictationFieldRef = useRef<"answer" | "thinking">("answer");
	const thinkingInputRef = useRef<HTMLTextAreaElement | null>(null);

	const inProgress = assessment.status === "in_progress";
	const currentQuestion = assessment.questions[activeIndex] ?? assessment.questions[0];
	const currentQuestionRef = useRef(currentQuestion);
	currentQuestionRef.current = currentQuestion;
	const currentResp = currentQuestion ? (responses[currentQuestion.id] ?? emptyResponse(currentQuestion.id)) : null;

	useEffect(() => {
		if (!inProgress) return;
		const interval = window.setInterval(() => {
			if (document.visibilityState === "visible") {
				setElapsedSeconds((s) => s + 1);
			}
		}, 1000);
		return () => window.clearInterval(interval);
	}, [inProgress]);

	useEffect(() => {
		if (assessment.status !== "grading" || submittingRef.current) return;
		let cancelled = false;
		const poll = async () => {
			try {
				const res = await fetch(`/api/assessments/${encodeURIComponent(assessment.id)}`, { cache: "no-store" });
				if (!res.ok) return;
				const data = (await res.json()) as { assessment?: ClientColdAssessment };
				if (cancelled || !data.assessment) return;
				if (data.assessment.status !== "grading") {
					setAssessment(data.assessment);
					setResponses(data.assessment.responses);
					setElapsedSeconds(data.assessment.elapsedSeconds);
					setSubmitting(false);
					setStaleGrading(false);
				}
			} catch {
				// Retry on next poll tick.
			}
		};
		void poll();
		const interval = window.setInterval(() => void poll(), 2500);
		return () => {
			cancelled = true;
			window.clearInterval(interval);
		};
	}, [assessment.id, assessment.status]);

	const flushDraft = useCallback(async (keepalive = false) => {
		if (!inProgress) return;
		try {
			await fetch(`/api/assessments/${encodeURIComponent(assessment.id)}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				keepalive,
				body: JSON.stringify({
					responses: responsesRef.current,
					elapsedSeconds: elapsedRef.current,
				}),
			});
		} catch {
			// Best-effort draft save; next edit or submit will persist.
		}
	}, [assessment.id, inProgress]);

	const scheduleDraftSave = useCallback(() => {
		if (!inProgress) return;
		if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
		saveTimerRef.current = window.setTimeout(() => {
			saveTimerRef.current = null;
			void flushDraft();
		}, 800);
	}, [flushDraft, inProgress]);

	useEffect(() => {
		if (!inProgress) return;
		const flushPending = () => {
			if (saveTimerRef.current !== null) {
				window.clearTimeout(saveTimerRef.current);
				saveTimerRef.current = null;
				void flushDraft(true);
			}
		};
		const onVisibilityChange = () => {
			if (document.visibilityState === "hidden") flushPending();
		};
		window.addEventListener("pagehide", flushPending);
		document.addEventListener("visibilitychange", onVisibilityChange);
		return () => {
			window.removeEventListener("pagehide", flushPending);
			document.removeEventListener("visibilitychange", onVisibilityChange);
			if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
		};
	}, [inProgress, flushDraft]);

	const updateResponse = useCallback(
		(questionId: string, patch: Partial<AssessmentResponse>) => {
			setResponses((prev) => {
				const current = prev[questionId] ?? emptyResponse(questionId);
				return {
					...prev,
					[questionId]: {
						...current,
						...patch,
						updatedAt: new Date().toISOString(),
					},
				};
			});
			scheduleDraftSave();
		},
		[scheduleDraftSave],
	);

	const appendDictation = useCallback(
		(spoken: string) => {
			const q = currentQuestionRef.current;
			if (!q) return;
			const targetField: "answer" | "thinking" =
				q.kind === "widget_check" ? "thinking" : dictationFieldRef.current;
			setResponses((prev) => {
				const current = prev[q.id] ?? emptyResponse(q.id);
				if (targetField === "thinking") {
					return {
						...prev,
						[q.id]: {
							...current,
							thinking: joinDictation(current.thinking, spoken),
							dontKnow: false,
							updatedAt: new Date().toISOString(),
						},
					};
				}
				return {
					...prev,
					[q.id]: {
						...current,
						answerText: joinDictation(current.answerText, spoken),
						dontKnow: false,
						updatedAt: new Date().toISOString(),
					},
				};
			});
			if (targetField === "thinking") {
				setThinkingOpenById((prev) => ({ ...prev, [q.id]: true }));
			}
			scheduleDraftSave();
		},
		[scheduleDraftSave],
	);

	const dictation = useDictation({
		append: appendDictation,
		destination: "explicit",
		disabled: !inProgress || submitting || Boolean(currentResp?.dontKnow),
	});

	const answeredCount = useMemo(
		() => assessment.questions.filter((q) => isResponseAnswered(responses[q.id])).length,
		[assessment.questions, responses],
	);
	const unansweredCount = assessment.questions.length - answeredCount;

	const doSubmit = async () => {
		if (submittingRef.current) return;
		submittingRef.current = true;
		setConfirmOpen(false);
		setSubmitting(true);
		setStaleGrading(false);
		setSubmitError(null);
		if (saveTimerRef.current !== null) {
			window.clearTimeout(saveTimerRef.current);
			saveTimerRef.current = null;
		}
		try {
			await dictation.finish();
			const res = await fetch(`/api/assessments/${encodeURIComponent(assessment.id)}/submit`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					responses: responsesRef.current,
					elapsedSeconds: elapsedRef.current,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { assessment?: ClientColdAssessment; error?: string };
			if (!res.ok || !data.assessment) {
				throw new Error(data.error || "Could not grade assessment.");
			}
			setAssessment(data.assessment);
			setResponses(data.assessment.responses);
			setElapsedSeconds(data.assessment.elapsedSeconds);
		} catch (err) {
			setSubmitError(err instanceof Error ? err.message : "Could not grade assessment.");
		} finally {
			submittingRef.current = false;
			setSubmitting(false);
		}
	};

	const handleSubmitClick = () => {
		if (unansweredCount > 0) {
			setConfirmOpen(true);
		} else {
			void doSubmit();
		}
	};

	if (assessment.status === "graded" && assessment.report) {
		return (
			<ColdAssessmentReportView
				assessment={assessment}
				courseHref={courseHref}
				onUpdateClarifications={(questionId, messages) => {
					setAssessment((prev) => ({
						...prev,
						clarifications: {
							...(prev.clarifications ?? {}),
							[questionId]: messages,
						},
					}));
				}}
			/>
		);
	}

	const activeQuestion = assessment.questions[activeIndex] ?? assessment.questions[0];
	const activeResp = activeQuestion ? (responses[activeQuestion.id] ?? emptyResponse(activeQuestion.id)) : null;
	const total = assessment.questions.length;
	const isLast = activeIndex >= total - 1;
	const thinkingOpen = activeQuestion
		? Boolean(thinkingOpenById[activeQuestion.id])
		: false;

	const goToQuestion = (idx: number) => {
		void dictation.finish();
		void flushDraft();
		dictationFieldRef.current = "answer";
		setActiveIndex(idx);
	};

	return (
		<div
			data-testid="cold-assessment-exam"
			className={cn("flex min-h-0 flex-1 flex-col overflow-hidden bg-background", courseHref ? "fixed inset-0 z-40" : "h-dvh")}
		>
			{/* Quiet single-focus top strip: back · thin clickable progress bar · timer */}
			<header className="flex h-16 shrink-0 items-center justify-between gap-6 px-6 lg:px-10">
				<button
					type="button"
					onClick={async () => {
						await flushDraft();
						router.push(courseHref ?? "/");
					}}
					aria-label={courseHref ? "Back to course" : "Back to home"}
					className="flex cursor-pointer items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
				>
					<ArrowLeftIcon className="size-4" aria-hidden="true" />
					<span>{courseHref ? "Course" : "Home"}</span>
				</button>

				{/* Clickable segmented progress bar (Brilliant / Typeform style) */}
				<div className="flex max-w-md flex-1 items-center gap-3">
					<nav
						aria-label="Questions"
						data-testid="cold-assessment-nav"
						className="flex flex-1 items-center gap-1.5"
					>
						{assessment.questions.map((q, idx) => {
							const resp = responses[q.id];
							const current = idx === activeIndex;
							const answered = isResponseAnswered(resp);
							const dontKnow = resp?.dontKnow === true;
							return (
								<button
									key={q.id}
									type="button"
									data-testid={`cold-nav-q-${idx + 1}`}
									aria-label={`Question ${idx + 1}`}
									aria-current={current ? "step" : undefined}
									title={`Question ${idx + 1}${current ? " (current)" : dontKnow ? " (skipped)" : answered ? " (answered)" : ""}`}
									disabled={submitting}
									onClick={() => goToQuestion(idx)}
									className="group flex h-5 flex-1 cursor-pointer items-center py-2"
								>
									<span
										className={cn(
											"block h-1 w-full rounded-full transition-colors",
											current
												? "bg-foreground"
												: dontKnow
													? "bg-muted-foreground group-hover:bg-foreground/80"
													: answered
														? "bg-foreground/45 group-hover:bg-foreground/70"
														: "bg-border/60 group-hover:bg-muted-foreground/50",
										)}
										style={
											!current && answered && !dontKnow
												? { backgroundColor: "var(--lh-success)" }
												: !current && dontKnow
													? { backgroundColor: "var(--lh-warning)" }
													: undefined
										}
									/>
								</button>
							);
						})}
					</nav>
					<span data-testid="cold-assessment-progress" className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
						{answeredCount} / {total} answered
					</span>
				</div>

				<div className="flex items-center gap-4">
					<span
						data-testid="cold-assessment-timer"
						title="Elapsed time (no countdown limit)"
						className="flex items-center gap-1.5 font-mono text-xs tabular-nums text-muted-foreground"
					>
						<ClockIcon className="size-3.5" aria-hidden="true" />
						{formatElapsed(elapsedSeconds)}
					</span>
					{!isLast && (
						<button
							type="button"
							data-testid="cold-assessment-submit-btn"
							disabled={submitting}
							onClick={handleSubmitClick}
							className="cursor-pointer text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
						>
							{submitting ? "Grading…" : "Submit assessment"}
						</button>
					)}
				</div>
			</header>

			{/* Single-column reading & answering flow — zero cards */}
			<main className="min-h-0 flex-1 overflow-y-auto px-6 pb-16 pt-6 lg:pt-12">
				{activeQuestion && activeResp && (
					<section
						key={activeQuestion.id}
						data-testid={`cold-question-${activeQuestion.index + 1}`}
						className="mx-auto max-w-[640px]"
					>
						<div className="font-mono text-xs tabular-nums text-muted-foreground">
							Question {activeQuestion.index + 1} of {total}
						</div>

						{submitError && (
							<div role="alert" className="mt-4 border-l-2 border-destructive pl-4 text-sm text-destructive">
								{submitError}
							</div>
						)}

						{submitting && (
							<div data-testid="cold-assessment-grading" className="mt-4 flex flex-wrap items-center justify-between gap-3 border-l-2 border-border pl-4 text-sm text-foreground">
								<span>Grading all {total} responses in one pass and updating your memory profile…</span>
								{staleGrading && (
									<button
										type="button"
										onClick={() => void doSubmit()}
										className="cursor-pointer rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
									>
										Retry grading
									</button>
								)}
							</div>
						)}

						<div className="mt-3 text-xl font-normal leading-relaxed text-foreground">
							<ToolContentResponse className="[font-family:inherit]! [font-size:inherit]! [line-height:inherit]!">
								{activeQuestion.prompt}
							</ToolContentResponse>
						</div>

						{activeQuestion.kind === "widget_check" && activeQuestion.widget && (
							<div inert={activeResp.dontKnow} className={cn("mt-8 grid gap-2 transition-opacity", activeResp.dontKnow && "opacity-40")}>
								<AssessmentWidgetBox
									question={activeQuestion}
									onAnswer={(widgetAnswer) => updateResponse(activeQuestion.id, { widgetAnswer })}
								/>
								{activeResp.widgetAnswer && (
									<p className="text-xs text-muted-foreground">
										Recorded answer: <span className="font-medium text-foreground">{activeResp.widgetAnswer.summary}</span>
									</p>
								)}
							</div>
						)}

						{/* Open borderless writing sheet — auto-grows cleanly with no dead void */}
						<div className={cn("mt-8 border-t border-border/60 pt-6 transition-opacity", activeResp.dontKnow && "opacity-45")}>
							{activeQuestion.kind !== "widget_check" && (
								<textarea
									id={`answer-${activeQuestion.id}`}
									data-testid="cold-answer-input"
									aria-label="Your answer"
									autoFocus={!activeResp.dontKnow}
									disabled={activeResp.dontKnow || submitting}
									value={activeResp.answerText}
									onFocus={() => {
										dictationFieldRef.current = "answer";
									}}
									onChange={(e) => updateResponse(activeQuestion.id, { answerText: e.target.value })}
									placeholder="Write your answer directly here…"
									rows={3}
									className="field-sizing-content min-h-24 w-full resize-none bg-transparent text-base leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/60"
								/>
							)}
						</div>

						{/* Answer-state row: optional thinking · live dictation meter (when active) · discreet Shell Desk mic · I don't know */}
						<div className="mt-4 flex min-h-8 flex-wrap items-center justify-between gap-3">
							<button
								type="button"
								disabled={activeResp.dontKnow || submitting}
								onClick={async () => {
									const nextOpen = !thinkingOpen;
									if (!nextOpen) {
										await dictation.finish();
										dictationFieldRef.current = "answer";
									}
									setThinkingOpenById((prev) => ({
										...prev,
										[activeQuestion.id]: nextOpen,
									}));
									if (nextOpen) {
										dictationFieldRef.current = "thinking";
										window.requestAnimationFrame(() => thinkingInputRef.current?.focus());
									}
								}}
								aria-expanded={thinkingOpen}
								className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
							>
								{thinkingOpen ? <ChevronUpIcon className="size-3.5" aria-hidden="true" /> : <ChevronDownIcon className="size-3.5" aria-hidden="true" />}
								<span>Your thinking (optional)</span>
							</button>

							{dictation.active && <ExamDictationMeter dictation={dictation} />}

							<div className="flex shrink-0 items-center gap-3">
								{(activeQuestion.kind !== "widget_check" || thinkingOpen) && (
									<button
										type="button"
										onClick={dictation.toggle}
										disabled={activeResp.dontKnow || submitting || dictation.phase === "stopping"}
										aria-label={dictation.active ? "Stop dictation" : "Dictate"}
										aria-pressed={dictation.active}
										title={dictation.active ? "Stop dictation" : "Dictate"}
										data-testid="dictation-toggle"
										className={cn(
											"lh-no-drag inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-transparent text-muted-foreground transition-colors hover:text-foreground disabled:cursor-default disabled:opacity-40",
											dictation.active && "text-destructive hover:text-destructive",
										)}
									>
										{dictation.active ? (
											<SquareIcon aria-hidden="true" className="size-3.5" fill="currentColor" />
										) : (
											<MicIcon aria-hidden="true" className="size-[18px]" />
										)}
									</button>
								)}

								<button
									type="button"
									data-testid="cold-dont-know-btn"
									aria-pressed={activeResp.dontKnow}
									disabled={submitting}
									onClick={() => {
										if (!activeResp.dontKnow) void dictation.finish();
										updateResponse(activeQuestion.id, {
											dontKnow: !activeResp.dontKnow,
											confidence: activeResp.dontKnow ? DEFAULT_CONFIDENCE : null,
										});
									}}
									className={cn(
										"cursor-pointer text-xs transition-colors disabled:opacity-40",
										activeResp.dontKnow
											? "font-medium text-foreground underline underline-offset-4"
											: "text-muted-foreground hover:text-foreground",
									)}
								>
									I don&apos;t know
								</button>
							</div>
						</div>

						{thinkingOpen && (
							<div className={cn("mt-3 transition-opacity", activeResp.dontKnow && "opacity-45")}>
								<textarea
									ref={thinkingInputRef}
									id={`thinking-${activeQuestion.id}`}
									data-testid="cold-thinking-input"
									aria-label="Your thinking"
									disabled={activeResp.dontKnow || submitting}
									value={activeResp.thinking}
									onFocus={() => {
										dictationFieldRef.current = "thinking";
									}}
									onChange={(e) => updateResponse(activeQuestion.id, { thinking: e.target.value })}
									rows={2}
									placeholder="Which method or principle did you choose, and why?"
									className="field-sizing-content w-full resize-none border-l-2 border-border bg-transparent pl-3.5 text-sm leading-relaxed text-foreground/90 outline-none focus:border-foreground/50 placeholder:text-muted-foreground/55"
								/>
							</div>
						)}

						{dictation.error && (
							<p role="alert" className="mt-2 text-xs text-destructive">
								{dictation.error}
							</p>
						)}

						{activeResp.dontKnow && (
							<p className="mt-2 text-xs text-muted-foreground">
								Marked as skipped — you can still answer before submitting.
							</p>
						)}

						{/* Full-width Confidence Rail (sentence-case label) */}
						<div className="mt-5 border-t border-border/60 pt-5 [&>div>span:first-child]:normal-case [&>div>span:first-child]:tracking-normal">
							<ConfidenceControl
								label="Confidence"
								value={activeResp.confidence ?? DEFAULT_CONFIDENCE}
								disabled={activeResp.dontKnow || submitting}
								onChange={(val) => updateResponse(activeQuestion.id, { confidence: val, dontKnow: false })}
							/>
						</div>

						{/* Clean navigation row — text + arrow for stepping, solid CTA only for final Submit */}
						<div className="mt-8 flex items-center justify-between gap-4">
							<button
								type="button"
								disabled={activeIndex === 0 || submitting}
								onClick={() => goToQuestion(Math.max(0, activeIndex - 1))}
								className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground disabled:cursor-default disabled:opacity-35"
							>
								<ArrowLeftIcon className="size-4" aria-hidden="true" />
								<span>Previous</span>
							</button>

							{!isLast ? (
								<button
									type="button"
									disabled={submitting}
									onClick={() => goToQuestion(Math.min(total - 1, activeIndex + 1))}
									className="flex cursor-pointer items-center gap-2 text-sm font-medium text-foreground transition-opacity hover:opacity-75 disabled:cursor-default disabled:opacity-35"
								>
									<span>Next</span>
									<ArrowRightIcon className="size-4" aria-hidden="true" />
								</button>
							) : (
								<Button
									type="button"
									size="sm"
									data-testid="cold-assessment-submit-btn"
									disabled={submitting}
									onClick={handleSubmitClick}
								>
									{submitting ? "Grading…" : "Submit assessment"}
								</Button>
							)}
						</div>
					</section>
				)}
			</main>

			{confirmOpen && (
				<SubmitConfirmDialog
					unansweredCount={unansweredCount}
					onCancel={() => setConfirmOpen(false)}
					onConfirm={() => void doSubmit()}
				/>
			)}
		</div>
	);
}

function SubmitConfirmDialog({
	unansweredCount,
	onCancel,
	onConfirm,
}: {
	unansweredCount: number;
	onCancel: () => void;
	onConfirm: () => void;
}) {
	const headingId = useId();
	const focusRef = useRef<HTMLHeadingElement>(null);

	return (
		<HostDialog
			open
			aria-labelledby={headingId}
			initialFocusRef={focusRef}
			onClose={() => {
				onCancel();
				return "closed";
			}}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center lh-scrim p-4" }}
			frame={<div className="relative w-full max-w-sm rounded-xl border lh-surface-raised p-5" />}
		>
			<Button type="button" variant="ghost" size="icon" aria-label="Close" onClick={onCancel} className="absolute right-2 top-2 size-8">
				<XIcon className="size-4" />
			</Button>
			<h2 id={headingId} ref={focusRef} tabIndex={-1} className="mb-2 pr-8 font-title text-lg font-semibold">
				Submit with unanswered questions?
			</h2>
			<p className="mb-4 text-sm text-muted-foreground">
				You still have {unansweredCount} unanswered {unansweredCount === 1 ? "question" : "questions"}. Blank answers will be graded as “I don&apos;t know”.
			</p>
			<div className="flex justify-end gap-2">
				<Button type="button" variant="ghost" size="sm" onClick={onCancel}>
					Keep working
				</Button>
				<Button type="button" size="sm" data-testid="cold-confirm-submit-btn" onClick={onConfirm}>
					Submit anyway
				</Button>
			</div>
		</HostDialog>
	);
}

type DebriefFilter = "all" | "missed" | "blind_spots";

function ColdAssessmentReportView({
	assessment,
	courseHref,
	onUpdateClarifications,
}: {
	assessment: ClientColdAssessment;
	courseHref?: string;
	onUpdateClarifications: (questionId: string, messages: AssessmentClarificationMessage[]) => void;
}) {
	const router = useSafeRouter();
	const report = assessment.report!;
	const starterRef = useRef(new SessionStarter());
	const [launchingPractice, setLaunchingPractice] = useState(false);
	const [practiceError, setPracticeError] = useState<string | null>(null);
	const [filter, setFilter] = useState<DebriefFilter>("all");

	const gradeByQuestionId = useMemo(
		() => new Map(report.grades.map((g) => [g.questionId, g])),
		[report.grades],
	);

	const missedQuestions = useMemo(
		() => assessment.questions.filter((q) => {
			const g = gradeByQuestionId.get(q.id);
			return g && g.verdict !== "correct";
		}),
		[assessment.questions, gradeByQuestionId],
	);

	const blindSpotQuestions = useMemo(
		() => assessment.questions.filter((q) => gradeByQuestionId.get(q.id)?.isBlindSpot),
		[assessment.questions, gradeByQuestionId],
	);

	const visibleQuestions = useMemo(() => {
		if (filter === "missed") return missedQuestions;
		if (filter === "blind_spots") return blindSpotQuestions;
		return assessment.questions;
	}, [assessment.questions, blindSpotQuestions, filter, missedQuestions]);

	const defaultOpenId = useMemo(() => {
		return blindSpotQuestions[0]?.id ?? missedQuestions[0]?.id ?? assessment.questions[0]?.id ?? "";
	}, [assessment.questions, blindSpotQuestions, missedQuestions]);

	const [expandedIds, setExpandedIds] = useState<Set<string>>(() => (defaultOpenId ? new Set([defaultOpenId]) : new Set()));

	const toggleRow = (id: string) => {
		setExpandedIds((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	};

	const allVisibleExpanded =
		visibleQuestions.length > 0 && visibleQuestions.every((q) => expandedIds.has(q.id));

	const toggleAllVisible = () => {
		setExpandedIds((prev) => {
			const next = new Set(prev);
			if (allVisibleExpanded) {
				for (const q of visibleQuestions) next.delete(q.id);
			} else {
				for (const q of visibleQuestions) next.add(q.id);
			}
			return next;
		});
	};

	const failedTargets = useMemo(() => {
		const blindSpotNodeIds = new Set<string>();
		const byId = new Map<string, { id: string; name: string; statement: string; retestKind?: "hypercorrection" }>();
		for (const q of assessment.questions) {
			const grade = gradeByQuestionId.get(q.id);
			if (!grade || grade.verdict === "correct") continue;
			if (grade.isBlindSpot) {
				for (const id of q.targetNodeIds ?? []) blindSpotNodeIds.add(id);
			}
			for (const prop of q.revealedPropositions ?? []) {
				byId.set(prop.id, {
					id: prop.id,
					name: prop.name,
					statement: prop.statement,
					...(blindSpotNodeIds.has(prop.id) ? { retestKind: "hypercorrection" as const } : {}),
				});
			}
		}
		return [...byId.values()];
	}, [assessment.questions, gradeByQuestionId]);

	const launchPracticeOnMissed = async () => {
		if (launchingPractice || failedTargets.length === 0) return;
		setLaunchingPractice(true);
		setPracticeError(null);
		try {
			const url = await starterRef.current.start(
				{
					title: `Follow-up practice: ${assessment.scope.label}`,
					kind: "practice",
					...(assessment.scope.courseId ? { folderId: assessment.scope.courseId } : {}),
					graphContext: { propositions: failedTargets },
				},
				fetch,
			);
			router.push(url);
		} catch (cause) {
			setPracticeError(cause instanceof Error ? cause.message : "Could not start follow-up practice.");
			setLaunchingPractice(false);
		}
	};

	const calibrationText = report.avgConfidencePct === null
		? "No confidence-rated answers"
		: `Avg confidence ${Math.round(report.avgConfidencePct)}% vs ${report.accuracyPct}% accuracy` +
			(report.calibrationGapPct !== null
				? ` (${report.calibrationGapPct >= 0 ? "+" : ""}${Math.round(report.calibrationGapPct)}%)`
				: "");

	const filterTabs: { id: DebriefFilter; label: string; count: number }[] = [
		{ id: "all", label: "All", count: assessment.questions.length },
		{ id: "missed", label: "Missed", count: missedQuestions.length },
		{ id: "blind_spots", label: "Blind spots", count: blindSpotQuestions.length },
	];

	return (
		<div data-testid="cold-assessment-report" className="flex h-dvh flex-col overflow-hidden bg-background">
			<main className="min-h-0 flex-1 overflow-y-auto px-6 py-6 lg:px-12 lg:py-8">
				<div className="mx-auto max-w-[720px] pb-16">
					{/* Quiet top bar: back link + sleek outline action */}
					<div className="flex items-center justify-between gap-4">
						<button
							type="button"
							onClick={() => router.push(courseHref ?? "/")}
							aria-label={courseHref ? "Back to course" : "Back to home"}
							className="flex cursor-pointer items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
						>
							<ArrowLeftIcon className="size-4" aria-hidden="true" />
							<span>{courseHref ? "Course" : "Home"}</span>
						</button>

						{failedTargets.length > 0 && (
							<button
								type="button"
								data-testid="practice-failed-nodes-btn"
								disabled={launchingPractice}
								onClick={() => void launchPracticeOnMissed()}
								className="flex cursor-pointer items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
							>
								<span>{launchingPractice ? "Starting practice…" : `Practice missed concepts (${failedTargets.length})`}</span>
								<ArrowRightIcon className="size-3.5" aria-hidden="true" />
							</button>
						)}
					</div>

					{/* Notion-style document header + quiet property strip */}
					{practiceError && (
						<p role="alert" className="mt-4 text-xs text-destructive">
							{practiceError}
						</p>
					)}
					<header data-testid="cold-report-summary" className="mt-6 space-y-5">
						<div className="flex flex-wrap items-baseline gap-3">
							<span className="font-mono text-3xl font-medium tabular-nums text-foreground">
								{report.correctCount} / {report.totalQuestions}
							</span>
							<h1 className="font-title text-2xl font-normal text-foreground">
								{assessment.scope.label}
							</h1>
						</div>

						{report.dominantPatternSummary && (
							<p className="text-sm leading-relaxed text-muted-foreground">
								{report.dominantPatternSummary}
							</p>
						)}

						<dl className="grid grid-cols-[100px_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
							<dt className="text-muted-foreground">Calibration</dt>
							<dd className="font-mono tabular-nums text-foreground/85">{calibrationText}</dd>

							<dt className="text-muted-foreground">Blind spots</dt>
							<dd data-testid="cold-report-blind-spots" className="flex items-center gap-2 font-mono tabular-nums text-foreground/85">
								{report.blindSpotCount > 0 && (
									<span aria-hidden="true" className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: "var(--lh-error)" }} />
								)}
								<span>
									{report.blindSpotCount} {report.blindSpotCount === 1 ? "blind spot" : "blind spots"}
								</span>
							</dd>

							<dt className="text-muted-foreground">Time</dt>
							<dd className="font-mono tabular-nums text-foreground/85">
								{formatElapsed(assessment.elapsedSeconds)}
							</dd>
						</dl>
					</header>

					{/* Filter bar + Expand/Collapse toggle */}
					<div className="mt-9 flex flex-wrap items-center justify-between gap-4 pb-3">
						<div role="group" aria-label="Filter graded questions" className="flex items-center gap-4 text-xs">
							{filterTabs.map((tab) => {
								const active = filter === tab.id;
								return (
									<button
										key={tab.id}
										type="button"
										aria-pressed={active}
										onClick={() => {
											setFilter(tab.id);
											const nextList =
												tab.id === "missed"
													? missedQuestions
													: tab.id === "blind_spots"
														? blindSpotQuestions
														: assessment.questions;
											const first = nextList[0];
											if (first && !nextList.some((q) => expandedIds.has(q.id))) {
												setExpandedIds((prev) => new Set([...prev, first.id]));
											}
										}}
										className={cn(
											"cursor-pointer whitespace-nowrap transition-colors",
											active ? "font-medium text-foreground underline underline-offset-4" : "text-muted-foreground hover:text-foreground",
										)}
									>
										{tab.label} ({tab.count})
									</button>
								);
							})}
						</div>

						{visibleQuestions.length > 1 && (
							<button
								type="button"
								onClick={toggleAllVisible}
								className="cursor-pointer text-xs text-muted-foreground transition-colors hover:text-foreground"
							>
								{allVisibleExpanded ? "Collapse all" : "Expand all"}
							</button>
						)}
					</div>

					{/* Notion-style hairline toggle list */}
					{visibleQuestions.length === 0 ? (
						<p className="border-t border-border/70 py-8 text-sm text-muted-foreground">
							No questions match this filter.
						</p>
					) : (
						<div className="divide-y divide-border/70 border-y border-border/70">
							{visibleQuestions.map((question) => {
								const grade = gradeByQuestionId.get(question.id);
								if (!grade) return null;
								return (
									<ReportQuestionRow
										key={question.id}
										assessmentId={assessment.id}
										question={question}
										response={assessment.responses[question.id]}
										grade={grade}
										expanded={expandedIds.has(question.id)}
										onToggle={() => toggleRow(question.id)}
										clarifications={assessment.clarifications?.[question.id] ?? []}
										onClarificationsChange={(msgs) => onUpdateClarifications(question.id, msgs)}
									/>
								);
							})}
						</div>
					)}
				</div>
			</main>
		</div>
	);
}

function ReportQuestionRow({
	assessmentId,
	question,
	response,
	grade,
	expanded,
	onToggle,
	clarifications,
	onClarificationsChange,
}: {
	assessmentId: string;
	question: ClientAssessmentQuestion;
	response?: AssessmentResponse;
	grade: AssessmentQuestionGrade;
	expanded: boolean;
	onToggle: () => void;
	clarifications: AssessmentClarificationMessage[];
	onClarificationsChange: (messages: AssessmentClarificationMessage[]) => void;
}) {
	const [solutionOpen, setSolutionOpen] = useState(false);
	const [thinkingOpen, setThinkingOpen] = useState(false);
	const [clarifyOpen, setClarifyOpen] = useState(clarifications.length > 0);
	const [draft, setDraft] = useState("");
	const [sending, setSending] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const meta = verdictMeta(grade.verdict);
	const missLabel = missClassLabel(grade.missClass);
	const rowTitle = debriefRowTitle(question);
	const hasThinking = Boolean(response?.thinking?.trim());
	const hasConfidence = typeof response?.confidence === "number" && !response.dontKnow;

	const sendClarification = async () => {
		const message = draft.trim();
		if (!message || sending) return;
		setSending(true);
		setError(null);
		try {
			const res = await fetch(`/api/assessments/${encodeURIComponent(assessmentId)}/clarify`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ questionId: question.id, message }),
			});
			const data = (await res.json().catch(() => ({}))) as { clarifications?: AssessmentClarificationMessage[]; error?: string };
			if (!res.ok || !data.clarifications) {
				throw new Error(data.error || "Could not get clarification.");
			}
			onClarificationsChange(data.clarifications);
			setDraft("");
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not get clarification.");
		} finally {
			setSending(false);
		}
	};

	return (
		<article data-testid={`cold-report-q-${question.index + 1}`}>
			<button
				type="button"
				aria-expanded={expanded}
				onClick={onToggle}
				className="flex w-full cursor-pointer items-center gap-3 py-3.5 text-left transition-colors hover:bg-accent/35"
			>
				<ChevronRightIcon
					aria-hidden="true"
					className={cn(
						"size-3.5 shrink-0 text-muted-foreground transition-[transform] duration-[var(--lh-duration-150)] motion-reduce:transition-none",
						expanded && "rotate-90 text-foreground",
					)}
				/>
				<span
					aria-hidden="true"
					className="size-2 shrink-0 rounded-full"
					style={{ backgroundColor: meta.color }}
				/>
				<span className="w-4 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground">
					{question.index + 1}
				</span>
				<span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
					{rowTitle}
				</span>

				<span className="flex shrink-0 items-center gap-3 text-xs">
					{grade.isBlindSpot ? (
						<span className="font-medium" style={{ color: "var(--lh-error)" }}>
							Blind spot
						</span>
					) : grade.repairedBlindSpot ? (
						<span className="font-medium" style={{ color: "var(--lh-success)" }}>
							Repaired
						</span>
					) : grade.verdict !== "correct" ? (
						<span className="text-muted-foreground">{meta.label}</span>
					) : null}

					{hasConfidence && (
						<span className="w-9 text-right font-mono tabular-nums text-muted-foreground">
							{Math.round(response!.confidence!)}%
						</span>
					)}
				</span>
			</button>

			{expanded && (
				<div className="space-y-5 pb-6 pl-9 pr-2 pt-1">
					{/* Quiet context line */}
					{(question.revealedTopic || missLabel) && (
						<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
							{question.revealedTopic && <span>{question.revealedTopic}</span>}
							{question.revealedTopic && missLabel && <span aria-hidden="true">·</span>}
							{missLabel && <span>{missLabel}</span>}
						</div>
					)}

					{/* Prompt */}
					<div className="text-base leading-relaxed text-foreground">
						<ToolContentResponse className="[font-family:inherit]! [font-size:inherit]! [line-height:inherit]!">
							{question.prompt}
						</ToolContentResponse>
					</div>

					{/* Your answer — quiet left rail, zero card box */}
					<section className="space-y-1.5 border-l-2 border-border pl-4">
						<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
							<span className="font-medium text-muted-foreground">Your answer</span>
							{hasConfidence && (
								<span
									className="font-mono tabular-nums"
									style={{ color: grade.isBlindSpot ? "var(--lh-error)" : "var(--muted-foreground)" }}
								>
									{Math.round(response!.confidence!)}% confident
								</span>
							)}
						</div>
						{response?.dontKnow ? (
							<p className="text-sm text-muted-foreground">Marked “I don&apos;t know”</p>
						) : (
							<p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">
								{response?.answerText?.trim() || response?.widgetAnswer?.summary || "(Left blank)"}
							</p>
						)}
					</section>

					{/* Primary takeaway: Feedback */}
					<section className="space-y-1.5">
						<h2 className="text-xs font-medium text-muted-foreground">Feedback</h2>
						<div className="text-sm leading-relaxed text-foreground">
							<ToolContentResponse>{grade.explanation}</ToolContentResponse>
						</div>
					</section>

					{/* Progressive disclosure toggles (Notion-style) */}
					<div className="space-y-2.5 pt-1">
						<div>
							<button
								type="button"
								data-testid={`cold-reference-toggle-${question.index + 1}`}
								aria-expanded={solutionOpen}
								onClick={() => setSolutionOpen((v) => !v)}
								className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
							>
								<ChevronRightIcon
									aria-hidden="true"
									className={cn(
										"size-3.5 shrink-0 transition-[transform] duration-[var(--lh-duration-150)] motion-reduce:transition-none",
										solutionOpen && "rotate-90",
									)}
								/>
								<span>Reference solution</span>
							</button>
							{solutionOpen && (
								<div className="mt-2.5 border-l-2 border-border/70 pl-4 text-sm leading-relaxed text-foreground">
									<ToolContentResponse>{grade.correctSolution}</ToolContentResponse>
								</div>
							)}
						</div>

						{hasThinking && (
							<div>
								<button
									type="button"
									aria-expanded={thinkingOpen}
									onClick={() => setThinkingOpen((v) => !v)}
									className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
								>
									<ChevronRightIcon
										aria-hidden="true"
										className={cn(
											"size-3.5 shrink-0 transition-[transform] duration-[var(--lh-duration-150)] motion-reduce:transition-none",
											thinkingOpen && "rotate-90",
										)}
									/>
									<span>Your thinking</span>
								</button>
								{thinkingOpen && (
									<p className="mt-2.5 whitespace-pre-wrap border-l-2 border-border/70 pl-4 text-sm leading-relaxed text-muted-foreground">
										{response!.thinking}
									</p>
								)}
							</div>
						)}

						<div>
							<button
								type="button"
								data-testid={`cold-clarify-toggle-${question.index + 1}`}
								aria-expanded={clarifyOpen}
								onClick={() => setClarifyOpen((v) => !v)}
								className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
							>
								<ChevronRightIcon
									aria-hidden="true"
									className={cn(
										"size-3.5 shrink-0 transition-[transform] duration-[var(--lh-duration-150)] motion-reduce:transition-none",
										clarifyOpen && "rotate-90",
									)}
								/>
								<MessageSquareIcon className="size-3.5" aria-hidden="true" />
								<span>Ask about this question</span>
							</button>

							{clarifyOpen && (
								<div className="mt-3 space-y-4 pl-5">
									{clarifications.length > 0 && (
										<div className="space-y-4">
											{clarifications.map((msg, i) => (
												<div
													key={`${msg.at}-${i}`}
													className={cn(
														"text-sm leading-relaxed",
														msg.role === "user"
															? "lh-surface-subtle ml-10 rounded-2xl px-4 py-3 text-foreground"
															: "text-foreground",
													)}
												>
													<div className="mb-1 text-xs font-medium text-muted-foreground">
														{msg.role === "user" ? "You" : "Clarification"}
													</div>
													<ToolContentResponse>{msg.text}</ToolContentResponse>
												</div>
											))}
										</div>
									)}

									{error && <p role="alert" className="text-xs text-destructive">{error}</p>}

									<form
										className="lh-field flex items-center gap-2 rounded-2xl border border-border p-1.5 pl-4"
										onSubmit={(e) => {
											e.preventDefault();
											void sendClarification();
										}}
									>
										<input
											type="text"
											value={draft}
											disabled={sending}
											onChange={(e) => setDraft(e.target.value)}
											placeholder="Ask why this method applies or where your step diverged…"
											className="h-8 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground/55"
										/>
										<Button type="submit" size="sm" disabled={sending || !draft.trim()}>
											{sending ? "Asking…" : "Ask"}
										</Button>
									</form>
								</div>
							)}
						</div>
					</div>
				</div>
			)}
		</article>
	);
}

export function ColdAssessmentNotFound() {
	const router = useSafeRouter();
	return (
		<div className="flex h-dvh flex-col items-center justify-center gap-3 p-6 text-center">
			<ClipboardCheckIcon className="size-8 text-muted-foreground" aria-hidden="true" />
			<h1 className="font-title text-xl font-semibold">Assessment not found</h1>
			<p className="max-w-sm text-sm text-muted-foreground">
				This cold assessment may have been deleted or does not exist.
			</p>
			<Button type="button" variant="outline" size="sm" onClick={() => router.push("/")}>
				Back to home
			</Button>
		</div>
	);
}
