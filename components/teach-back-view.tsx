"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
	AlertTriangleIcon,
	ArrowLeftIcon,
	ArrowRightIcon,
	BookLockIcon,
	BookOpenCheckIcon,
	ClockIcon,
	DumbbellIcon,
	GitBranchIcon,
	HelpCircleIcon,
	Loader2Icon,
	RotateCcwIcon,
	SendIcon,
	XCircleIcon,
} from "lucide-react";
import type {
	ClientTeachBack,
	TeachBackChainDiagnosis,
	TeachBackPropositionDiagnosis,
	TeachBackPropositionOutcome,
} from "@/src/core";
import { ConfidenceControl } from "@/components/confidence-rail";
import { DictationBar, joinDictation, useDictation } from "@/components/dictation";
import { HostDialog } from "@/components/host-dialog";
import { SessionStarter } from "@/components/start-session";
import { Button } from "@/components/ui/button";
import { useSafeRouter } from "@/components/use-safe-router";
import { cn } from "@/lib/utils";

const DEFAULT_SELF_CONFIDENCE = 60;

function formatElapsed(seconds: number): string {
	const safe = Math.max(0, Math.floor(seconds));
	const m = Math.floor(safe / 60);
	const s = safe % 60;
	return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function outcomeMeta(outcome: TeachBackPropositionOutcome): {
	label: string;
	color: string;
} {
	switch (outcome) {
		case "autonomous":
			return { label: "Autonomous", color: "var(--lh-success)" };
		case "prompted":
			return { label: "Prompted", color: "var(--lh-warning)" };
		case "omitted":
			return { label: "Omitted", color: "var(--lh-muted-foreground)" };
		case "inaccurate":
			return { label: "Inaccurate", color: "var(--lh-error)" };
	}
}

function chainStatusMeta(status: TeachBackChainDiagnosis["status"]): {
	label: string;
	color: string;
} {
	switch (status) {
		case "held":
			return { label: "Held", color: "var(--lh-success)" };
		case "partial":
			return { label: "Partial", color: "var(--lh-warning)" };
		case "broken":
			return { label: "Broken", color: "var(--lh-error)" };
		case "omitted":
			return { label: "Omitted", color: "var(--lh-muted-foreground)" };
	}
}

function ExitConfirmDialog({
	onCancel,
	onConfirm,
}: {
	onCancel: () => void;
	onConfirm: () => void;
}) {
	const headingId = useId();
	const cancelRef = useRef<HTMLButtonElement>(null);

	return (
		<HostDialog
			open
			aria-labelledby={headingId}
			initialFocusRef={cancelRef}
			onClose={() => {
				onCancel();
				return "closed";
			}}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center lh-scrim p-4" }}
			frame={<div className="w-full max-w-md rounded-[var(--lh-radius-lg)] border border-border lh-surface-raised p-5" />}
		>
			<h2 id={headingId} className="font-title text-lg font-medium text-foreground">
				Leave closed-book teach-back?
			</h2>
			<p className="mt-2 text-sm leading-relaxed text-muted-foreground">
				Leaving now exits the closed-book screen. Your draft stays saved, but you will not receive an evaluation until you finish without notes.
			</p>
			<div className="mt-5 flex items-center justify-end gap-2">
				<Button ref={cancelRef} type="button" variant="ghost" size="sm" onClick={onCancel}>
					Stay closed-book
				</Button>
				<Button type="button" variant="destructive" size="sm" data-testid="confirm-exit-teach-back" onClick={onConfirm}>
					Exit session
				</Button>
			</div>
		</HostDialog>
	);
}

function TeachBackReportView({
	teachBack,
}: {
	teachBack: ClientTeachBack;
}) {
	const router = useSafeRouter();
	const report = teachBack.report!;
	const starterRef = useRef(new SessionStarter());
	const [launchingPractice, setLaunchingPractice] = useState(false);
	const [retrying, setRetrying] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);
	const [showTranscript, setShowTranscript] = useState(false);

	const gapTargets = useMemo(() => {
		const byId = new Map<string, { id: string; name: string; statement: string }>();
		for (const prop of report.propositions) {
			if (prop.outcome === "omitted" || prop.outcome === "inaccurate") {
				byId.set(prop.nodeId, {
					id: prop.nodeId,
					name: prop.name,
					statement: prop.statement,
				});
			}
		}
		return [...byId.values()];
	}, [report.propositions]);

	const launchPracticeOnGaps = async () => {
		if (launchingPractice || gapTargets.length === 0) return;
		setLaunchingPractice(true);
		setActionError(null);
		try {
			const url = await starterRef.current.start(
				{
					title: `Teach-back gaps: ${teachBack.scope.label}`,
					kind: "practice",
					...(teachBack.scope.courseId ? { folderId: teachBack.scope.courseId } : {}),
					graphContext: { propositions: gapTargets },
				},
				fetch,
			);
			router.push(url);
		} catch (err) {
			setActionError(err instanceof Error ? err.message : "Could not launch targeted practice.");
			setLaunchingPractice(false);
		}
	};

	const retryClosedBook = async () => {
		if (retrying) return;
		setRetrying(true);
		setActionError(null);
		try {
			const payload =
				teachBack.scope.kind === "lesson" && teachBack.scope.chatId
					? { chatId: teachBack.scope.chatId }
					: teachBack.scope.kind === "course" && teachBack.scope.courseId
						? {
							courseId: teachBack.scope.courseId,
							...(teachBack.scope.lessonChatIds ? { lessonChatIds: teachBack.scope.lessonChatIds } : {}),
						}
						: teachBack.scope.kind === "cluster" && teachBack.scope.clusterId
							? { clusterId: teachBack.scope.clusterId }
							: { nodeIds: teachBack.scope.nodeIds ?? [], title: teachBack.title };

			const res = await fetch("/api/teach-back", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
			});
			const data = await res.json().catch(() => ({})) as { teachBack?: { id: string }; error?: string };
			if (!res.ok || !data.teachBack?.id) {
				throw new Error(data.error || "Could not restart closed-book teach-back.");
			}
			router.push(`/teach-back/${data.teachBack.id}`);
		} catch (err) {
			setActionError(err instanceof Error ? err.message : "Could not restart closed-book teach-back.");
			setRetrying(false);
		}
	};

	const calibrationLine = useMemo(() => {
		if (report.selfConfidencePct === null || report.calibrationGapPct === null) {
			return "No self-rating recorded";
		}
		if (Math.abs(report.calibrationGapPct) <= 10) {
			return `Well calibrated (${report.selfConfidencePct}% self-rated vs ${report.scorePct}% actual)`;
		}
		return report.calibrationGapPct > 0
			? `Overconfident by ${Math.round(report.calibrationGapPct)} pts (${report.selfConfidencePct}% vs ${report.scorePct}%)`
			: `Underconfident by ${Math.round(Math.abs(report.calibrationGapPct))} pts (${report.selfConfidencePct}% vs ${report.scorePct}%)`;
	}, [report.selfConfidencePct, report.calibrationGapPct, report.scorePct]);

	return (
		<div
			data-testid="teach-back-report"
			className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background"
		>
			<header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-6 py-3">
				<div className="flex min-w-0 items-center gap-3">
					<button
						type="button"
						onClick={() => router.push(teachBack.scope.chatId ? `/chat/${teachBack.scope.chatId}` : "/")}
						className="flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
					>
						<ArrowLeftIcon className="size-3.5" aria-hidden="true" />
						<span>{teachBack.scope.chatId ? "Back to lesson" : "Home"}</span>
					</button>
					<span className="text-border" aria-hidden="true">/</span>
					<div className="min-w-0">
						<h1 className="truncate font-title text-base font-medium text-foreground">{teachBack.title}</h1>
						<p className="text-xs text-muted-foreground">
							Book reopened · {formatElapsed(teachBack.elapsedSeconds)} elapsed
						</p>
					</div>
				</div>

				<div className="flex flex-wrap items-center gap-2">
					<Button
						type="button"
						variant="outline"
						size="sm"
						data-testid="retry-teach-back-btn"
						disabled={retrying}
						onClick={() => void retryClosedBook()}
					>
						<RotateCcwIcon className="size-3.5" aria-hidden="true" />
						<span>{retrying ? "Starting…" : "Retry closed-book"}</span>
					</Button>
					{gapTargets.length > 0 && (
						<Button
							type="button"
							size="sm"
							data-testid="practice-gaps-btn"
							disabled={launchingPractice}
							onClick={() => void launchPracticeOnGaps()}
						>
							<DumbbellIcon className="size-3.5" aria-hidden="true" />
							<span>
								{launchingPractice
									? "Starting practice…"
									: `Practice gaps now (${gapTargets.length})`}
							</span>
						</Button>
					)}
				</div>
			</header>

			<main className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
				<div className="mx-auto max-w-3xl space-y-6">
					{actionError && (
						<p role="alert" className="text-xs text-destructive">{actionError}</p>
					)}

					<section className="grid gap-3 sm:grid-cols-4">
						<div className="rounded-[var(--lh-radius-md)] border border-border bg-card p-3.5">
							<p className="text-xs text-muted-foreground">Autonomous</p>
							<p className="mt-1 font-mono text-2xl font-medium tabular-nums" style={{ color: "var(--lh-success)" }}>
								{report.autonomousCount}
							</p>
							<p className="mt-0.5 text-[11px] text-muted-foreground">of {report.totalPropositions}</p>
						</div>
						<div className="rounded-[var(--lh-radius-md)] border border-border bg-card p-3.5">
							<p className="text-xs text-muted-foreground">Prompted</p>
							<p className="mt-1 font-mono text-2xl font-medium tabular-nums" style={{ color: "var(--lh-warning)" }}>
								{report.promptedCount}
							</p>
							<p className="mt-0.5 text-[11px] text-muted-foreground">needed follow-up</p>
						</div>
						<div className="rounded-[var(--lh-radius-md)] border border-border bg-card p-3.5">
							<p className="text-xs text-muted-foreground">Omitted</p>
							<p className="mt-1 font-mono text-2xl font-medium tabular-nums text-foreground">
								{report.omittedCount}
							</p>
							<p className="mt-0.5 text-[11px] text-muted-foreground">queued for review</p>
						</div>
						<div className="rounded-[var(--lh-radius-md)] border border-border bg-card p-3.5">
							<p className="text-xs text-muted-foreground">Inaccurate</p>
							<p className="mt-1 font-mono text-2xl font-medium tabular-nums" style={{ color: "var(--lh-error)" }}>
								{report.inaccurateCount}
							</p>
							<p className="mt-0.5 text-[11px] text-muted-foreground">misconceptions</p>
						</div>
					</section>

					<section className="rounded-[var(--lh-radius-md)] border border-border bg-card p-4 space-y-3">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<h2 className="font-title text-base font-medium text-foreground">Diagnostic synthesis</h2>
							<span className="font-mono text-xs tabular-nums text-muted-foreground">
								{calibrationLine}
							</span>
						</div>
						<p className="text-sm leading-relaxed text-foreground">{report.summary}</p>
						<div className="grid gap-3 border-t border-border pt-3 sm:grid-cols-2">
							<div className="lh-surface-subtle rounded-[var(--lh-radius-sm)] border border-border p-3">
								<p className="text-xs font-medium text-foreground">Strongest anchor</p>
								<p className="mt-1 text-xs leading-relaxed text-muted-foreground">{report.solidPoint}</p>
							</div>
							<div className="lh-surface-subtle rounded-[var(--lh-radius-sm)] border border-border p-3">
								<p className="text-xs font-medium text-foreground">Primary gap to close</p>
								<p className="mt-1 text-xs leading-relaxed text-muted-foreground">{report.mainGap}</p>
							</div>
						</div>
						{report.isOverconfidentBlindSpot && (
							<div className="flex items-start gap-2 rounded-[var(--lh-radius-sm)] border border-border px-3 py-2 text-xs text-muted-foreground">
								<AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" style={{ color: "var(--lh-warning)" }} aria-hidden="true" />
								<span>
									High self-rating with key gaps detected — flagged as a metacognitive blind spot in Study Time and prioritized in Review today.
								</span>
							</div>
						)}
					</section>

					<section className="space-y-3">
						<h2 className="font-title text-base font-medium text-foreground">
							Propositions ({report.propositions.length})
						</h2>
						<div className="space-y-2.5">
							{report.propositions.map((prop: TeachBackPropositionDiagnosis) => {
								const meta = outcomeMeta(prop.outcome);
								return (
									<article
										key={prop.nodeId}
										data-testid={`teach-back-prop-${prop.outcome}`}
										className="rounded-[var(--lh-radius-md)] border border-border bg-card p-4 space-y-2"
									>
										<div className="flex flex-wrap items-start justify-between gap-2">
											<div className="min-w-0 flex-1">
												<h3 className="text-sm font-medium text-foreground">{prop.name}</h3>
												<p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
													{prop.statement}
												</p>
											</div>
											<span
												className="lh-pill shrink-0 border border-border text-xs font-medium"
												style={{ color: meta.color }}
											>
												{meta.label}
											</span>
										</div>
										{prop.evidence && (
											<p className="text-xs leading-relaxed text-foreground/90">{prop.evidence}</p>
										)}
										{prop.outcome === "inaccurate" && (
											<div className="grid gap-2 border-t border-border pt-2.5 sm:grid-cols-2">
												<div className="lh-surface-subtle rounded-[var(--lh-radius-sm)] border border-border p-2.5">
													<p className="text-[11px] font-medium" style={{ color: "var(--lh-error)" }}>
														What you said
													</p>
													<p className="mt-1 text-xs leading-relaxed text-foreground">
														{prop.learnerSaid || "Unclear or inverted causal claim."}
													</p>
												</div>
												<div className="lh-surface-subtle rounded-[var(--lh-radius-sm)] border border-border p-2.5">
													<p className="text-[11px] font-medium" style={{ color: "var(--lh-success)" }}>
														What actually holds
													</p>
													<p className="mt-1 text-xs leading-relaxed text-foreground">
														{prop.whatActuallyHolds || prop.statement}
													</p>
												</div>
											</div>
										)}
									</article>
								);
							})}
						</div>
					</section>

					{report.chains.length > 0 && (
						<section className="space-y-3">
							<h2 className="flex items-center gap-2 font-title text-base font-medium text-foreground">
								<GitBranchIcon className="size-4 text-muted-foreground" aria-hidden="true" />
								<span>Causal chains ({report.chains.length})</span>
							</h2>
							<div className="space-y-2.5">
								{report.chains.map((chain) => {
									const meta = chainStatusMeta(chain.status);
									return (
										<article
											key={chain.chainId}
											data-testid={`teach-back-chain-${chain.status}`}
											className="rounded-[var(--lh-radius-md)] border border-border bg-card p-4 space-y-2"
										>
											<div className="flex flex-wrap items-center justify-between gap-2">
												<p className="text-xs font-medium text-foreground">
													{chain.premiseNames.join(" + ")}
													<span className="mx-1.5 text-muted-foreground" aria-hidden="true">→</span>
													{chain.conclusionName}
												</p>
												<span
													className="lh-pill shrink-0 border border-border text-xs font-medium"
													style={{ color: meta.color }}
												>
													{meta.label}
												</span>
											</div>
											{chain.breakPoint && (
												<p className="text-xs text-muted-foreground">
													<span className="font-medium text-foreground">Break point: </span>
													{chain.breakPoint}
												</p>
											)}
											{chain.note && (
												<p className="text-xs leading-relaxed text-muted-foreground">{chain.note}</p>
											)}
										</article>
									);
								})}
							</div>
						</section>
					)}

					<section className="rounded-[var(--lh-radius-md)] border border-border bg-card p-4">
						<button
							type="button"
							onClick={() => setShowTranscript((v) => !v)}
							className="flex w-full items-center justify-between text-left text-xs font-medium text-foreground cursor-pointer"
						>
							<span>Your closed-book transcript</span>
							<span className="text-muted-foreground">{showTranscript ? "Hide" : "Show"}</span>
						</button>
						{showTranscript && (
							<div className="mt-3 space-y-3 border-t border-border pt-3 text-xs leading-relaxed">
								<div>
									<p className="font-medium text-muted-foreground">Initial explanation</p>
									<p className="mt-1 whitespace-pre-wrap text-foreground">{teachBack.monologue}</p>
								</div>
								{teachBack.probingTurns.length > 0 && (
									<div className="space-y-2 border-t border-border pt-3">
										<p className="font-medium text-muted-foreground">Skeptical peer probing</p>
										{teachBack.probingTurns.map((turn) => (
											<div key={turn.id} className="lh-surface-subtle rounded-[var(--lh-radius-sm)] border border-border p-2.5">
												<p className="text-[11px] font-medium text-muted-foreground">
													{turn.role === "student" ? "Skeptical peer" : "You"}
												</p>
												<p className="mt-0.5 whitespace-pre-wrap text-foreground">{turn.text}</p>
											</div>
										))}
									</div>
								)}
							</div>
						)}
					</section>
				</div>
			</main>
		</div>
	);
}

