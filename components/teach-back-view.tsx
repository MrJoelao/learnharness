"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
	ArrowLeftIcon,
	ArrowRightIcon,
	ArrowUpIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	ClockIcon,
	Loader2Icon,
	MicIcon,
	SquareIcon,
	XCircleIcon,
} from "lucide-react";
import type {
	ClientTeachBack,
	TeachBackChainDiagnosis,
	TeachBackPropositionDiagnosis,
	TeachBackPropositionOutcome,
} from "@/src/core";
import { ConfidenceControl } from "@/components/confidence-rail";
import { joinDictation, useDictation, type Dictation } from "@/components/dictation";
import { HostDialog } from "@/components/host-dialog";
import { SessionStarter } from "@/components/start-session";
import { mountCopyAction } from "@/components/topic-split-chat/controls";
import { createUserMessage, type UserMessage } from "@/components/topic-split-chat/user-message";
import { Button } from "@/components/ui/button";
import { useSafeRouter } from "@/components/use-safe-router";
import { cn } from "@/lib/utils";

const DEFAULT_SELF_CONFIDENCE = 60;
const SHELLDESK_METER_CELLS = Array.from({ length: 40 }, (_, index) => index);

function TeachBackDictationMeter({ dictation }: { dictation: Dictation }) {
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
			className="lh-shelldesk-dictation-bar flex min-h-9 min-w-0 flex-1 items-center gap-2 py-2"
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

function TeachBackPeerTurn({ text }: { text: string }) {
	const hostRef = useRef<HTMLElement>(null);
	useEffect(() => {
		const el = hostRef.current;
		if (!el) return;
		const scope = new AbortController();
		const button = mountCopyAction(() => text, "reply", scope.signal);
		el.append(button);
		return () => {
			scope.abort();
			button.remove();
		};
	}, [text]);

	return (
		<article
			ref={hostRef}
			data-testid="teach-back-turn-student"
			className="slp-assistant-message slp-assistant-message--assistant"
		>
			<div className="mb-1 text-xs font-medium text-muted-foreground">Skeptical peer</div>
			<p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">{text}</p>
		</article>
	);
}

function TeachBackLearnerTurn(props: {
	text: string;
	locked: boolean;
	hasFollowing: boolean;
	onEdit: (nextText: string) => Promise<string | null>;
	onDelete: () => Promise<string | null>;
}) {
	const hostRef = useRef<HTMLDivElement>(null);
	const messageRef = useRef<UserMessage>(null);
	const latestRef = useRef(props);

	useEffect(() => {
		latestRef.current = props;
		messageRef.current?.update(props.text);
		messageRef.current?.setLocked(props.locked);
	}, [props]);

	useEffect(() => {
		const host = hostRef.current;
		if (!host) return;
		const scope = new AbortController();
		const msg = createUserMessage(latestRef.current.text, {
			signal: scope.signal,
			unlimitedEdit: true,
			hasFollowing: () => latestRef.current.hasFollowing,
			edit: (nextText) => latestRef.current.onEdit(nextText),
			remove: () => latestRef.current.onDelete(),
		});
		msg.setLocked(latestRef.current.locked);
		messageRef.current = msg;
		host.append(msg.element);
		return () => {
			scope.abort();
			msg.dispose();
			messageRef.current = null;
		};
	}, []);

	return <div ref={hostRef} data-testid="teach-back-turn-learner" className="flex flex-col" />;
}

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
			return { label: "Omitted", color: "var(--muted-foreground)" };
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
			return { label: "Omitted", color: "var(--muted-foreground)" };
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
			frame={<div className="w-full max-w-md rounded-xl border border-border lh-surface-raised p-5" />}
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

type TeachBackPropFilter = "all" | "gaps" | "prompted" | "autonomous";

const OUTCOME_ORDER: Record<TeachBackPropositionOutcome, number> = {
	inaccurate: 0,
	omitted: 1,
	prompted: 2,
	autonomous: 3,
};

const CHAIN_STATUS_ORDER: Record<TeachBackChainDiagnosis["status"], number> = {
	broken: 0,
	partial: 1,
	omitted: 2,
	held: 3,
};

function TeachBackReportView({
	teachBack,
	courseHref,
	courseId,
}: {
	teachBack: ClientTeachBack;
	courseHref?: string;
	courseId?: string;
}) {
	const router = useSafeRouter();
	const report = teachBack.report!;
	const starterRef = useRef(new SessionStarter());
	const [launchingPractice, setLaunchingPractice] = useState(false);
	const [retrying, setRetrying] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);
	const [showTranscript, setShowTranscript] = useState(false);
	const [filter, setFilter] = useState<TeachBackPropFilter>("all");

	const sortedPropositions = useMemo(
		() => [...report.propositions].sort((a, b) => OUTCOME_ORDER[a.outcome] - OUTCOME_ORDER[b.outcome]),
		[report.propositions],
	);

	const gapPropositions = useMemo(
		() => sortedPropositions.filter((p) => p.outcome === "inaccurate" || p.outcome === "omitted"),
		[sortedPropositions],
	);

	const promptedPropositions = useMemo(
		() => sortedPropositions.filter((p) => p.outcome === "prompted"),
		[sortedPropositions],
	);

	const autonomousPropositions = useMemo(
		() => sortedPropositions.filter((p) => p.outcome === "autonomous"),
		[sortedPropositions],
	);

	const visiblePropositions = useMemo(() => {
		if (filter === "gaps") return gapPropositions;
		if (filter === "prompted") return promptedPropositions;
		if (filter === "autonomous") return autonomousPropositions;
		return sortedPropositions;
	}, [autonomousPropositions, filter, gapPropositions, promptedPropositions, sortedPropositions]);

	const [expandedPropIds, setExpandedPropIds] = useState<Set<string>>(() => {
		const first = sortedPropositions[0];
		return first ? new Set([first.nodeId]) : new Set();
	});

	const sortedChains = useMemo(
		() => [...report.chains].sort((a, b) => CHAIN_STATUS_ORDER[a.status] - CHAIN_STATUS_ORDER[b.status]),
		[report.chains],
	);

	const [expandedChainIds, setExpandedChainIds] = useState<Set<string>>(() => {
		const initial = new Set<string>();
		for (const c of sortedChains) {
			if (c.status !== "held") initial.add(c.chainId);
		}
		return initial;
	});

	const toggleProp = (id: string) => {
		setExpandedPropIds((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	};

	const toggleChain = (id: string) => {
		setExpandedChainIds((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	};

	const allVisiblePropsExpanded =
		visiblePropositions.length > 0 && visiblePropositions.every((p) => expandedPropIds.has(p.nodeId));

	const toggleAllVisibleProps = () => {
		setExpandedPropIds((prev) => {
			const next = new Set(prev);
			if (allVisiblePropsExpanded) {
				for (const p of visiblePropositions) next.delete(p.nodeId);
			} else {
				for (const p of visiblePropositions) next.add(p.nodeId);
			}
			return next;
		});
	};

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
					folderId: courseId ?? teachBack.scope.courseId,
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
			const data = (await res.json().catch(() => ({}))) as { teachBack?: { id: string }; error?: string };
			if (!res.ok || !data.teachBack?.id) {
				throw new Error(data.error || "Could not restart closed-book teach-back.");
			}
			const lessonId = teachBack.scope.kind === "lesson" ? teachBack.scope.chatId : undefined;
			router.push(courseHref && lessonId ? `${courseHref}?lesson=${encodeURIComponent(lessonId)}&recall=${encodeURIComponent(data.teachBack.id)}` : `/teach-back/${encodeURIComponent(data.teachBack.id)}`);
		} catch (err) {
			setActionError(err instanceof Error ? err.message : "Could not restart closed-book teach-back.");
			setRetrying(false);
		}
	};

	const calibrationLine = useMemo(() => {
		if (
			typeof report.selfConfidencePct !== "number" ||
			typeof report.calibrationGapPct !== "number" ||
			typeof report.scorePct !== "number"
		) {
			return "No self-rating recorded";
		}
		if (Math.abs(report.calibrationGapPct) <= 10) {
			return `Well calibrated (${report.selfConfidencePct}% self-rated vs ${report.scorePct}% actual)`;
		}
		return report.calibrationGapPct > 0
			? `Overconfident by ${Math.round(report.calibrationGapPct)} pts (${report.selfConfidencePct}% vs ${report.scorePct}%)`
			: `Underconfident by ${Math.round(Math.abs(report.calibrationGapPct))} pts (${report.selfConfidencePct}% vs ${report.scorePct}%)`;
	}, [report.selfConfidencePct, report.calibrationGapPct, report.scorePct]);

	const filterTabs: { id: TeachBackPropFilter; label: string; count: number }[] = [
		{ id: "all", label: "All", count: sortedPropositions.length },
		{ id: "gaps", label: "Gaps", count: gapPropositions.length },
		{ id: "prompted", label: "Prompted", count: promptedPropositions.length },
		{ id: "autonomous", label: "Autonomous", count: autonomousPropositions.length },
	];

	return (
		<div
			data-testid="teach-back-report"
			className="flex h-dvh min-h-0 flex-1 flex-col overflow-hidden bg-background"
		>
			<main className="min-h-0 flex-1 overflow-y-auto px-6 py-6 lg:px-12 lg:py-8">
				<div className="mx-auto max-w-[720px] pb-16">
					{/* Quiet top bar — matches Cold Assessment Debrief */}
					<div className="flex flex-wrap items-center justify-between gap-4">
						<button
							type="button"
							onClick={() => router.push(courseHref ?? (teachBack.scope.chatId ? `/chat/${teachBack.scope.chatId}` : "/"))}
							className="flex cursor-pointer items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
						>
							<ArrowLeftIcon className="size-4" aria-hidden="true" />
							<span>{courseHref ? "Back to course" : teachBack.scope.chatId ? "Back to lesson" : "Home"}</span>
						</button>

						<div className="flex flex-wrap items-center gap-5">
							<button
								type="button"
								data-testid="retry-teach-back-btn"
								disabled={retrying}
								onClick={() => void retryClosedBook()}
								className="cursor-pointer text-sm text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
							>
								{retrying ? "Starting…" : "Retry closed-book"}
							</button>
							{gapTargets.length > 0 && (
								<button
									type="button"
									data-testid="practice-gaps-btn"
									disabled={launchingPractice}
									onClick={() => void launchPracticeOnGaps()}
									className="flex cursor-pointer items-center gap-1.5 text-sm font-medium text-foreground transition-colors hover:text-foreground/80 disabled:pointer-events-none disabled:opacity-40"
								>
									<span>
										{launchingPractice
											? "Starting practice…"
											: `Practice gaps now (${gapTargets.length})`}
									</span>
									<ArrowRightIcon className="size-3.5" aria-hidden="true" />
								</button>
							)}
						</div>
					</div>

					{actionError && (
						<p role="alert" className="mt-4 border-l-2 border-destructive pl-4 text-xs text-destructive">
							{actionError}
						</p>
					)}

					{/* Notion-style document header + minimal 2-row property strip */}
					<header className="mt-6 space-y-5">
						<div className="flex flex-wrap items-baseline gap-3">
							<span className="font-mono text-3xl font-medium tabular-nums text-foreground">
								{report.scorePct}%
							</span>
							<h1 className="font-title text-2xl font-normal text-foreground">
								{teachBack.scope.label}
							</h1>
						</div>

						<p className="text-sm leading-relaxed text-muted-foreground">
							{report.summary}
						</p>

						<dl className="grid grid-cols-[100px_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
							<dt className="text-muted-foreground">Calibration</dt>
							<dd className="flex items-center gap-2 font-mono tabular-nums text-foreground/85">
								{report.isOverconfidentBlindSpot && (
									<span
										aria-hidden="true"
										className="size-1.5 shrink-0 rounded-full"
										style={{ backgroundColor: "var(--lh-warning)" }}
									/>
								)}
								<span>{calibrationLine}</span>
							</dd>

							<dt className="text-muted-foreground">Time</dt>
							<dd className="font-mono tabular-nums text-foreground/85">
								{formatElapsed(teachBack.elapsedSeconds)}
							</dd>
						</dl>
					</header>

					{/* Filter bar + Expand/Collapse toggle */}
					<div className="mt-9 flex flex-wrap items-center justify-between gap-4 pb-3">
						<div role="group" aria-label="Filter propositions" className="flex flex-wrap items-center gap-4 text-xs">
							{filterTabs.map((tab) => {
								const active = filter === tab.id;
								return (
									<button
										key={tab.id}
										type="button"
										aria-pressed={active}
										onClick={() => setFilter(tab.id)}
										className={cn(
											"cursor-pointer transition-colors",
											active
												? "font-medium text-foreground"
												: "text-muted-foreground hover:text-foreground",
										)}
									>
										{tab.label} <span className="font-mono tabular-nums text-muted-foreground">({tab.count})</span>
									</button>
								);
							})}
						</div>

						{visiblePropositions.length > 0 && (
							<button
								type="button"
								onClick={toggleAllVisibleProps}
								className="cursor-pointer text-xs text-muted-foreground transition-colors hover:text-foreground"
							>
								{allVisiblePropsExpanded ? "Collapse all" : "Expand all"}
							</button>
						)}
					</div>

					{/* Notion-style hairline toggle list for propositions (gap-first) */}
					<section aria-label="Propositions">
						{visiblePropositions.length === 0 ? (
							<p className="border-y border-border/70 py-8 text-center text-xs text-muted-foreground">
								No propositions in this filter.
							</p>
						) : (
							<div className="divide-y divide-border/70 border-y border-border/70">
								{visiblePropositions.map((prop: TeachBackPropositionDiagnosis) => {
									const meta = outcomeMeta(prop.outcome);
									const expanded = expandedPropIds.has(prop.nodeId);
									return (
										<article
											key={prop.nodeId}
											data-testid={`teach-back-prop-${prop.outcome}`}
										>
											<button
												type="button"
												aria-expanded={expanded}
												onClick={() => toggleProp(prop.nodeId)}
												className="flex w-full cursor-pointer items-center gap-2.5 py-3.5 text-left transition-colors hover:text-foreground"
											>
												{expanded ? (
													<ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
												) : (
													<ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
												)}
												<span
													aria-hidden="true"
													className="size-1.5 shrink-0 rounded-full"
													style={{ backgroundColor: meta.color }}
												/>
												<span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
													{prop.name}
												</span>
												<span className="shrink-0 text-xs text-muted-foreground">
													{meta.label}
												</span>
											</button>

											{expanded && (
												<div className="space-y-3 pb-5 pl-7 pt-1">
													{prop.outcome === "inaccurate" ? (
														<div className="grid gap-5 sm:grid-cols-2">
															<div className="border-l-2 pl-3.5" style={{ borderColor: "var(--lh-error)" }}>
																<p className="text-xs font-medium text-muted-foreground">What you said</p>
																<p className="mt-1.5 text-sm leading-relaxed text-foreground">
																	{prop.learnerSaid || "Unclear or inverted causal claim."}
																</p>
															</div>
															<div className="border-l-2 pl-3.5" style={{ borderColor: "var(--lh-success)" }}>
																<p className="text-xs font-medium text-muted-foreground">What actually holds</p>
																<p className="mt-1.5 text-sm leading-relaxed text-foreground">
																	{prop.whatActuallyHolds || prop.statement}
																</p>
															</div>
														</div>
													) : (
														<>
															<p className="text-sm leading-relaxed text-foreground/90">
																{prop.evidence || prop.statement}
															</p>
															{prop.evidence && prop.statement && prop.evidence !== prop.statement && (
																<p className="text-xs leading-relaxed text-muted-foreground">
																	{prop.statement}
																</p>
															)}
														</>
													)}
												</div>
											)}
										</article>
									);
								})}
							</div>
						)}
					</section>

					{/* Causal chains — quiet secondary section */}
					{sortedChains.length > 0 && (
						<section className="mt-10">
							<h2 className="pb-3 text-xs font-medium text-muted-foreground">
								Reasoning chains <span className="font-mono tabular-nums">({sortedChains.length})</span>
							</h2>
							<div className="divide-y divide-border/70 border-y border-border/70">
								{sortedChains.map((chain) => {
									const meta = chainStatusMeta(chain.status);
									const expanded = expandedChainIds.has(chain.chainId);
									return (
										<article
											key={chain.chainId}
											data-testid={`teach-back-chain-${chain.status}`}
										>
											<button
												type="button"
												aria-expanded={expanded}
												onClick={() => toggleChain(chain.chainId)}
												className="flex w-full cursor-pointer items-center gap-2.5 py-3.5 text-left transition-colors hover:text-foreground"
											>
												{expanded ? (
													<ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
												) : (
													<ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
												)}
												<span
													aria-hidden="true"
													className="size-1.5 shrink-0 rounded-full"
													style={{ backgroundColor: meta.color }}
												/>
												<span className="min-w-0 flex-1 truncate text-sm text-foreground">
													{chain.premiseNames.join(" + ")}
													<span className="mx-1.5 text-muted-foreground" aria-hidden="true">→</span>
													{chain.conclusionName}
												</span>
												<span className="shrink-0 text-xs text-muted-foreground">
													{meta.label}
												</span>
											</button>

											{expanded && (
												<div className="space-y-1.5 pb-4 pl-7 pt-0.5 text-xs">
													{chain.breakPoint && (
														<p className="leading-relaxed text-foreground">
															<span className="font-medium text-muted-foreground">Break point: </span>
															{chain.breakPoint}
														</p>
													)}
													{chain.note && (
														<p className="leading-relaxed text-muted-foreground">{chain.note}</p>
													)}
												</div>
											)}
										</article>
									);
								})}
							</div>
						</section>
					)}

					{/* Closed-book transcript — quiet Notion toggle at bottom */}
					<section className="mt-8">
						<button
							type="button"
							aria-expanded={showTranscript}
							onClick={() => setShowTranscript((v) => !v)}
							className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
						>
							{showTranscript ? (
								<ChevronDownIcon className="size-3.5" aria-hidden="true" />
							) : (
								<ChevronRightIcon className="size-3.5" aria-hidden="true" />
							)}
							<span>Your closed-book transcript</span>
						</button>

						{showTranscript && (
							<div className="mt-4 space-y-5 border-l-2 border-border/70 pl-4 text-xs leading-relaxed">
								<div>
									<p className="font-medium text-muted-foreground">Initial explanation</p>
									<p className="mt-1.5 whitespace-pre-wrap text-foreground/90">{teachBack.monologue}</p>
								</div>
								{teachBack.probingTurns.length > 0 && (
									<div className="space-y-3 border-t border-border/60 pt-4">
										<p className="font-medium text-muted-foreground">Skeptical peer probing</p>
										{teachBack.probingTurns.map((turn) => (
											<div key={turn.id} className="space-y-0.5">
												<p className="text-[11px] font-medium text-muted-foreground">
													{turn.role === "student" ? "Skeptical peer" : "You"}
												</p>
												<p className="whitespace-pre-wrap text-foreground/90">{turn.text}</p>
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

export function TeachBackView({
	initialTeachBack,
	courseHref,
	courseId,
}: {
	initialTeachBack: ClientTeachBack;
	courseHref?: string;
	courseId?: string;
}) {
	const router = useSafeRouter();
	const [teachBack, setTeachBack] = useState<ClientTeachBack>(initialTeachBack);
	const [monologue, setMonologue] = useState<string>(initialTeachBack.monologue);
	const [replyText, setReplyText] = useState<string>("");
	const [elapsedSeconds, setElapsedSeconds] = useState<number>(initialTeachBack.elapsedSeconds);
	const [selfConfidence, setSelfConfidence] = useState<number | null>(initialTeachBack.selfConfidence);
	const [busy, setBusy] = useState<boolean>(false);
	const [staleEvaluating, setStaleEvaluating] = useState<boolean>(initialTeachBack.status === "evaluating");
	const [error, setError] = useState<string | null>(null);
	const [exitConfirmOpen, setExitConfirmOpen] = useState<boolean>(false);
	const [structureGuideOpen, setStructureGuideOpen] = useState<boolean>(false);
	const [draftSaved, setDraftSaved] = useState<boolean>(false);

	const isClosedBook = teachBack.status !== "evaluated";
	const busyRef = useRef(false);
	const elapsedRef = useRef(elapsedSeconds);
	elapsedRef.current = elapsedSeconds;
	const monologueRef = useRef(monologue);
	monologueRef.current = monologue;
	const dialogueRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const dialogue = dialogueRef.current;
		if (dialogue) dialogue.scrollTop = dialogue.scrollHeight;
	}, [teachBack.probingTurns, busy]);

	useEffect(() => {
		if (!isClosedBook || teachBack.status === "evaluating") return;
		const timer = setInterval(() => {
			if (document.visibilityState === "visible") {
				setElapsedSeconds((prev) => prev + 1);
			}
		}, 1000);
		return () => clearInterval(timer);
	}, [isClosedBook, teachBack.status]);

	useEffect(() => {
		if (teachBack.status !== "evaluating" || busyRef.current) return;
		let cancelled = false;
		const poll = async () => {
			try {
				const res = await fetch(`/api/teach-back/${encodeURIComponent(teachBack.id)}`, { cache: "no-store" });
				if (!res.ok) return;
				const data = (await res.json()) as { teachBack?: ClientTeachBack };
				if (cancelled || !data.teachBack) return;
				if (data.teachBack.status !== "evaluating") {
					setTeachBack(data.teachBack);
					setStaleEvaluating(false);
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
	}, [teachBack.id, teachBack.status]);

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

	const flushDraft = useCallback(async (keepalive = false) => {
		if (teachBack.status !== "free_recall") return;
		try {
			const res = await fetch(`/api/teach-back/${teachBack.id}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				keepalive,
				body: JSON.stringify({
					monologue: monologueRef.current,
					elapsedSeconds: elapsedRef.current,
				}),
			});
			if (res.ok && monologueRef.current.trim().length > 0) {
				setDraftSaved(true);
			}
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

	useEffect(() => {
		if (teachBack.status !== "free_recall") return;
		const onLeave = () => {
			if (monologueRef.current.trim().length > 0) {
				void flushDraft(true);
			}
		};
		const onVisibilityChange = () => {
			if (document.visibilityState === "hidden") onLeave();
		};
		window.addEventListener("pagehide", onLeave);
		document.addEventListener("visibilitychange", onVisibilityChange);
		return () => {
			window.removeEventListener("pagehide", onLeave);
			document.removeEventListener("visibilitychange", onVisibilityChange);
		};
	}, [teachBack.status, flushDraft]);

	const handleSubmitMonologue = async () => {
		if (busyRef.current) return;
		busyRef.current = true;
		setBusy(true);
		setError(null);
		try {
			await dictation.finish();
			const text = monologueRef.current.trim();
			if (!text) {
				setError("Explain the topic in your own words before submitting.");
				return;
			}
			const res = await fetch(`/api/teach-back/${teachBack.id}/monologue`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					monologue: text,
					elapsedSeconds: elapsedRef.current,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { teachBack?: ClientTeachBack; error?: string };
			if (!res.ok || !data.teachBack) {
				throw new Error(data.error || "Could not submit explanation.");
			}
			setTeachBack(data.teachBack);
			setMonologue(data.teachBack.monologue);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not submit explanation.");
		} finally {
			busyRef.current = false;
			setBusy(false);
		}
	};

	const handleReplyProbe = async (dontKnow = false) => {
		if (busyRef.current) return;
		busyRef.current = true;
		setBusy(true);
		setError(null);
		try {
			await dictation.finish();
			const text = dontKnow ? "I don't know." : replyText.trim();
			if (!dontKnow && !text) {
				setError("Write or dictate a reply, or choose “I don't know”.");
				return;
			}
			const res = await fetch(`/api/teach-back/${teachBack.id}/probe`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					text,
					dontKnow,
					elapsedSeconds: elapsedRef.current,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { teachBack?: ClientTeachBack; error?: string };
			if (!res.ok || !data.teachBack) {
				throw new Error(data.error || "Could not send reply.");
			}
			setTeachBack(data.teachBack);
			setReplyText("");
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not send reply.");
		} finally {
			busyRef.current = false;
			setBusy(false);
		}
	};

	const handleEditProbeTurn = async (turnId: string, nextText: string): Promise<string | null> => {
		if (busyRef.current) return "Please wait for the current reply to finish.";
		busyRef.current = true;
		setBusy(true);
		setError(null);
		try {
			await dictation.finish();
			const text = nextText.trim();
			if (!text) return "Reply cannot be empty.";
			const res = await fetch(`/api/teach-back/${teachBack.id}/probe`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					turnId,
					text,
					elapsedSeconds: elapsedRef.current,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { teachBack?: ClientTeachBack; error?: string };
			if (!res.ok || !data.teachBack) {
				return data.error || "Could not update reply.";
			}
			setTeachBack(data.teachBack);
			return null;
		} catch (err) {
			return err instanceof Error ? err.message : "Could not update reply.";
		} finally {
			busyRef.current = false;
			setBusy(false);
		}
	};

	const handleDeleteProbeTurn = async (turnId: string): Promise<string | null> => {
		if (busyRef.current) return "Please wait for the current reply to finish.";
		busyRef.current = true;
		setBusy(true);
		setError(null);
		try {
			await dictation.finish();
			const res = await fetch(`/api/teach-back/${teachBack.id}/probe`, {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					turnId,
					elapsedSeconds: elapsedRef.current,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { teachBack?: ClientTeachBack; error?: string };
			if (!res.ok || !data.teachBack) {
				const msg = data.error || "Could not delete reply.";
				setError(msg);
				return msg;
			}
			setTeachBack(data.teachBack);
			return null;
		} catch (err) {
			const msg = err instanceof Error ? err.message : "Could not delete reply.";
			setError(msg);
			return msg;
		} finally {
			busyRef.current = false;
			setBusy(false);
		}
	};

	const handleFinishProbing = async () => {
		if (busyRef.current) return;
		busyRef.current = true;
		setBusy(true);
		setError(null);
		try {
			await dictation.finish();
			const res = await fetch(`/api/teach-back/${teachBack.id}/finish`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					monologue: teachBack.status === "free_recall" ? monologueRef.current : undefined,
					elapsedSeconds: elapsedRef.current,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { teachBack?: ClientTeachBack; error?: string };
			if (!res.ok || !data.teachBack) {
				throw new Error(data.error || "Could not move to evaluation.");
			}
			setTeachBack(data.teachBack);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not move to evaluation.");
		} finally {
			busyRef.current = false;
			setBusy(false);
		}
	};

	const handleEvaluate = async (confidenceOverride?: number | null) => {
		if (busyRef.current) return;
		busyRef.current = true;
		setBusy(true);
		setStaleEvaluating(false);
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
			const data = (await res.json().catch(() => ({}))) as { teachBack?: ClientTeachBack; error?: string };
			if (!res.ok || !data.teachBack) {
				throw new Error(data.error || "Could not evaluate teach-back.");
			}
			setTeachBack(data.teachBack);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not evaluate teach-back.");
			setTeachBack((prev) => ({ ...prev, status: "ready_to_evaluate" }));
		} finally {
			busyRef.current = false;
			setBusy(false);
		}
	};

	if (teachBack.status === "evaluated" && teachBack.report) {
		return <TeachBackReportView teachBack={teachBack} courseHref={courseHref} courseId={courseId} />;
	}

	const wordTotal = monologue.trim() ? monologue.trim().split(/\s+/).length : 0;
	const isProbing = teachBack.status === "probing";
	const modeLabel = isProbing
		? `Skeptical peer (${teachBack.probingTurnCount}/${teachBack.maxProbingTurns})`
		: "Closed book";

	return (
		<div
			data-testid="teach-back-closed-book"
			className="fixed inset-0 z-40 flex flex-col overflow-hidden bg-background"
		>
			<header
				className={cn(
					"flex h-14 shrink-0 items-center justify-between gap-4 px-6 lg:px-10",
					isProbing && "border-b border-border/60",
				)}
			>
				<div className="flex min-w-0 items-center gap-2.5">
					<span className="shrink-0 text-xs text-muted-foreground">{modeLabel}</span>
					{teachBack.status !== "free_recall" && (
						<>
							<span className="text-border" aria-hidden="true">·</span>
							<span className="truncate text-sm font-medium text-foreground">
								{teachBack.scope.label}
							</span>
						</>
					)}
				</div>

				<div className="flex items-center gap-4">
					<span className="flex items-center gap-1.5 font-mono text-xs tabular-nums text-muted-foreground">
						<ClockIcon className="size-3.5" aria-hidden="true" />
						{formatElapsed(elapsedSeconds)}
					</span>
					{isProbing && (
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
					)}
					<button
						type="button"
						data-testid="exit-teach-back-btn"
						disabled={busy}
						onClick={() => setExitConfirmOpen(true)}
						className="cursor-pointer text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
					>
						Exit
					</button>
				</div>
			</header>

			<main className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
				{/* ── TEMPO 1: FREE RECALL (Notion-style open writing sheet) ── */}
				{teachBack.status === "free_recall" && (
					<section data-testid="teach-back-tempo-1" className="min-h-0 flex-1 overflow-y-auto px-6 pb-16 pt-6 lg:pt-12">
						<div className="mx-auto flex max-w-[680px] flex-col">
							{(error || dictation.error) && (
								<div role="alert" className="mb-6 border-l-2 border-destructive pl-4 text-xs text-destructive">
									{error || dictation.error}
								</div>
							)}

							<header>
								<h1 className="font-title text-2xl font-normal text-foreground">
									{teachBack.scope.label}
								</h1>
								<p className="mt-2 text-sm leading-relaxed text-muted-foreground">
									{teachBack.prompt}
								</p>

								<div className="mt-4">
									<button
										type="button"
										aria-expanded={structureGuideOpen}
										data-testid="teach-back-structure-toggle"
										onClick={() => setStructureGuideOpen((open) => !open)}
										className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
									>
										{structureGuideOpen ? (
											<ChevronDownIcon className="size-3.5" aria-hidden="true" />
										) : (
											<ChevronRightIcon className="size-3.5" aria-hidden="true" />
										)}
										<span>Structure guide</span>
									</button>

									{structureGuideOpen && (
										<ol className="mt-3 space-y-1.5 border-l-2 border-border/70 pl-4 text-xs leading-relaxed text-muted-foreground">
											<li>1. Core idea in one sentence</li>
											<li>2. How it works step by step</li>
											<li>3. A concrete example or why it matters</li>
										</ol>
									)}
								</div>
							</header>

							<div className="mt-6 border-t border-border/60 pt-6">
								<textarea
									id="teach-back-explanation"
									data-testid="teach-back-monologue-input"
									aria-label="Your explanation"
									autoFocus
									value={monologue}
									onChange={(event) => {
										setMonologue(event.target.value);
										if (draftSaved) setDraftSaved(false);
									}}
									onKeyDown={(event) => {
										if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !busy && monologue.trim().length > 0) {
											event.preventDefault();
											void handleSubmitMonologue();
										}
									}}
									disabled={busy}
									rows={8}
									placeholder="Write or dictate your explanation from memory…"
									className="field-sizing-content min-h-[260px] w-full resize-none bg-transparent text-base leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/55"
								/>
							</div>

							<div className="mt-6 flex min-h-10 flex-wrap items-center justify-between gap-4 border-t border-border/60 pt-4">
								<span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
									{wordTotal} {wordTotal === 1 ? "word" : "words"}
									{draftSaved ? " · Saved" : ""}
								</span>

								{dictation.active && <TeachBackDictationMeter dictation={dictation} />}

								<div className="flex shrink-0 items-center gap-4">
									<button
										type="button"
										onClick={dictation.toggle}
										disabled={busy || dictation.phase === "stopping"}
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

									<button
										type="button"
										data-testid="submit-monologue-btn"
										disabled={busy || monologue.trim().length === 0}
										onClick={() => void handleSubmitMonologue()}
										className="flex cursor-pointer items-center gap-1.5 text-sm font-medium text-foreground transition-colors hover:text-foreground/80 disabled:cursor-default disabled:text-muted-foreground/40"
									>
										<span>{busy ? "Submitting…" : "Submit explanation"}</span>
										<ArrowRightIcon className="size-3.5" aria-hidden="true" />
									</button>
								</div>
							</div>
						</div>
					</section>
				)}

				{/* ── TEMPO 2: SKEPTICAL PEER (Claude / ChatGPT clean dialogue) ── */}
				{teachBack.status === "probing" && (
					<section
						data-testid="teach-back-tempo-2"
						className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[22rem_minmax(0,1fr)]"
					>
						{/* Left calm reference sheet — pure text, zero inner cards */}
						<article className="lh-surface-subtle min-h-0 overflow-y-auto border-b border-border/60 px-7 py-7 lg:border-r lg:border-b-0">
							<div className="flex items-center justify-between gap-2">
								<h2 className="text-xs font-medium text-muted-foreground">
									Your initial explanation
								</h2>
								<span className="font-mono text-xs tabular-nums text-muted-foreground">
									{wordTotal} words
								</span>
							</div>
							<p className="mt-4 whitespace-pre-wrap text-sm leading-relaxed text-foreground/85">
								{teachBack.monologue}
							</p>
						</article>

						{/* Right live dialogue — Shell Desk full-screen chat style (topic-split-chat) */}
						<div className="topic-split-chat flex min-h-0 flex-col bg-background">
							<div ref={dialogueRef} className="min-h-0 flex-1 overflow-y-auto px-6 py-8 lg:px-10">
								<div className="mx-auto flex w-full max-w-[calc(46rem-32px)] flex-col gap-5">

									{teachBack.probingTurns.map((turn, idx) => {
										const isPeer = turn.role === "student";
										if (isPeer) {
											return <TeachBackPeerTurn key={turn.id} text={turn.text} />;
										}

										return (
											<TeachBackLearnerTurn
												key={turn.id}
												text={turn.text}
												locked={busy}
												hasFollowing={idx < teachBack.probingTurns.length - 1}
												onEdit={(nextText) => handleEditProbeTurn(turn.id, nextText)}
												onDelete={() => handleDeleteProbeTurn(turn.id)}
											/>
										);
									})}
									{busy && (
										<div data-testid="teach-back-peer-loading" className="flex items-center gap-2 text-xs text-muted-foreground">
											<Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
											<span>Skeptical peer is thinking…</span>
										</div>
									)}
								</div>
							</div>

							{/* Shell Desk borderless bottom composer */}
							<form
								className="copilot-composer mt-auto"
								onSubmit={(e) => {
									e.preventDefault();
									if (!busy && replyText.trim().length > 0) {
										void handleReplyProbe(false);
									}
								}}
							>
								{(error || dictation.error) && <p role="alert" className="px-4 text-xs text-destructive">{error || dictation.error}</p>}
								<div className="copilot-composer-surface">
									{dictation.active ? (
										<TeachBackDictationMeter dictation={dictation} />
									) : (
										<textarea
											rows={1}
											data-testid="teach-back-probe-input"
											aria-label="Reply to skeptical peer"
											value={replyText}
											onChange={(e) => setReplyText(e.target.value)}
											disabled={busy}
											placeholder="Reply to the skeptical peer…"
											onKeyDown={(e) => {
												if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
												e.preventDefault();
												if (!busy && replyText.trim().length > 0) {
													void handleReplyProbe(false);
												}
											}}
											className="copilot-composer-input font-sans lh-no-drag"
										/>
									)}
									<div className="copilot-composer-actions">
										<button
											type="button"
											onClick={dictation.toggle}
											disabled={busy || dictation.phase === "stopping"}
											aria-label={dictation.active ? "Stop dictation" : "Dictate"}
											aria-pressed={dictation.active}
											data-testid="dictation-toggle"
											className={cn(
												"copilot-btn-pill-mic lh-no-drag",
												dictation.active && "is-recording",
											)}
										>
											{dictation.active ? (
												<SquareIcon aria-hidden="true" className="size-3.5" fill="currentColor" />
											) : (
												<MicIcon aria-hidden="true" className="size-[18px]" />
											)}
										</button>
										<button
											type="submit"
											data-testid="send-probe-reply-btn"
											aria-label={busy ? "Sending reply" : "Send reply"}
											title={busy ? "Sending reply" : "Send reply"}
											disabled={busy || replyText.trim().length === 0}
											aria-disabled={busy || replyText.trim().length === 0}
											className="slp-assistant-send lh-no-drag"
										>
											{busy ? (
												<Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
											) : (
												<ArrowUpIcon aria-hidden="true" className="size-4" />
											)}
										</button>
									</div>
								</div>
								<div className="copilot-composer-footer flex min-h-7 flex-wrap items-center gap-2 lh-no-drag">
									<button
										type="button"
										data-testid="teach-back-dont-know-btn"
										disabled={busy}
										onClick={() => void handleReplyProbe(true)}
										className="cursor-pointer text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
									>
										I don&apos;t know
									</button>
								</div>
							</form>
						</div>
					</section>
				)}

				{(teachBack.status === "ready_to_evaluate" || teachBack.status === "evaluating") && (
					<section data-testid="teach-back-tempo-3a" className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-8 lg:px-12">
						<div className="mx-auto my-auto w-full max-w-2xl space-y-6">
							{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
							{teachBack.probingTurns.length > 0 && (
								<div className="border-l-2 border-border pl-4 text-sm text-foreground">
									<p className="text-xs font-medium text-muted-foreground">Skeptical peer</p>
									<p className="mt-1 whitespace-pre-wrap leading-relaxed">
										{teachBack.probingTurns[teachBack.probingTurns.length - 1]?.role === "student"
											? teachBack.probingTurns[teachBack.probingTurns.length - 1]!.text
											: "Probing complete. Ready to reopen the book and check your explanation."}
									</p>
								</div>
							)}

							<div className="space-y-5">
								<div>
									<p className="text-xs font-medium text-muted-foreground">Quick calibration check (optional)</p>
									<h2 className="mt-1 font-title text-2xl font-medium text-foreground">
										Before opening the book: how well do you feel you explained this topic?
									</h2>
								</div>

								<ConfidenceControl
									label="Self-rating"
									value={selfConfidence ?? DEFAULT_SELF_CONFIDENCE}
									disabled={busy || teachBack.status === "evaluating"}
									onChange={(val) => setSelfConfidence(val)}
								/>

								<div className="flex flex-wrap items-center justify-end gap-6 border-t border-border/60 pt-5">
									{staleEvaluating && !busy && (
										<button
											type="button"
											data-testid="retry-evaluate-teach-back-btn"
											onClick={() => void handleEvaluate(selfConfidence ?? DEFAULT_SELF_CONFIDENCE)}
											className="cursor-pointer rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
										>
											Retry evaluation
										</button>
									)}
									<button
										type="button"
										data-testid="skip-rating-evaluate-btn"
										disabled={busy || teachBack.status === "evaluating"}
										onClick={() => void handleEvaluate(null)}
										className="cursor-pointer text-sm text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
									>
										Skip rating &amp; evaluate
									</button>
									<button
										type="button"
										data-testid="evaluate-teach-back-btn"
										disabled={busy || teachBack.status === "evaluating"}
										onClick={() => void handleEvaluate(selfConfidence ?? DEFAULT_SELF_CONFIDENCE)}
										className="flex cursor-pointer items-center gap-1.5 text-sm font-medium text-foreground transition-colors hover:text-foreground/80 disabled:pointer-events-none disabled:opacity-40"
									>
										{busy || teachBack.status === "evaluating" ? (
											<>
												<Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
												<span>Evaluating explanation…</span>
											</>
										) : (
											<>
												<span>Open book &amp; evaluate</span>
												<ArrowRightIcon className="size-3.5" aria-hidden="true" />
											</>
										)}
									</button>
								</div>
							</div>
						</div>
					</section>
				)}
			</main>

			{exitConfirmOpen && (
				<ExitConfirmDialog
					onCancel={() => setExitConfirmOpen(false)}
					onConfirm={async () => {
						await flushDraft();
						setExitConfirmOpen(false);
						router.push(courseHref ?? (teachBack.scope.chatId ? `/chat/${teachBack.scope.chatId}` : "/"));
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
