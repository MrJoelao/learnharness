"use client";

/**
 * THE STUDY TIME OVERLAY: the history
 * behind the home page's "Study time" button — cards, a per-chat bar chart,
 * a time-of-day histogram and a 52-week contribution grid, all styled divs
 * on the theme tokens (no chart library). StudyTimeBody is a pure render
 * (props in, markup out) so the render suite can pin it statically;
 * StudyTimeOverlay owns the fetches. It mounts as the LAST child of its
 * root (the drag-area DOM-order law, same as ChainTableOverlay).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRightIcon, DumbbellIcon, XIcon } from "lucide-react";
import type { ReviewTarget } from "@/components/review-today";
import { TopBar } from "@/components/top-bar";
import { cn } from "@/lib/utils";
import {
	DEFAULT_REVIEW_BATCH_SIZE,
	formatStudyDuration,
	type AutonomySummary,
	type BlindSpotsSummary,
	type CalibrationSummary,
	type ChatSummary,
	type StudyMetacognitionSummary,
	type StudyRangeKey,
	type StudySummary,
} from "@/src/core";

const RANGES: { key: StudyRangeKey; label: string }[] = [
	{ key: "week", label: "This week" },
	{ key: "month", label: "This month" },
	{ key: "last7", label: "Last 7 days" },
	{ key: "last30", label: "Last 30 days" },
	{ key: "all", label: "All time" },
];

export type StudyTimeState = "loading" | "ready" | "error";

function minutesLabel(n: number): string {
	return n === 1 ? "1 minute" : `${n} minutes`;
}

function groupPerChat(
	perChat: readonly { chatId: string; ms: number }[],
	titles: ReadonlyMap<string, string>,
): { key: string; label: string; ms: number }[] {
	const rows: { key: string; label: string; ms: number }[] = [];
	let deletedMs = 0;
	let deletedCount = 0;
	for (const c of perChat) {
		const title = titles.get(c.chatId);
		if (title !== undefined) {
			rows.push({ key: `chat:${c.chatId}`, label: title, ms: c.ms });
		} else {
			deletedMs += c.ms;
			deletedCount++;
		}
	}
	if (deletedCount > 0) {
		rows.push({
			key: "deleted",
			label: deletedCount === 1 ? "deleted chat" : "deleted chats",
			ms: deletedMs,
		});
		rows.sort((a, b) => b.ms - a.ms);
	}
	return rows;
}

const dayLabel = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const monthLabel = new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" });
const weekdayLabel = new Intl.DateTimeFormat(undefined, { weekday: "short", timeZone: "UTC" });

function utcDate(date: string): Date {
	return new Date(`${date}T00:00:00Z`);
}

function ContributionGrid({ grid }: { grid: StudySummary["grid"] }) {
	const columns = Math.ceil(grid.days.length / 7);
	// One grid for labels and cells: columns share the width (cells are square,
	// so row heights follow), which keeps the grid inside its container.
	return (
		<div
			data-testid="study-grid"
			className="grid w-full gap-1"
			style={{ gridTemplateColumns: `auto repeat(${columns}, minmax(0, 1fr))` }}
		>
			{Array.from({ length: columns }, (_, c) => {
				const first = grid.days[c * 7];
				const prev = c > 0 ? grid.days[(c - 1) * 7] : undefined;
				if (!first || (prev && prev.date.slice(5, 7) === first.date.slice(5, 7))) return null;
				return (
					<span
						key={`m${c}`}
						className="whitespace-nowrap text-xs font-mono tabular-nums leading-4 text-muted-foreground"
						style={{ gridRow: 1, gridColumn: c + 2 }}
					>
						{monthLabel.format(utcDate(first.date))}
					</span>
				);
			})}
			{Array.from({ length: 7 }, (_, r) => {
				const day = grid.days[r];
				if (!day || (r !== 0 && r !== 2 && r !== 4)) return null;
				return (
					<span
						key={`w${r}`}
						className="pr-1 text-xs font-mono leading-none text-muted-foreground"
						style={{ gridRow: r + 2, gridColumn: 1, alignSelf: "center" }}
					>
						{weekdayLabel.format(utcDate(day.date))}
					</span>
				);
			})}
			{grid.days.map((d, i) => (
				<div
					key={d.date}
					data-testid="study-grid-cell"
					data-level={d.level}
					title={`${dayLabel.format(utcDate(d.date))} · ${formatStudyDuration(d.ms)}`}
					className="aspect-square min-w-0 rounded-xs"
					style={{
						gridRow: (i % 7) + 2,
						gridColumn: Math.floor(i / 7) + 2,
						...(d.level === 0
							? { background: "var(--muted)" }
							: { background: "var(--primary)", opacity: d.level * 0.25 }),
					}}
				/>
			))}
		</div>
	);
}

function calibrationVerdictMeta(verdict: CalibrationSummary["verdict"]): { label: string; color: string } {
	switch (verdict) {
		case "well_calibrated":
			return { label: "Well calibrated", color: "var(--lh-success)" };
		case "overconfident":
			return { label: "Overconfident", color: "var(--lh-error)" };
		case "underconfident":
			return { label: "Underconfident", color: "var(--lh-warning)" };
		case "insufficient_data":
			return { label: "Needs more data", color: "var(--muted-foreground)" };
	}
}

function CalibrationSection({ calibration }: { calibration: CalibrationSummary }) {
	const meta = calibrationVerdictMeta(calibration.verdict);
	return (
		<section data-testid="study-calibration" className="py-5 first:pt-0">
			<div className="flex items-baseline justify-between gap-3">
				<h3 className="text-xs font-medium text-muted-foreground/80">Calibration</h3>
				<span className="text-xs font-medium" style={{ color: meta.color }}>
					{meta.label}
				</span>
			</div>
			<p data-testid="study-calibration-summary" className="mt-1.5 max-w-[58ch] text-sm leading-relaxed text-foreground">
				{calibration.summaryText}
			</p>
			{calibration.verdict !== "insufficient_data" && (
				<div className="mt-4 flex flex-col gap-2">
					{calibration.buckets.map((bucket) => {
						const hasData = bucket.count > 0 && bucket.accuracy !== null && bucket.avgConfidence !== null;
						const accuracyPct = bucket.accuracy ?? 0;
						const idealPct = bucket.avgConfidence ?? Math.round((bucket.minConfidence + bucket.maxConfidence) / 2);
						return (
							<div key={bucket.id} data-testid={`study-cal-bucket-${bucket.id}`} className="flex items-center gap-3 text-xs">
								<span className="w-36 shrink-0 text-muted-foreground">
									{bucket.label}
									<span className="ml-1.5 font-mono tabular-nums text-[11px] opacity-70">n={bucket.count}</span>
								</span>
								<div className="relative h-3 min-w-0 flex-1 rounded-sm bg-muted">
									{hasData && (
										<>
											<div
												className="h-full rounded-sm bg-primary"
												style={{ width: `${Math.max(0, Math.min(100, accuracyPct))}%` }}
											/>
											<div
												aria-hidden="true"
												title={`Stated confidence: ${Math.round(idealPct)}%`}
												className="absolute top-0 bottom-0 w-0.5 bg-foreground/80"
												style={{ left: `${Math.max(0, Math.min(100, idealPct))}%` }}
											/>
										</>
									)}
								</div>
								<span className="w-28 shrink-0 text-right font-mono tabular-nums text-muted-foreground">
									{hasData ? `${Math.round(accuracyPct)}% vs ${Math.round(idealPct)}%` : "—"}
								</span>
							</div>
						);
					})}
					<p className="mt-1 text-[11px] text-muted-foreground">
						Bar = actual accuracy; vertical tick = stated confidence (ideal diagonal).
					</p>
				</div>
			)}
			{calibration.dontKnowExcludedCount > 0 && (
				<p data-testid="study-calibration-dontknow-note" className="mt-2 text-[11px] text-muted-foreground">
					Excludes {calibration.dontKnowExcludedCount}{" "}
					{calibration.dontKnowExcludedCount === 1 ? '"I don\'t know" response' : '"I don\'t know" responses'} (counted as honest gaps, not overconfidence).
				</p>
			)}
		</section>
	);
}

function AutonomySection({ autonomy }: { autonomy: AutonomySummary }) {
	const hasChecks = autonomy.totalChecks > 0;
	const rows = [
		{
			key: "autonomous",
			label: "Autonomous",
			detail: "No hints or R0–R1",
			count: autonomy.autonomousCount,
			rate: autonomy.autonomousRate ?? 0,
			color: "var(--lh-success)",
		},
		{
			key: "guided",
			label: "Guided",
			detail: "Light hints (R2)",
			count: autonomy.guidedCount,
			rate: autonomy.guidedRate ?? 0,
			color: "var(--lh-warning)",
		},
		{
			key: "dependent",
			label: "Hint-dependent",
			detail: "R3–R5 or missed",
			count: autonomy.hintDependentCount,
			rate: autonomy.hintDependentRate ?? 0,
			color: "var(--lh-error)",
		},
	];

	return (
		<section data-testid="study-autonomy" className="py-5">
			<div className="flex items-baseline justify-between gap-3">
				<h3 className="text-xs font-medium text-muted-foreground/80">Autonomy</h3>
				{hasChecks && (
					<span data-testid="study-autonomy-rate" className="font-mono text-xs tabular-nums text-foreground">
						{autonomy.autonomousRate}% autonomous · {autonomy.totalChecks}{" "}
						{autonomy.totalChecks === 1 ? "check" : "checks"}
					</span>
				)}
			</div>
			{!hasChecks ? (
				<p data-testid="study-autonomy-empty" className="mt-1.5 text-sm text-muted-foreground">
					No graded checks or practice outcomes in this period yet.
				</p>
			) : (
				<div className="mt-3 flex flex-col gap-3">
					<div className="flex h-2.5 w-full overflow-hidden rounded-sm bg-muted">
						{rows.map((row) =>
							row.count > 0 ? (
								<div
									key={row.key}
									title={`${row.label}: ${row.count} (${row.rate}%)`}
									style={{
										width: `${(row.count / autonomy.totalChecks) * 100}%`,
										backgroundColor: row.color,
									}}
								/>
							) : null,
						)}
					</div>
					<div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-3">
						{rows.map((row) => (
							<div key={row.key} data-testid={`study-autonomy-${row.key}`} className="flex flex-col gap-0.5">
								<div className="flex items-center justify-between gap-2 text-xs">
									<span className="flex items-center gap-1.5 font-medium text-foreground">
										<span
											aria-hidden="true"
											className="inline-block size-2 shrink-0 rounded-full"
											style={{ backgroundColor: row.color }}
										/>
										{row.label}
									</span>
									<span className="font-mono tabular-nums text-foreground">{row.rate}%</span>
								</div>
								<div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
									<span>{row.detail}</span>
									<span className="font-mono tabular-nums">{row.count}</span>
								</div>
							</div>
						))}
					</div>
				</div>
			)}
		</section>
	);
}

function BlindSpotsSection({
	blindSpots,
	onStartReview,
}: {
	blindSpots: BlindSpotsSummary;
	onStartReview?: (targets: ReviewTarget[], title: string) => void;
}) {
	const openItems = blindSpots.items.filter((item) => item.status === "open");
	const visibleItems = blindSpots.items.slice(0, 6);

	return (
		<section data-testid="study-blind-spots" className="py-5 last:pb-0">
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<h3 className="text-xs font-medium text-muted-foreground/80">High-confidence misses</h3>
				{blindSpots.totalCount > 0 && (
					<span data-testid="study-blind-spots-counts" className="font-mono text-xs tabular-nums text-muted-foreground">
						{blindSpots.totalCount} total · {blindSpots.repairedCount} repaired · {blindSpots.openCount} open
					</span>
				)}
			</div>
			{blindSpots.totalCount === 0 ? (
				<p data-testid="study-blind-spots-empty" className="mt-1.5 text-sm text-muted-foreground">
					No high-confidence misses recorded in this period.
				</p>
			) : (
				<div className="mt-3 flex flex-col gap-3">
					{visibleItems.length > 0 && (
						<div className="divide-y divide-border/60">
							{visibleItems.map((item) => (
								<div
									key={item.nodeId}
									data-testid={`study-blind-spot-${item.nodeId}`}
									className="flex items-center justify-between gap-3 py-2 text-xs first:pt-0 last:pb-0"
								>
									<span className="min-w-0 flex-1 truncate font-medium text-foreground" title={item.statement}>
										{item.name}
									</span>
									<div className="flex shrink-0 items-center gap-3 font-mono tabular-nums">
										{item.confidence !== null && (
											<span className="text-[11px] text-muted-foreground">{item.confidence}% sure</span>
										)}
										<span
											className="text-[11px] font-medium"
											style={{
												color: item.status === "repaired" ? "var(--lh-success)" : "var(--lh-error)",
											}}
										>
											{item.status === "repaired" ? "Repaired" : "Open"}
										</span>
									</div>
								</div>
							))}
						</div>
					)}
					{openItems.length > 0 && onStartReview && (
						<div className="mt-1 flex justify-end">
							<button
								type="button"
								data-testid="study-blind-spots-practice"
								onClick={() => {
									const targets: ReviewTarget[] = openItems.slice(0, DEFAULT_REVIEW_BATCH_SIZE).map((item) => ({
										id: item.nodeId,
										name: item.name,
										statement: item.statement,
										retestKind: "hypercorrection",
									}));
									onStartReview(targets, "Hypercorrection retest: open high-confidence misses");
								}}
								className="flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent cursor-pointer"
							>
								<DumbbellIcon className="size-3.5" aria-hidden="true" />
								<span>Practice open blind spots</span>
								<ArrowRightIcon className="size-3" aria-hidden="true" />
							</button>
						</div>
					)}
				</div>
			)}
		</section>
	);
}

function MetacognitionPanels({
	metacognition,
	onStartReview,
}: {
	metacognition: StudyMetacognitionSummary;
	onStartReview?: (targets: ReviewTarget[], title: string) => void;
}) {
	return (
		<div data-testid="study-metacognition" className="flex flex-col divide-y divide-border/70">
			<CalibrationSection calibration={metacognition.calibration} />
			<AutonomySection autonomy={metacognition.autonomy} />
			<BlindSpotsSection blindSpots={metacognition.blindSpots} onStartReview={onStartReview} />
		</div>
	);
}

export function StudyTimeBody({
	summary,
	titles,
	range,
	onRange,
	state,
	onStartReview,
	activeTab = "all",
	onTabChange,
	embeddedHeader = false,
}: {
	summary: StudySummary | null;
	titles: ReadonlyMap<string, string>;
	range: StudyRangeKey;
	onRange: (key: StudyRangeKey) => void;
	state: StudyTimeState;
	onStartReview?: (targets: ReviewTarget[], title: string) => void;
	activeTab?: "all" | "time" | "mastery";
	onTabChange?: (tab: "time" | "mastery") => void;
	embeddedHeader?: boolean;
}) {
	const idle = summary ? minutesLabel(summary.idleMinutes) : "N minutes";
	const explanation = `Counts time in a chat while its window is focused and you are typing, clicking, scrolling, moving the mouse, or dictating. Pauses after ${idle} without input.`;

	let content: React.ReactNode;
	if (state === "error") {
		content = <p className="text-sm text-muted-foreground">Could not load study time.</p>;
	} else if (!summary) {
		content = <p className="text-sm text-muted-foreground">Loading…</p>;
	} else if (summary.cards.totalMs === 0) {
		const hasMeta =
			summary.metacognition &&
			(summary.metacognition.calibration.sampleCount > 0 ||
				summary.metacognition.autonomy.totalChecks > 0 ||
				summary.metacognition.blindSpots.totalCount > 0);
		content = (
			<div className="flex flex-col gap-6">
				<p data-testid="study-empty" className="text-sm text-muted-foreground">
					No study time yet. Time spent in a chat appears here after you leave the chat, switch windows, or go {idle} without input.
				</p>
				{hasMeta && summary.metacognition && (
					<MetacognitionPanels metacognition={summary.metacognition} onStartReview={onStartReview} />
				)}
			</div>
		);
	} else {
		const perChat = groupPerChat(summary.range.perChat, titles);
		const maxChat = Math.max(0, ...perChat.map((c) => c.ms));
		const hours = summary.range.hours;
		const maxHour = Math.max(0, ...hours);
		const cards = [
			{ label: "Today", ms: summary.cards.todayMs },
			{ label: "This week", ms: summary.cards.weekMs },
			{ label: "Total", ms: summary.cards.totalMs },
		];
		const showTime = activeTab === "all" || activeTab === "time";
		const showMastery = activeTab === "all" || activeTab === "mastery";
		const hasMetacognition = Boolean(summary.metacognition);
		const isUnified = showTime && showMastery && hasMetacognition;
		content = (
			<div className={"flex flex-col gap-8 transition-opacity " + (state === "loading" ? "opacity-50" : "")}>
				{!embeddedHeader && (
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="flex h-7 items-center gap-0.5 rounded-full border border-border lh-surface-subtle p-0.5" data-testid="study-range-switch">
							{RANGES.map((r) => (
								<button
									key={r.key}
									type="button"
									data-testid={`study-range-${r.key}`}
									aria-pressed={range === r.key}
									onClick={() => onRange(r.key)}
									className={cn(
										"lh-pill flex [--bw:0px] [--pill:1.375rem] items-center justify-center text-xs font-medium transition-[background-color,color,box-shadow,scale] duration-(--lh-duration) ease-out active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100 cursor-pointer focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
										range === r.key
											? "bg-accent text-foreground font-semibold shadow-xs"
											: "text-muted-foreground hover:text-foreground hover:bg-muted/30",
									)}
								>
									{r.label}
								</button>
							))}
						</div>
					</div>
				)}

				{showTime && (
					<div className="flex flex-wrap items-baseline gap-x-12 gap-y-4 border-b border-border pb-6">
						{cards.map((c) => (
							<div key={c.label} data-testid={`study-card-${c.label.toLowerCase().replace(" ", "-")}`}>
								<div className="text-xs text-muted-foreground">{c.label}</div>
								<div className="mt-1 font-mono text-3xl font-medium tracking-tight tabular-nums text-foreground">
									{formatStudyDuration(c.ms)}
								</div>
							</div>
						))}
						{summary.metacognition && summary.metacognition.autonomy.autonomousRate !== null && (
							<div>
								<div className="text-xs text-muted-foreground">Autonomy</div>
								<div className="mt-1 font-mono text-3xl font-medium tracking-tight tabular-nums text-foreground">
									{summary.metacognition.autonomy.autonomousRate}%
								</div>
							</div>
						)}
					</div>
				)}

				<div className={cn("grid grid-cols-1 gap-10", isUnified && "lg:grid-cols-[minmax(0,1.25fr)_minmax(0,0.9fr)] lg:items-start")}>
					{showTime && (
						<div className="flex min-w-0 flex-col gap-8">
							<section className="min-w-0">
								<h3 className="mb-3 text-xs font-medium text-muted-foreground/80">By chat</h3>
								{perChat.length === 0 ? (
									<p className="text-sm text-muted-foreground">No study time in this period.</p>
								) : (
									<div data-testid="study-per-chat" className="flex flex-col gap-2.5">
										{perChat.map((c) => (
											<div key={c.key} className="flex items-center gap-3 text-xs">
												<span className="w-44 shrink-0 truncate" title={c.label}>
													{c.label}
												</span>
												<div className="h-2.5 min-w-0 flex-1 rounded-sm bg-muted">
													<div className="h-full rounded-sm bg-primary" style={{ width: `${maxChat > 0 ? (c.ms / maxChat) * 100 : 0}%` }} />
												</div>
												<span className="w-16 shrink-0 text-right font-mono tabular-nums text-muted-foreground">{formatStudyDuration(c.ms)}</span>
											</div>
										))}
									</div>
								)}
							</section>

							<section className="min-w-0 border-t border-border/70 pt-6">
								<h3 className="mb-3 text-xs font-medium text-muted-foreground/80">Time of day</h3>
								{maxHour === 0 ? (
									<p className="text-sm text-muted-foreground">No study time in this period.</p>
								) : (
									<div data-testid="study-hours">
										<div className="flex h-32 items-end gap-1">
											{hours.map((ms, h) => (
												<div
													key={h}
													data-testid="study-hour-bar"
													title={`${String(h).padStart(2, "0")}:00–${String((h + 1) % 24).padStart(2, "0")}:00 · ${formatStudyDuration(ms)}`}
													className="min-w-0 flex-1 rounded-t-sm bg-primary"
													style={{ height: `${(ms / maxHour) * 100}%` }}
												/>
											))}
										</div>
										{/* each label sits under its own bar's left edge (hour / 24) */}
										<div className="relative mt-1.5 h-3 text-xs font-mono tabular-nums text-muted-foreground">
											{[0, 6, 12, 18].map((h) => (
												<span key={h} className="absolute" style={{ left: `${(h / 24) * 100}%` }}>
													{h}
												</span>
											))}
										</div>
									</div>
								)}
							</section>

							<section className="min-w-0 border-t border-border/70 pt-6">
								<h3 className="mb-3 text-xs font-medium text-muted-foreground/80">Last 52 weeks</h3>
								<ContributionGrid grid={summary.grid} />
							</section>
						</div>
					)}

					{showMastery && summary.metacognition && (
						<div className={cn("min-w-0", isUnified && "border-t border-border pt-6 lg:border-t-0 lg:border-l lg:border-border lg:pl-8 lg:pt-0")}>
							<MetacognitionPanels metacognition={summary.metacognition} onStartReview={onStartReview} />
						</div>
					)}
				</div>
			</div>
		);
	}

	return (
		<div className="flex w-full flex-col gap-6 px-6 py-6 lg:px-10">
			{!embeddedHeader ? (
				<div>
					<h2 className="font-title text-2xl font-medium">Study time</h2>
					<p data-testid="study-explanation" className="mt-1 text-xs text-muted-foreground">{explanation}</p>
				</div>
			) : (
				<p data-testid="study-explanation" className="text-xs text-muted-foreground">{explanation}</p>
			)}
			{content}
		</div>
	);
}

