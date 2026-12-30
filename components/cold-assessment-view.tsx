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

export function ColdAssessmentView({ initialAssessment, courseHref }: { initialAssessment: ClientColdAssessment; courseHref?: string }) {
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

	return (
		<div data-testid="cold-assessment-exam" className={cn("flex h-dvh flex-col overflow-hidden bg-background", courseHref && "fixed inset-0 z-40")}>
			{/* Single unified exam top bar */}
			<header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-2.5 lg:px-8">
				<div className="flex min-w-0 items-center gap-2.5">
					<button
						type="button"
						onClick={async () => {
							await flushDraft();
							router.push(courseHref ?? "/");
						}}
						aria-label={courseHref ? "Back to course" : "Back to home"}
						className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<ArrowLeftIcon className="size-4" />
					</button>
					<h1 className="truncate font-title text-base font-medium text-foreground">
						{assessment.title}
					</h1>
				</div>


				<div className="flex shrink-0 items-center gap-3.5">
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
					{activeIndex < assessment.questions.length - 1 && (
						<Button
							type="button"
							size="sm"
							variant="outline"
							data-testid="cold-assessment-submit-btn"
							disabled={submitting}
							onClick={handleSubmitClick}
						>
							{submitting ? "Grading…" : "Submit assessment"}
						</Button>
					)}
				</div>
			</header>

			<main className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] overflow-hidden lg:grid-cols-[12rem_minmax(0,1fr)] lg:grid-rows-1">
				<nav
					aria-label="Questions"
					data-testid="cold-assessment-nav"
					className="lh-surface-subtle flex flex-wrap content-start items-center gap-2 border-b border-border p-4 lg:flex-col lg:items-stretch lg:border-r lg:border-b-0 lg:overflow-y-auto"
				>
					<span className="hidden px-2 py-2 font-prose text-sm font-medium text-muted-foreground lg:block">Questions</span>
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
									"flex h-8 min-w-8 cursor-pointer items-center justify-center rounded-md border px-2 font-mono text-xs tabular-nums transition-colors lg:justify-between lg:px-3",
									isCurrent
										? "border-primary bg-accent font-semibold text-foreground"
										: answered
											? isDontKnow
												? "border-dashed border-border bg-muted/40 text-muted-foreground hover:bg-accent"
												: "border-border bg-card text-foreground hover:bg-accent"
											: "border-transparent bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
								)}
							>
								<span><span className="hidden lg:inline">Question </span>{idx + 1}</span>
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

				<div className="min-w-0 overflow-y-auto font-prose">
					{activeQuestion && activeResp && (
						<section
							key={activeQuestion.id}
							data-testid={`cold-question-${activeQuestion.index + 1}`}
							className={cn("mx-auto grid min-w-0 grid-cols-1",
								activeQuestion.kind === "widget_check" ? "max-w-7xl xl:grid-cols-2" : "max-w-4xl")}
						>
							<div className="flex min-w-0 flex-col gap-4 px-6 pt-6 lg:px-8 lg:pt-10">
								{submitError && (
									<div role="alert" className="rounded-lg border border-destructive/40 lh-surface-subtle p-3 text-sm text-destructive">
										{submitError}
									</div>
								)}

								{submitting && (
									<div data-testid="cold-assessment-grading" className="rounded-lg border border-border lh-surface-subtle p-4 text-sm text-foreground">
										Grading all {assessment.questions.length} responses in one pass and updating your memory profile…
									</div>
								)}

								<div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
									<span className="font-mono tabular-nums">
										Question {activeQuestion.index + 1} of {assessment.questions.length}
									</span>
									{activeQuestion.kind === "widget_check" && (
										<span className="text-xs text-muted-foreground">Interactive</span>
									)}
								</div>

								<div className="max-w-[58ch] break-words font-title text-2xl leading-snug text-foreground lg:text-3xl">
									<ToolContentResponse className="[font-family:inherit]! [font-size:inherit]! [line-height:inherit]!">{activeQuestion.prompt}</ToolContentResponse>
								</div>

								{activeQuestion.kind === "widget_check" && activeQuestion.widget && (
									<div inert={activeResp.dontKnow} className={cn("grid gap-2 pt-2 transition-opacity", activeResp.dontKnow && "opacity-40")}>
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
							</div>

							<div className="min-w-0 px-6 py-6 lg:px-8">
								<div className="lh-surface-subtle rounded-lg border border-border">
									{activeQuestion.kind !== "widget_check" && (
										<div className={cn("flex flex-col gap-2 px-4 py-4 sm:px-6", activeResp.dontKnow && "opacity-40")}>
											<label htmlFor={`answer-${activeQuestion.id}`} className="text-xs font-medium text-muted-foreground">
												Your answer
											</label>
											<textarea
												id={`answer-${activeQuestion.id}`}
												data-testid="cold-answer-input"
												disabled={activeResp.dontKnow || submitting}
												value={activeResp.answerText}
												onChange={(e) => updateResponse(activeQuestion.id, { answerText: e.target.value })}
												placeholder="Write your answer…"
												rows={5}
												className="min-h-24 w-full resize-y bg-transparent text-base leading-relaxed text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
											/>
										</div>
									)}

									<div className={cn("flex flex-col gap-2 border-t border-border px-4 py-4 sm:px-6", activeQuestion.kind === "widget_check" && "min-h-[12rem] flex-1 border-t-0 pt-0", activeResp.dontKnow && "opacity-40")}>
										<label htmlFor={`thinking-${activeQuestion.id}`} className="text-xs text-muted-foreground">
											Your thinking
										</label>
										<textarea
											id={`thinking-${activeQuestion.id}`}
											data-testid="cold-thinking-input"
											disabled={activeResp.dontKnow || submitting}
											value={activeResp.thinking}
											onChange={(e) => updateResponse(activeQuestion.id, { thinking: e.target.value })}
											rows={activeQuestion.kind === "widget_check" ? 7 : 2}
											placeholder="Which method or principle did you choose, and why?"
											className={cn(
												"w-full bg-transparent text-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/50",
												activeQuestion.kind === "widget_check" ? "min-h-24 resize-y" : "resize-y",
											)}
										/>
									</div>
								</div>

								<div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,19rem)_1fr] xl:items-center">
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
												"text-xs",
												activeResp.dontKnow ? "bg-accent text-foreground" : "text-muted-foreground",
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
													data-testid="cold-assessment-submit-btn"
													disabled={submitting}
													onClick={handleSubmitClick}
												>
													<span>Submit assessment</span>
												</Button>
											)}
										</div>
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

	const gradeByQuestionId = useMemo(
		() => new Map(report.grades.map((g) => [g.questionId, g])),
		[report.grades],
	);

	const defaultQuestionId = useMemo(() => {
		const firstMissed = assessment.questions.find((q) => {
			const g = gradeByQuestionId.get(q.id);
			return g && g.verdict !== "correct";
		});
		return firstMissed?.id ?? assessment.questions[0]?.id ?? "";
	}, [assessment.questions, gradeByQuestionId]);

	const [selectedQuestionId, setSelectedQuestionId] = useState(defaultQuestionId);
	const selectedQuestion = assessment.questions.find((q) => q.id === selectedQuestionId) ?? assessment.questions[0];
	const selectedGrade = selectedQuestion ? gradeByQuestionId.get(selectedQuestion.id) : undefined;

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
			<header className="flex shrink-0 items-center justify-between gap-4 border-b border-border px-5 py-2.5 lg:px-8">
				<div className="flex min-w-0 items-center gap-2.5">
					<button
						type="button"
						onClick={() => router.push(courseHref ?? "/")}
						aria-label={courseHref ? "Back to course" : "Back to home"}
						className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<ArrowLeftIcon className="size-4" />
					</button>
					<h1 className="truncate font-title text-base font-medium text-foreground">
						{assessment.title}
					</h1>
					<span className="hidden font-mono text-xs tabular-nums text-muted-foreground sm:inline">
						· {formatElapsed(assessment.elapsedSeconds)}
					</span>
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

			{/* Full-viewport master-detail workspace */}
			<main className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-[340px_minmax(0,1fr)] xl:grid-cols-[380px_minmax(0,1fr)] lg:overflow-hidden lg:divide-x lg:divide-border">
				{/* Left rail: diagnostic summary + clickable question index */}
				<aside className="flex min-h-0 flex-col divide-y divide-border lg:overflow-y-auto">
					<section data-testid="cold-report-summary" className="grid gap-4 px-6 py-6">
						<div className="flex flex-wrap items-baseline justify-between gap-2">
							<div className="flex items-baseline gap-2.5">
								<span className="font-mono text-3xl font-medium tabular-nums text-foreground">
									{report.correctCount} / {report.totalQuestions}
								</span>
								<span className="font-mono text-sm tabular-nums text-muted-foreground">
									{report.accuracyPct}%
								</span>
							</div>
							<div className="flex flex-wrap gap-2.5 font-mono text-xs tabular-nums text-muted-foreground">
								{report.partialCount > 0 && <span>{report.partialCount} partial</span>}
								{report.incorrectCount > 0 && <span>{report.incorrectCount} incorrect</span>}
								{report.dontKnowCount > 0 && <span>{report.dontKnowCount} don&apos;t know</span>}
							</div>
						</div>

						<div className="grid gap-3 pt-1 text-xs">
							<div>
								<div className="text-muted-foreground">Confidence vs accuracy</div>
								<p className="mt-0.5 text-foreground">{calibrationText}</p>
							</div>
							<div>
								<div className="text-muted-foreground">Error pattern</div>
								<p className="mt-0.5 leading-relaxed text-foreground">{report.dominantPatternSummary}</p>
							</div>
						</div>

						{(report.blindSpotCount > 0 || report.repairedBlindSpotCount > 0) && (
							<div className="flex flex-col gap-1.5 pt-1 text-xs">
								{report.blindSpotCount > 0 && (
									<div data-testid="cold-report-blind-spots" className="flex items-center gap-1.5 text-foreground">
										<span aria-hidden="true" className="inline-block size-2 shrink-0 rounded-full" style={{ backgroundColor: "var(--lh-error)" }} />
										<span>
											<span className="font-mono font-medium tabular-nums">{report.blindSpotCount}</span>{" "}
											high-confidence {report.blindSpotCount === 1 ? "error" : "errors"} queued for retest
										</span>
									</div>
								)}
								{report.repairedBlindSpotCount > 0 && (
									<div className="flex items-center gap-1.5 text-foreground">
										<span aria-hidden="true" className="inline-block size-2 shrink-0 rounded-full" style={{ backgroundColor: "var(--lh-success)" }} />
										<span>
											<span className="font-mono font-medium tabular-nums">{report.repairedBlindSpotCount}</span>{" "}
											{report.repairedBlindSpotCount === 1 ? "blind spot" : "blind spots"} repaired
										</span>
									</div>
								)}
							</div>
						)}
					</section>

					<nav aria-label="Graded questions" className="flex flex-col divide-y divide-border/60">
						{assessment.questions.map((q) => {
							const g = gradeByQuestionId.get(q.id);
							if (!g) return null;
							const meta = verdictMeta(g.verdict);
							const missLabel = missClassLabel(g.missClass);
							const isSelected = selectedQuestion?.id === q.id;
							return (
								<button
									key={q.id}
									type="button"
									onClick={() => setSelectedQuestionId(q.id)}
									aria-current={isSelected ? "true" : undefined}
									className={cn(
										"flex w-full cursor-pointer flex-col gap-1 px-6 py-3.5 text-left transition-colors",
										isSelected ? "bg-accent/70" : "hover:bg-accent/40",
									)}
								>
									<div className="flex items-center justify-between gap-2 text-xs">
										<div className="flex flex-wrap items-center gap-1.5">
											<span className="font-mono tabular-nums text-muted-foreground">Q{q.index + 1}</span>
											<span className="flex items-center gap-1.5 font-medium text-foreground">
												<span aria-hidden="true" className="inline-block size-2 shrink-0 rounded-full" style={{ backgroundColor: meta.color }} />
												<span>{meta.label}</span>
											</span>
											{missLabel && <span className="text-muted-foreground">· {missLabel}</span>}
											{g.isBlindSpot && (
												<span className="font-medium" style={{ color: "var(--lh-error)" }}>
													· Blind spot
												</span>
											)}
										</div>
									</div>
									{q.revealedTopic && (
										<p className="truncate text-xs text-muted-foreground">{q.revealedTopic}</p>
									)}
									{q.revealedPropositions && q.revealedPropositions.length > 0 && (
										<p className="truncate text-[11px] text-muted-foreground/80">
											{q.revealedPropositions.map((p) => p.name).join(" · ")}
										</p>
									)}
								</button>
							);
						})}
					</nav>
				</aside>

				{/* Right detail canvas for the selected question */}
				<div className="min-h-0 border-t border-border px-6 py-6 lg:overflow-y-auto lg:border-t-0 lg:px-10 lg:py-8">
					{selectedQuestion && selectedGrade && (
						<ReportQuestionCard
							key={selectedQuestion.id}
							assessmentId={assessment.id}
							question={selectedQuestion}
							response={assessment.responses[selectedQuestion.id]}
							grade={selectedGrade}
							clarifications={assessment.clarifications?.[selectedQuestion.id] ?? []}
							onClarificationsChange={(msgs) => onUpdateClarifications(selectedQuestion.id, msgs)}
						/>
					)}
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
			className="grid gap-6"
		>
			<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
				<div className="flex flex-wrap items-center gap-2">
					<span className="font-mono tabular-nums text-muted-foreground">
						Q{question.index + 1}
					</span>
					<span className="flex items-center gap-1.5 font-medium text-foreground">
						<span aria-hidden="true" className="inline-block size-2 shrink-0 rounded-full" style={{ backgroundColor: meta.color }} />
						<span>{meta.label}</span>
					</span>
					{missLabel && <span className="text-muted-foreground">· {missLabel}</span>}
					{grade.isBlindSpot && (
						<span className="font-medium" style={{ color: "var(--lh-error)" }}>
							· Blind spot
						</span>
					)}
					{grade.repairedBlindSpot && (
						<span className="font-medium" style={{ color: "var(--lh-success)" }}>
							· Repaired
						</span>
					)}
				</div>
				{question.revealedTopic && (
					<span className="text-muted-foreground">{question.revealedTopic}</span>
				)}
			</div>

			<div className="max-w-[66ch] font-title text-xl font-normal tracking-tight leading-relaxed text-foreground">
				<ToolContentResponse className="[font-family:inherit]! [font-size:inherit]! [line-height:inherit]!">{question.prompt}</ToolContentResponse>
			</div>

			{question.revealedPropositions && question.revealedPropositions.length > 0 && (
				<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
					{question.revealedPropositions.map((prop, i) => (
						<span key={prop.id} title={prop.statement}>
							{i > 0 && <span className="mr-2 opacity-50">·</span>}
							{prop.name}
						</span>
					))}
				</div>
			)}

			<div className="grid gap-6 border-t border-border pt-6 xl:grid-cols-2">
				<div className="grid content-start gap-2.5 border-l-2 border-border pl-4 text-sm">
					<div className="flex items-center justify-between gap-2">
						<span className="text-xs font-medium text-muted-foreground">Your answer</span>
						{typeof response?.confidence === "number" && !response.dontKnow && (
							<ConfidenceReadout value={response.confidence} />
						)}
					</div>
					{response?.dontKnow ? (
						<p className="text-muted-foreground">Marked “I don&apos;t know”.</p>
					) : (
						<>
							<p className="whitespace-pre-wrap leading-relaxed text-foreground">
								{response?.answerText?.trim() || response?.widgetAnswer?.summary || "(Left blank)"}
							</p>
							{response?.thinking?.trim() && (
								<div className="border-t border-border/60 pt-2.5">
									<div className="text-xs text-muted-foreground">Your thinking</div>
									<p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">{response.thinking}</p>
								</div>
							)}
						</>
					)}
				</div>

				<div className="grid content-start gap-4 text-sm">
					<div>
						<div className="text-xs font-medium text-muted-foreground">Feedback</div>
						<div className="mt-1 leading-relaxed text-foreground">
							<ToolContentResponse>{grade.explanation}</ToolContentResponse>
						</div>
					</div>
					<div className="border-t border-border/60 pt-4">
						<div className="text-xs font-medium text-muted-foreground">Reference solution</div>
						<div className="mt-1 leading-relaxed text-foreground">
							<ToolContentResponse>{grade.correctSolution}</ToolContentResponse>
						</div>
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
											"rounded-lg border border-border p-3 text-sm",
											msg.role === "user" ? "lh-surface-subtle text-foreground" : "bg-background text-foreground",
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