export function TeachBackView({ initialTeachBack }: { initialTeachBack: ClientTeachBack }) {
	const router = useSafeRouter();
	const [teachBack, setTeachBack] = useState<ClientTeachBack>(initialTeachBack);
	const [monologue, setMonologue] = useState<string>(initialTeachBack.monologue);
	const [replyText, setReplyText] = useState<string>("");
	const [elapsedSeconds, setElapsedSeconds] = useState<number>(initialTeachBack.elapsedSeconds);
	const [selfConfidence, setSelfConfidence] = useState<number | null>(initialTeachBack.selfConfidence);
	const [busy, setBusy] = useState<boolean>(false);
	const [error, setError] = useState<string | null>(null);
	const [exitConfirmOpen, setExitConfirmOpen] = useState<boolean>(false);
	const [monologueExpanded, setMonologueExpanded] = useState<boolean>(false);

	const isClosedBook = teachBack.status !== "evaluated";
	const elapsedRef = useRef(elapsedSeconds);
	elapsedRef.current = elapsedSeconds;
	const monologueRef = useRef(monologue);
	monologueRef.current = monologue;

	useEffect(() => {
		if (!isClosedBook || teachBack.status === "evaluating") return;
		const timer = setInterval(() => {
			setElapsedSeconds((prev) => prev + 1);
		}, 1000);
		return () => clearInterval(timer);
	}, [isClosedBook, teachBack.status]);

	const appendDictation = useCallback((spoken: string) => {
		if (teachBack.status === "free_recall") {
			setMonologue((prev) => joinDictation(prev, spoken));
		} else if (teachBack.status === "probing") {
			setReplyText((prev) => joinDictation(prev, spoken));
		}
	}, [teachBack.status]);

	const dictation = useDictation({
		append: appendDictation,
		destination: "explicit",
		disabled: busy || (teachBack.status !== "free_recall" && teachBack.status !== "probing"),
	});

	const flushDraft = useCallback(async () => {
		if (teachBack.status !== "free_recall") return;
		try {
			await fetch(`/api/teach-back/${teachBack.id}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					monologue: monologueRef.current,
					elapsedSeconds: elapsedRef.current,
				}),
			});
		} catch {
			// Best-effort draft save.
		}
	}, [teachBack.id, teachBack.status]);

	useEffect(() => {
		if (teachBack.status !== "free_recall") return;
		const id = setTimeout(() => {
			void flushDraft();
		}, 2500);
		return () => clearTimeout(id);
	}, [monologue, teachBack.status, flushDraft]);

	const handleSubmitMonologue = async () => {
		if (busy) return;
		await dictation.finish();
		const text = monologueRef.current.trim();
		if (!text) {
			setError("Explain the topic in your own words before submitting.");
			return;
		}
		setBusy(true);
		setError(null);
		try {
			const res = await fetch(`/api/teach-back/${teachBack.id}/monologue`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					monologue: text,
					elapsedSeconds: elapsedRef.current,
				}),
			});
			const data = await res.json().catch(() => ({})) as { teachBack?: ClientTeachBack; error?: string };
			if (!res.ok || !data.teachBack) {
				throw new Error(data.error || "Could not submit explanation.");
			}
			setTeachBack(data.teachBack);
			setMonologue(data.teachBack.monologue);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not submit explanation.");
		} finally {
			setBusy(false);
		}
	};

	const handleReplyProbe = async (dontKnow = false) => {
		if (busy) return;
		await dictation.finish();
		const text = dontKnow ? "I don't know." : replyText.trim();
		if (!dontKnow && !text) {
			setError("Write or dictate a reply, or choose “I don't know”.");
			return;
		}
		setBusy(true);
		setError(null);
		try {
			const res = await fetch(`/api/teach-back/${teachBack.id}/probe`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					text,
					dontKnow,
					elapsedSeconds: elapsedRef.current,
				}),
			});
			const data = await res.json().catch(() => ({})) as { teachBack?: ClientTeachBack; error?: string };
			if (!res.ok || !data.teachBack) {
				throw new Error(data.error || "Could not send reply.");
			}
			setTeachBack(data.teachBack);
			setReplyText("");
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not send reply.");
		} finally {
			setBusy(false);
		}
	};

	const handleFinishProbing = async () => {
		if (busy) return;
		await dictation.finish();
		setBusy(true);
		setError(null);
		try {
			const res = await fetch(`/api/teach-back/${teachBack.id}/finish`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					monologue: teachBack.status === "free_recall" ? monologueRef.current : undefined,
					elapsedSeconds: elapsedRef.current,
				}),
			});
			const data = await res.json().catch(() => ({})) as { teachBack?: ClientTeachBack; error?: string };
			if (!res.ok || !data.teachBack) {
				throw new Error(data.error || "Could not move to evaluation.");
			}
			setTeachBack(data.teachBack);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not move to evaluation.");
		} finally {
			setBusy(false);
		}
	};

	const handleEvaluate = async (confidenceOverride?: number | null) => {
		if (busy) return;
		setBusy(true);
		setError(null);
		const finalConfidence = confidenceOverride !== undefined ? confidenceOverride : selfConfidence;
		setTeachBack((prev) => ({ ...prev, status: "evaluating", selfConfidence: finalConfidence }));
		try {
			const res = await fetch(`/api/teach-back/${teachBack.id}/evaluate`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					selfConfidence: finalConfidence,
					elapsedSeconds: elapsedRef.current,
				}),
			});
			const data = await res.json().catch(() => ({})) as { teachBack?: ClientTeachBack; error?: string };
			if (!res.ok || !data.teachBack) {
				throw new Error(data.error || "Could not evaluate teach-back.");
			}
			setTeachBack(data.teachBack);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not evaluate teach-back.");
			setTeachBack((prev) => ({ ...prev, status: "ready_to_evaluate" }));
		} finally {
			setBusy(false);
		}
	};

	if (teachBack.status === "evaluated" && teachBack.report) {
		return <TeachBackReportView teachBack={teachBack} />;
	}

	const phaseLabel =
		teachBack.status === "free_recall"
			? "Step 1 of 3 · Free recall"
			: teachBack.status === "probing"
				? `Step 2 of 3 · Skeptical peer (${teachBack.probingTurnCount}/${teachBack.maxProbingTurns})`
				: "Step 3 of 3 · Self-check";

	return (
		<div
			data-testid="teach-back-closed-book"
			className="fixed inset-0 z-40 flex flex-col overflow-hidden bg-background"
		>
			<header className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-6 py-3">
				<div className="flex min-w-0 items-center gap-3">
					<span className="lh-pill flex shrink-0 items-center gap-1.5 border border-border bg-card text-xs font-medium text-foreground">
						<BookLockIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
						<span>Closed book</span>
					</span>
					<div className="min-w-0">
						<h1 className="truncate font-title text-base font-medium text-foreground">
							{teachBack.scope.label}
						</h1>
						<p className="font-mono text-xs tabular-nums text-muted-foreground">{phaseLabel}</p>
					</div>
				</div>

				<div className="flex items-center gap-3">
					<span className="flex items-center gap-1.5 font-mono text-xs tabular-nums text-muted-foreground">
						<ClockIcon className="size-3.5" aria-hidden="true" />
						<span>{formatElapsed(elapsedSeconds)}</span>
					</span>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						data-testid="exit-teach-back-btn"
						disabled={busy}
						onClick={() => setExitConfirmOpen(true)}
					>
						Exit
					</Button>
				</div>
			</header>

			<main className="min-h-0 flex-1 overflow-y-auto px-6 py-8">
				<div className="mx-auto max-w-2xl space-y-6">
					{error && (
						<div role="alert" className="rounded-[var(--lh-radius-md)] border border-destructive/40 bg-card px-4 py-3 text-xs text-destructive">
							{error}
						</div>
					)}

					{teachBack.status === "free_recall" && (
						<section data-testid="teach-back-tempo-1" className="space-y-5">
							<div className="space-y-2">
								<p className="text-xs font-medium text-muted-foreground">No notes · No outline · Your own words</p>
								<h2 className="font-title text-xl font-medium leading-snug text-foreground">
									{teachBack.prompt}
								</h2>
							</div>

							<div className="space-y-2.5">
								<DictationBar dictation={dictation} disabled={busy} />
								<textarea
									data-testid="teach-back-monologue-input"
									aria-label="Closed-book explanation"
									value={monologue}
									onChange={(e) => setMonologue(e.target.value)}
									disabled={busy}
									rows={12}
									placeholder="Speak continuously using Dictate above, or write your explanation here from scratch…"
									className="lh-field w-full resize-y rounded-[var(--lh-radius-md)] border border-border px-4 py-3 text-sm leading-relaxed text-foreground outline-none transition-colors focus:border-primary/50"
								/>
							</div>

							<div className="flex flex-wrap items-center justify-between gap-3">
								<p className="text-xs text-muted-foreground">
									Take 1–3 minutes. Focus on why the ideas connect, not just definitions.
								</p>
								<Button
									type="button"
									size="sm"
									data-testid="submit-monologue-btn"
									disabled={busy || monologue.trim().length === 0}
									onClick={() => void handleSubmitMonologue()}
								>
									{busy ? (
										<>
											<Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
											<span>Listening…</span>
										</>
									) : (
										<>
											<span>Submit explanation</span>
											<ArrowRightIcon className="size-3.5" aria-hidden="true" />
										</>
									)}
								</Button>
							</div>
						</section>
					)}

					{teachBack.status === "probing" && (
						<section data-testid="teach-back-tempo-2" className="space-y-5">
							<div className="rounded-[var(--lh-radius-md)] border border-border bg-card p-3.5">
								<button
									type="button"
									onClick={() => setMonologueExpanded((v) => !v)}
									className="flex w-full items-center justify-between text-left text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer"
								>
									<span>Your initial explanation</span>
									<span>{monologueExpanded ? "Hide" : "Show"}</span>
								</button>
								{monologueExpanded && (
									<p className="mt-2 whitespace-pre-wrap border-t border-border pt-2 text-xs leading-relaxed text-foreground">
										{teachBack.monologue}
									</p>
								)}
							</div>

							<div className="space-y-3">
								{teachBack.probingTurns.map((turn) => (
									<div
										key={turn.id}
										data-testid={`teach-back-turn-${turn.role}`}
										className={cn(
											"rounded-[var(--lh-radius-md)] border border-border p-4 text-sm leading-relaxed",
											turn.role === "student" ? "bg-card text-foreground" : "lh-surface-subtle text-foreground",
										)}
									>
										<p className="mb-1 text-xs font-medium text-muted-foreground">
											{turn.role === "student" ? "Skeptical peer" : "You"}
										</p>
										<p className="whitespace-pre-wrap">{turn.text}</p>
									</div>
								))}
							</div>

							<div className="space-y-3 rounded-[var(--lh-radius-md)] border border-border bg-card p-4">
								<DictationBar dictation={dictation} disabled={busy} />
								<textarea
									data-testid="teach-back-probe-input"
									aria-label="Reply to skeptical peer"
									value={replyText}
									onChange={(e) => setReplyText(e.target.value)}
									disabled={busy}
									rows={4}
									placeholder="Answer concisely — or click “I don't know” if you don't recall this link."
									className="lh-field w-full resize-y rounded-[var(--lh-radius-md)] border border-border px-3.5 py-2.5 text-sm leading-relaxed text-foreground outline-none transition-colors focus:border-primary/50"
								/>
								<div className="flex flex-wrap items-center justify-between gap-2">
									<div className="flex items-center gap-2">
										<Button
											type="button"
											variant="ghost"
											size="sm"
											data-testid="teach-back-dont-know-btn"
											disabled={busy}
											onClick={() => void handleReplyProbe(true)}
										>
											<HelpCircleIcon className="size-3.5" aria-hidden="true" />
											<span>I don&apos;t know</span>
										</Button>
										<Button
											type="button"
											variant="outline"
											size="sm"
											data-testid="finish-probing-btn"
											disabled={busy}
											onClick={() => void handleFinishProbing()}
										>
											Finish &amp; evaluate
										</Button>
									</div>
									<Button
										type="button"
										size="sm"
										data-testid="send-probe-reply-btn"
										disabled={busy || replyText.trim().length === 0}
										onClick={() => void handleReplyProbe(false)}
									>
										{busy ? (
											<>
												<Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
												<span>Thinking…</span>
											</>
										) : (
											<>
												<SendIcon className="size-3.5" aria-hidden="true" />
												<span>Send reply</span>
											</>
										)}
									</Button>
								</div>
							</div>
						</section>
					)}

					{(teachBack.status === "ready_to_evaluate" || teachBack.status === "evaluating") && (
						<section data-testid="teach-back-tempo-3a" className="space-y-5">
							{teachBack.probingTurns.length > 0 && (
								<div className="lh-surface-subtle rounded-[var(--lh-radius-md)] border border-border p-4 text-sm text-foreground">
									<p className="text-xs font-medium text-muted-foreground">Skeptical peer</p>
									<p className="mt-1 leading-relaxed">
										{teachBack.probingTurns[teachBack.probingTurns.length - 1]?.role === "student"
											? teachBack.probingTurns[teachBack.probingTurns.length - 1]!.text
											: "Probing complete. Ready to reopen the book and check your explanation."}
									</p>
								</div>
							)}

							<div className="rounded-[var(--lh-radius-md)] border border-border bg-card p-5 space-y-4">
								<div>
									<p className="text-xs font-medium text-muted-foreground">Quick calibration check (optional)</p>
									<h2 className="mt-1 font-title text-lg font-medium text-foreground">
										Before opening the book: how well do you feel you explained this topic?
									</h2>
								</div>

								<ConfidenceControl
									label="Self-rating"
									value={selfConfidence ?? DEFAULT_SELF_CONFIDENCE}
									disabled={busy || teachBack.status === "evaluating"}
									onChange={(val) => setSelfConfidence(val)}
								/>

								<div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
									<Button
										type="button"
										variant="ghost"
										size="sm"
										data-testid="skip-rating-evaluate-btn"
										disabled={busy || teachBack.status === "evaluating"}
										onClick={() => void handleEvaluate(null)}
									>
										Skip rating &amp; evaluate
									</Button>
									<Button
										type="button"
										size="sm"
										data-testid="evaluate-teach-back-btn"
										disabled={busy || teachBack.status === "evaluating"}
										onClick={() => void handleEvaluate(selfConfidence ?? DEFAULT_SELF_CONFIDENCE)}
									>
										{busy || teachBack.status === "evaluating" ? (
											<>
												<Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
												<span>Evaluating explanation…</span>
											</>
										) : (
											<>
												<BookOpenCheckIcon className="size-3.5" aria-hidden="true" />
												<span>Open book &amp; evaluate</span>
											</>
										)}
									</Button>
								</div>
							</div>
						</section>
					)}
				</div>
			</main>

			{exitConfirmOpen && (
				<ExitConfirmDialog
					onCancel={() => setExitConfirmOpen(false)}
					onConfirm={() => {
						setExitConfirmOpen(false);
						void flushDraft();
						router.push(teachBack.scope.chatId ? `/chat/${teachBack.scope.chatId}` : "/");
					}}
				/>
			)}
		</div>
	);
}

export function TeachBackNotFound() {
	const router = useSafeRouter();
	return (
		<div className="flex h-full flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
			<XCircleIcon className="size-8 text-muted-foreground" aria-hidden="true" />
			<h1 className="font-title text-lg font-medium text-foreground">Teach-back session not found</h1>
			<p className="max-w-sm text-xs text-muted-foreground">
				This closed-book teach-back session may have been deleted or does not exist.
			</p>
			<Button type="button" variant="outline" size="sm" onClick={() => router.push("/")}>
				<ArrowLeftIcon className="size-3.5" aria-hidden="true" />
				<span>Back to home</span>
			</Button>
		</div>
	);
}
