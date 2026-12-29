"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useSafeRouter } from "@/components/use-safe-router";
import {
	AlertTriangleIcon,
	ArrowLeftIcon,
	ArrowRightIcon,
	CheckCircle2Icon,
	ChevronDownIcon,
	ChevronUpIcon,
	ClipboardCheckIcon,
	ClockIcon,
	DumbbellIcon,
	MessageSquareIcon,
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
import { ConfidenceControl, ConfidenceReadout } from "@/components/confidence-rail";
import { HostDialog } from "@/components/host-dialog";
import { SessionStarter } from "@/components/start-session";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { cn } from "@/lib/utils";

const DEFAULT_CONFIDENCE = 50;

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
	return resp.answerText.trim().length > 0 || Boolean(resp.widgetAnswer) || resp.thinking.trim().length > 0;
}

function verdictMeta(verdict: AssessmentQuestionGrade["verdict"]): { label: string; color: string } {
	switch (verdict) {
		case "correct": return { label: "Correct", color: "var(--lh-success)" };
		case "partial": return { label: "Partial", color: "var(--lh-warning)" };
		case "dont_know": return { label: "Don't know", color: "var(--muted-foreground)" };
		case "incorrect": return { label: "Incorrect", color: "var(--lh-error)" };
	}
}

function missClassLabel(cls: PracticeMissClass): string | null {
	switch (cls) {
		case "discrimination": return "Discrimination";
		case "cue": return "Cue";
		case "execution": return "Execution";
		case "careless": return "Careless";
		case "structural": return "Structural";
		default: return null;
	}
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
		<div className="grid gap-2 rounded-lg border border-border bg-card p-3">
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

export function ColdAssessmentView({ initialAssessment }: { initialAssessment: ClientColdAssessment }) {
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
	const [elapsedSeconds, setElapsedSeconds] = useState(initialAssessment.elapsedSeconds);
	const [confirmOpen, setConfirmOpen] = useState(false);
	const [submitting, setSubmitting] = useState(initialAssessment.status === "grading");
	const [submitError, setSubmitError] = useState<string | null>(null);

	const responsesRef = useRef(responses);
	responsesRef.current = responses;
	const elapsedRef = useRef(elapsedSeconds);
	elapsedRef.current = elapsedSeconds;
	const saveTimerRef = useRef<number | null>(null);

	const inProgress = assessment.status === "in_progress";

	// Non-punitive elapsed timer while in progress.
	useEffect(() => {
		if (!inProgress) return;
		const interval = window.setInterval(() => {
			setElapsedSeconds((s) => s + 1);
		}, 1000);
		return () => window.clearInterval(interval);
	}, [inProgress]);

	const flushDraft = useCallback(async () => {
		if (!inProgress) return;
		try {
			await fetch(`/api/assessments/${encodeURIComponent(assessment.id)}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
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
		return () => {
			if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
		};
	}, []);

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

	const answeredCount = useMemo(
		() => assessment.questions.filter((q) => isResponseAnswered(responses[q.id])).length,
		[assessment.questions, responses],
	);
	const unansweredCount = assessment.questions.length - answeredCount;

	const doSubmit = async () => {
		if (submitting) return;
		setConfirmOpen(false);
		setSubmitting(true);
		setSubmitError(null);
		if (saveTimerRef.current !== null) {
			window.clearTimeout(saveTimerRef.current);
			saveTimerRef.current = null;
		}
		try {
			const res = await fetch(`/api/assessments/${encodeURIComponent(assessment.id)}/submit`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					responses: responsesRef.current,
					elapsedSeconds: elapsedRef.current,
				}),
			});
			const data = await res.json().catch(() => ({})) as { assessment?: ClientColdAssessment; error?: string };
			if (!res.ok || !data.assessment) {
				throw new Error(data.error || "Could not grade assessment.");
			}
			setAssessment(data.assessment);
			setResponses(data.assessment.responses);
			setElapsedSeconds(data.assessment.elapsedSeconds);
		} catch (err) {
			setSubmitError(err instanceof Error ? err.message : "Could not grade assessment.");
		} finally {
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

	return (
		<div data-testid="cold-assessment-exam" className="flex h-dvh flex-col overflow-hidden bg-background">
			{/* Quiet, distraction-free exam header */}
			<header className="flex shrink-0 items-center justify-between gap-4 border-b border-border px-6 py-3">
				<div className="flex min-w-0 items-center gap-3">
					<button
						type="button"
						onClick={() => {
							void flushDraft();
							router.push("/");
						}}
						aria-label="Back to home"
						className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<ArrowLeftIcon className="size-4" />
					</button>
					<div className="min-w-0">
						<h1 className="truncate font-title text-lg font-semibold text-foreground">
							{assessment.title}
						</h1>
						<p className="text-xs text-muted-foreground">
							Cold assessment · no hints, chat, or intermediate feedback until submission
						</p>
					</div>
				</div>

				<div className="flex shrink-0 items-center gap-4">
					<div
						data-testid="cold-assessment-timer"
						className="flex items-center gap-1.5 font-mono text-xs tabular-nums text-muted-foreground"
						title="Elapsed time (no countdown limit)"
					>
						<ClockIcon className="size-3.5" aria-hidden="true" />
						<span>{formatElapsed(elapsedSeconds)}</span>
					</div>
					<span data-testid="cold-assessment-progress" className="font-mono text-xs tabular-nums text-muted-foreground">
						{answeredCount} / {assessment.questions.length} answered
					</span>
					<Button
						type="button"
						size="sm"
						data-testid="cold-assessment-submit-btn"
						disabled={submitting}
						onClick={handleSubmitClick}
					>
						{submitting ? "Grading…" : "Submit assessment"}
					</Button>
				</div>
			</header>

			{/* Question navigator strip */}
			<nav
				aria-label="Questions"
				data-testid="cold-assessment-nav"
				className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-6 py-2.5"
			>
				{assessment.questions.map((q, idx) => {
					const resp = responses[q.id];
					const isCurrent = idx === activeIndex;
					const answered = isResponseAnswered(resp);
					const isDontKnow = resp?.dontKnow === true;
					return (
						<button
							key={q.id}
							type="button"
							data-testid={`cold-nav-q-${idx + 1}`}
							aria-current={isCurrent ? "step" : undefined}
							disabled={submitting}
							onClick={() => {
								void flushDraft();
								setActiveIndex(idx);
							}}
							className={cn(
								"flex h-8 min-w-8 cursor-pointer items-center justify-center rounded-md border px-2 font-mono text-xs tabular-nums transition-colors",
								isCurrent
									? "border-primary bg-accent font-semibold text-foreground"
									: answered
										? isDontKnow
											? "border-dashed border-border bg-muted/50 text-muted-foreground hover:bg-accent"
											: "border-border bg-card text-foreground hover:bg-accent"
										: "border-border/60 bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
							)}
						>
							<span>{idx + 1}</span>
							{answered && !isDontKnow && (
								<span
									aria-hidden="true"
									className="ml-1 inline-block size-1.5 rounded-full"
									style={{ backgroundColor: "var(--lh-success)" }}
								/>
							)}
						</button>
					);
				})}
			</nav>

			{/* Main question surface */}
			<main className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
				<div className="mx-auto w-full max-w-2xl">
					{submitError && (
						<div role="alert" className="mb-4 rounded-lg border border-destructive/40 lh-surface-subtle p-3 text-sm text-destructive">
							{submitError}
						</div>
					)}

					{submitting && (
						<div data-testid="cold-assessment-grading" className="mb-4 rounded-lg border border-border lh-surface-subtle p-4 text-sm text-foreground">
							Grading all {assessment.questions.length} responses in one pass and updating your memory profile…
						</div>
					)}

					{activeQuestion && activeResp && (
						<section
							key={activeQuestion.id}
							data-testid={`cold-question-${activeQuestion.index + 1}`}
							className="grid gap-5 rounded-xl border border-border bg-card p-6"
						>
							<div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
								<span className="font-mono uppercase tracking-wide">
									Question {activeQuestion.index + 1} of {assessment.questions.length}
								</span>
								{activeQuestion.kind === "widget_check" && (
									<StatusBadge text="Interactive" />
								)}
							</div>

							<div className="text-base leading-relaxed text-foreground">
								<ToolContentResponse>{activeQuestion.prompt}</ToolContentResponse>
							</div>

							{activeQuestion.kind === "widget_check" && activeQuestion.widget ? (
								<div inert={activeResp.dontKnow} className={cn("grid gap-2 transition-opacity", activeResp.dontKnow && "opacity-40")}>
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
							) : (
								<div className={cn("grid gap-1.5 transition-opacity", activeResp.dontKnow && "opacity-40")}>
									<label htmlFor={`answer-${activeQuestion.id}`} className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
										Your answer
									</label>
									<textarea
										id={`answer-${activeQuestion.id}`}
										data-testid="cold-answer-input"
										disabled={activeResp.dontKnow || submitting}
										value={activeResp.answerText}
										onChange={(e) => updateResponse(activeQuestion.id, { answerText: e.target.value })}
										rows={4}
										placeholder="Write your final answer…"
										className="lh-field w-full resize-y rounded-lg border border-border px-3 py-2.5 text-sm text-foreground outline-none transition-colors focus:border-primary/50"
									/>
								</div>
							)}

							<div className={cn("grid gap-1.5 transition-opacity", activeResp.dontKnow && "opacity-40")}>
								<label htmlFor={`thinking-${activeQuestion.id}`} className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
									Your thinking
								</label>
								<textarea
									id={`thinking-${activeQuestion.id}`}
									data-testid="cold-thinking-input"
									disabled={activeResp.dontKnow || submitting}
									value={activeResp.thinking}
									onChange={(e) => updateResponse(activeQuestion.id, { thinking: e.target.value })}
									rows={3}
									placeholder="Which method or principle did you choose, and why?"
									className="lh-field w-full resize-y rounded-lg border border-border px-3 py-2.5 text-sm text-foreground outline-none transition-colors focus:border-primary/50"
								/>
							</div>

							<div className="grid gap-3 border-t border-border pt-4">
								<ConfidenceControl
									label="Confidence"
									value={activeResp.confidence ?? DEFAULT_CONFIDENCE}
									disabled={activeResp.dontKnow || submitting}
									onChange={(val) => updateResponse(activeQuestion.id, { confidence: val, dontKnow: false })}
								/>

								<div className="flex items-center justify-between gap-2">
									<Button
										type="button"
										variant="ghost"
										size="sm"
										data-testid="cold-dont-know-btn"
										aria-pressed={activeResp.dontKnow}
										disabled={submitting}
										onClick={() =>
											updateResponse(activeQuestion.id, {
												dontKnow: !activeResp.dontKnow,
												confidence: activeResp.dontKnow ? DEFAULT_CONFIDENCE : null,
											})
										}
										className={cn(
											"border border-dashed text-xs",
											activeResp.dontKnow ? "border-primary text-foreground" : "border-border text-muted-foreground",
										)}
									>
										I don&apos;t know
									</Button>

									<div className="flex items-center gap-2">
										<Button
											type="button"
											variant="outline"
											size="sm"
											disabled={activeIndex === 0 || submitting}
											onClick={() => {
												void flushDraft();
												setActiveIndex((i) => Math.max(0, i - 1));
											}}
										>
											<ArrowLeftIcon className="size-3.5" aria-hidden="true" />
											<span>Previous</span>
										</Button>
										{activeIndex < assessment.questions.length - 1 ? (
											<Button
												type="button"
												variant="outline"
												size="sm"
												disabled={submitting}
												onClick={() => {
													void flushDraft();
													setActiveIndex((i) => Math.min(assessment.questions.length - 1, i + 1));
												}}
											>
												<span>Next</span>
												<ArrowRightIcon className="size-3.5" aria-hidden="true" />
											</Button>
										) : (
											<Button
												type="button"
												size="sm"
												disabled={submitting}
												onClick={handleSubmitClick}
											>
												<span>Submit assessment</span>
											</Button>
										)}
									</div>
								</div>
							</div>
						</section>
					)}
				</div>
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

function ColdAssessmentReportView({
	assessment,
	onUpdateClarifications,
}: {
	assessment: ClientColdAssessment;
	onUpdateClarifications: (questionId: string, messages: AssessmentClarificationMessage[]) => void;
}) {
	const router = useSafeRouter();
	const report = assessment.report!;
	const starterRef = useRef(new SessionStarter());
	const [launchingPractice, setLaunchingPractice] = useState(false);

	const gradeByQuestionId = useMemo(
		() => new Map(report.grades.map((g) => [g.questionId, g])),
		[report.grades],
	);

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
		} catch {
			setLaunchingPractice(false);
		}
	};

	const calibrationText = report.avgConfidencePct === null
		? "No confidence-rated answers in this block."
		: `Avg confidence ${Math.round(report.avgConfidencePct)}% vs ${report.accuracyPct}% accuracy` +
			(report.calibrationGapPct !== null
				? ` (${report.calibrationGapPct >= 0 ? "+" : ""}${Math.round(report.calibrationGapPct)}%)`
				: "");

	return (
		<div data-testid="cold-assessment-report" className="flex h-dvh flex-col overflow-hidden bg-background">
			<header className="flex shrink-0 items-center justify-between gap-4 border-b border-border px-6 py-3">
				<div className="flex min-w-0 items-center gap-3">
					<button
						type="button"
						onClick={() => router.push("/")}
						aria-label="Back to home"
						className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<ArrowLeftIcon className="size-4" />
					</button>
					<div className="min-w-0">
						<div className="flex items-center gap-2">
							<h1 className="truncate font-title text-lg font-semibold text-foreground">
								{assessment.title}
							</h1>
							<StatusBadge text="Graded" color="var(--lh-success)" />
						</div>
						<p className="text-xs text-muted-foreground">
							Read-only diagnostic report · {formatElapsed(assessment.elapsedSeconds)} elapsed
						</p>
					</div>
				</div>

				{failedTargets.length > 0 && (
					<Button
						type="button"
						size="sm"
						data-testid="practice-failed-nodes-btn"
						disabled={launchingPractice}
						onClick={() => void launchPracticeOnMissed()}
					>
						<DumbbellIcon className="size-3.5" aria-hidden="true" />
						<span>{launchingPractice ? "Starting practice…" : `Practice missed concepts (${failedTargets.length})`}</span>
					</Button>
				)}
			</header>

			<main className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
				<div className="mx-auto grid w-full max-w-3xl gap-6">
					{/* Top Diagnostic Summary */}
					<section data-testid="cold-report-summary" className="grid gap-4 rounded-xl border border-border bg-card p-6">
						<div className="flex flex-wrap items-baseline justify-between gap-4">
							<div>
								<div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
									Outcome
								</div>
								<div className="mt-1 flex items-baseline gap-2">
									<span className="font-mono text-2xl font-semibold tabular-nums text-foreground">
										{report.correctCount} / {report.totalQuestions}
									</span>
									<span className="text-sm text-muted-foreground">
										correct ({report.accuracyPct}%)
									</span>
								</div>
							</div>

							<div className="flex flex-wrap gap-3 font-mono text-xs tabular-nums text-muted-foreground">
								{report.partialCount > 0 && <span>{report.partialCount} partial</span>}
								{report.incorrectCount > 0 && <span>{report.incorrectCount} incorrect</span>}
								{report.dontKnowCount > 0 && <span>{report.dontKnowCount} don&apos;t know</span>}
							</div>
						</div>

						<div className="grid gap-3 border-t border-border pt-4 sm:grid-cols-2">
							<div className="rounded-lg border border-border lh-surface-subtle p-3">
								<div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
									Confidence vs accuracy
								</div>
								<p className="mt-1 text-sm text-foreground">{calibrationText}</p>
							</div>
							<div className="rounded-lg border border-border lh-surface-subtle p-3">
								<div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
									Error pattern
								</div>
								<p className="mt-1 text-sm text-foreground">{report.dominantPatternSummary}</p>
							</div>
						</div>

						{(report.blindSpotCount > 0 || report.repairedBlindSpotCount > 0) && (
							<div className="flex flex-wrap items-center gap-3 border-t border-border pt-3 text-xs">
								{report.blindSpotCount > 0 && (
									<div data-testid="cold-report-blind-spots" className="flex items-center gap-1.5 text-foreground">
										<AlertTriangleIcon className="size-3.5" style={{ color: "var(--lh-error)" }} aria-hidden="true" />
										<span>
											<strong className="font-mono tabular-nums">{report.blindSpotCount}</strong>{" "}
											high-confidence {report.blindSpotCount === 1 ? "error" : "errors"} (≥80% confidence) queued for hypercorrection retest.
										</span>
									</div>
								)}
								{report.repairedBlindSpotCount > 0 && (
									<div className="flex items-center gap-1.5 text-foreground">
										<CheckCircle2Icon className="size-3.5" style={{ color: "var(--lh-success)" }} aria-hidden="true" />
										<span>
											<strong className="font-mono tabular-nums">{report.repairedBlindSpotCount}</strong>{" "}
											open {report.repairedBlindSpotCount === 1 ? "blind spot" : "blind spots"} repaired cold.
										</span>
									</div>
								)}
							</div>
						)}
					</section>

					{/* Question-by-question breakdown */}
					<div className="grid gap-4">
						{assessment.questions.map((q) => {
							const grade = gradeByQuestionId.get(q.id);
							const resp = assessment.responses[q.id];
							if (!grade) return null;
							return (
								<ReportQuestionCard
									key={q.id}
									assessmentId={assessment.id}
									question={q}
									response={resp}
									grade={grade}
									clarifications={assessment.clarifications?.[q.id] ?? []}
									onClarificationsChange={(msgs) => onUpdateClarifications(q.id, msgs)}
								/>
							);
						})}
					</div>
				</div>
			</main>
		</div>
	);
}

function ReportQuestionCard({
	assessmentId,
	question,
	response,
	grade,
	clarifications,
	onClarificationsChange,
}: {
	assessmentId: string;
	question: ClientAssessmentQuestion;
	response?: AssessmentResponse;
	grade: AssessmentQuestionGrade;
	clarifications: AssessmentClarificationMessage[];
	onClarificationsChange: (messages: AssessmentClarificationMessage[]) => void;
}) {
	const [clarifyOpen, setClarifyOpen] = useState(clarifications.length > 0);
	const [draft, setDraft] = useState("");
	const [sending, setSending] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const meta = verdictMeta(grade.verdict);
	const missLabel = missClassLabel(grade.missClass);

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
			const data = await res.json().catch(() => ({})) as { clarifications?: AssessmentClarificationMessage[]; error?: string };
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
		<article
			data-testid={`cold-report-q-${question.index + 1}`}
			className="grid gap-4 rounded-xl border border-border bg-card p-5"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-2">
					<span className="font-mono text-xs font-medium text-muted-foreground">
						Q{question.index + 1}
					</span>
					<StatusBadge text={meta.label} color={meta.color} />
					{missLabel && <StatusBadge text={missLabel} color="var(--lh-warning)" />}
					{grade.isBlindSpot && <StatusBadge text="Blind spot" color="var(--lh-error)" />}
					{grade.repairedBlindSpot && <StatusBadge text="Blind spot repaired" color="var(--lh-success)" />}
				</div>
				{question.revealedTopic && (
					<span className="text-xs text-muted-foreground">
						Topic: <strong className="font-medium text-foreground">{question.revealedTopic}</strong>
					</span>
				)}
			</div>

			<div className="text-sm leading-relaxed text-foreground">
				<ToolContentResponse>{question.prompt}</ToolContentResponse>
			</div>

			{question.revealedPropositions && question.revealedPropositions.length > 0 && (
				<div className="flex flex-wrap items-center gap-1.5">
					<span className="text-xs text-muted-foreground">Concepts:</span>
					{question.revealedPropositions.map((prop) => (
						<span
							key={prop.id}
							className="lh-pill border border-border bg-muted/50 text-xs text-foreground"
							title={prop.statement}
						>
							{prop.name}
						</span>
					))}
				</div>
			)}

			<div className="grid gap-2 rounded-lg border border-border lh-surface-subtle p-3 text-sm">
				<div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
					Your submission
				</div>
				{response?.dontKnow ? (
					<p className="italic text-muted-foreground">Marked “I don&apos;t know”.</p>
				) : (
					<>
						<p className="whitespace-pre-wrap text-foreground">
							{response?.answerText?.trim() || response?.widgetAnswer?.summary || "(Left blank)"}
						</p>
						{response?.thinking?.trim() && (
							<div className="border-t border-border/60 pt-2">
								<div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
									Your thinking
								</div>
								<p className="mt-0.5 whitespace-pre-wrap text-muted-foreground">{response.thinking}</p>
							</div>
						)}
						{typeof response?.confidence === "number" && (
							<ConfidenceReadout value={response.confidence} className="pt-1" />
						)}
					</>
				)}
			</div>

			<div className="grid gap-2 text-sm">
				<div>
					<div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
						Diagnostic feedback
					</div>
					<div className="mt-1 text-foreground">
						<ToolContentResponse>{grade.explanation}</ToolContentResponse>
					</div>
				</div>
				<div className="rounded-lg border border-border bg-muted/30 p-3">
					<div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
						Reference solution
					</div>
					<div className="mt-1 text-foreground">
						<ToolContentResponse>{grade.correctSolution}</ToolContentResponse>
					</div>
				</div>
			</div>

			{/* Post-submission single-question clarification */}
			<div className="border-t border-border pt-3">
				<button
					type="button"
					data-testid={`cold-clarify-toggle-${question.index + 1}`}
					onClick={() => setClarifyOpen((v) => !v)}
					className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
				>
					<MessageSquareIcon className="size-3.5" aria-hidden="true" />
					<span>Ask about this question</span>
					{clarifyOpen ? <ChevronUpIcon className="size-3.5" /> : <ChevronDownIcon className="size-3.5" />}
				</button>

				{clarifyOpen && (
					<div className="mt-3 grid gap-2.5">
						{clarifications.length > 0 && (
							<div className="grid gap-2">
								{clarifications.map((msg, i) => (
									<div
										key={`${msg.at}-${i}`}
										className={cn(
											"rounded-lg border border-border p-2.5 text-sm",
											msg.role === "user" ? "lh-surface-subtle text-foreground" : "bg-background text-foreground",
										)}
									>
										<div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
											{msg.role === "user" ? "You" : "Clarification"}
										</div>
										<ToolContentResponse>{msg.text}</ToolContentResponse>
									</div>
								))}
							</div>
						)}

						{error && <p role="alert" className="text-xs text-destructive">{error}</p>}

						<form
							className="flex items-center gap-2"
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
								className="lh-field h-9 min-w-0 flex-1 rounded-md border border-border px-3 text-sm text-foreground outline-none transition-colors focus:border-primary/50"
							/>
							<Button type="submit" size="sm" disabled={sending || !draft.trim()}>
								{sending ? "Asking…" : "Ask"}
							</Button>
						</form>
					</div>
				)}
			</div>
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