export function StudyTimeOverlay({
	open,
	onClose,
	onStartReview,
}: {
	open: boolean;
	onClose: () => void;
	onStartReview?: (targets: ReviewTarget[], title: string) => void;
}) {
	const [range, setRange] = useState<StudyRangeKey>("week");
	const rangeRef = useRef<StudyRangeKey>("week");
	const [summary, setSummary] = useState<StudySummary | null>(null);
	const [titles, setTitles] = useState<ReadonlyMap<string, string>>(() => new Map());
	const [state, setState] = useState<StudyTimeState>("loading");

	const fetchSummary = useCallback(async (key: StudyRangeKey): Promise<StudySummary> => {
		const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
		const res = await fetch(`/api/study?tz=${encodeURIComponent(tz)}&range=${key}`, { cache: "no-store" });
		if (!res.ok) throw new Error(`study ${res.status}`);
		return (await res.json()) as StudySummary;
	}, []);

	useEffect(() => {
		if (!open) return;
		let cancelled = false;
		rangeRef.current = "week";
		setRange("week");
		setSummary(null);
		setState("loading");
		Promise.all([
			fetch("/api/chats").then(async (res) => {
				if (!res.ok) throw new Error(`chats ${res.status}`);
				return (await res.json()) as { chats: ChatSummary[] };
			}),
			fetchSummary("week"),
		])
			.then(([chats, next]) => {
				if (cancelled) return;
				setTitles(new Map(chats.chats.map((c) => [c.id, c.title])));
				setSummary(next);
				setState("ready");
			})
			.catch(() => {
				if (!cancelled) setState("error");
			});
		return () => {
			cancelled = true;
		};
	}, [open, fetchSummary]);

	useEffect(() => {
		if (!open) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				// The one-Esc law (see ChainTableOverlay): claim it here.
				e.preventDefault();
				e.stopPropagation();
				onClose();
			}
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [open, onClose]);

	if (!open) return null;

	const onRange = (key: StudyRangeKey) => {
		rangeRef.current = key;
		setRange(key);
		setState("loading");
		fetchSummary(key)
			.then((next) => {
				if (rangeRef.current !== key) return; // a newer range is selected
				setSummary(next);
				setState("ready");
			})
			.catch(() => {
				if (rangeRef.current === key) setState("error");
			});
	};

	return (
		<div data-testid="study-time-overlay" className="absolute inset-0 z-40 flex flex-col bg-background">
			<div className="shrink-0 border-b border-border">
				<TopBar>
					<h2 className="lh-no-drag font-title text-lg font-medium text-foreground">Study time</h2>
					<span className="min-w-0 flex-1" />
					{summary && summary.cards.totalMs > 0 && (
						<div className="lh-no-drag flex h-7 items-center gap-0.5 rounded-full border border-border lh-surface-subtle p-0.5" data-testid="study-range-switch">
							{RANGES.map((r) => (
								<button
									key={r.key}
									type="button"
									data-testid={`study-range-${r.key}`}
									aria-pressed={range === r.key}
									onClick={() => onRange(r.key)}
									className={cn(
										"lh-pill flex [--bw:0px] [--pill:1.375rem] items-center justify-center text-xs font-medium transition-[background-color,color,box-shadow,scale] duration-(--lh-duration) ease-out active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100 cursor-pointer focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
										range === r.key
											? "bg-accent text-foreground font-semibold shadow-xs"
											: "text-muted-foreground hover:text-foreground hover:bg-muted/30",
									)}
								>
									{r.label}
								</button>
							))}
						</div>
					)}
					<button
						type="button"
						data-testid="study-time-close"
						onClick={onClose}
						aria-label="Close study time"
						className="lh-no-drag flex size-8 shrink-0 items-center justify-center rounded-lg border border-border lh-surface-subtle text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
					>
						<XIcon className="size-4" />
					</button>
				</TopBar>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<StudyTimeBody
					summary={summary}
					titles={titles}
					range={range}
					onRange={onRange}
					state={state}
					onStartReview={onStartReview}
					embeddedHeader
				/>
			</div>
		</div>
	);
}
