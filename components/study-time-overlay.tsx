"use client";

/**
 * THE STUDY TIME OVERLAY: full-pane editorial analytics workspace for active
 * study time, hourly focus rhythm, per-chat allocation, 52-week consistency,
 * and metacognitive mastery (calibration, autonomy, blind spots).
 * Layout architecture inspired by editorial analytics & LMS dashboards
 * (Tallyfold / Brightpath via Made Good Designs), bound strictly to
 * LearnHarness theme tokens.
 * StudyTimeBody is a pure render (props in, markup out) so the render suite
 * can pin it statically; StudyTimeOverlay owns the fetches and mounts as the
 * LAST child of its root (the drag-area DOM-order law).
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

function formatHourSpan(hour: number): string {
	return `${String(hour).padStart(2, "0")}:00–${String((hour + 1) % 24).padStart(2, "0")}:00`;
}

function ContributionGrid({ grid }: { grid: StudySummary["grid"] }) {
	const columns = Math.ceil(grid.days.length / 7);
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
						className="whitespace-nowrap font-mono text-[11px] tabular-nums leading-4 text-muted-foreground"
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
						className="pr-1.5 font-mono text-[11px] leading-none text-muted-foreground"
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

function AutonomyDonutPanel({ autonomy }: { autonomy: AutonomySummary }) {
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

	const radius = 52;
	const circumference = 2 * Math.PI * radius;
	const segments: { key: string; color: string; dash: number; offset: number }[] = [];
	if (hasChecks) {
		let consumed = 0;
		for (const row of rows) {
			if (row.count <= 0) continue;
			const fraction = row.count / autonomy.totalChecks;
			const segLen = Math.max(0, fraction * circumference - 2);
			segments.push({
				key: row.key,
				color: row.color,
				dash: segLen,
				offset: -consumed,
			});
			consumed += fraction * circumference;
		}
	}

	return (
		<section data-testid="study-autonomy" className="lh-surface-subtle flex flex-col justify-between rounded-xl border border-border p-5">
			<div className="flex items-baseline justify-between gap-3">
				<div>
					<h3 className="text-sm font-semibold text-foreground">Autonomy</h3>
					<p className="mt-0.5 text-xs text-muted-foreground">Share of checks solved without heavy hints</p>
				</div>
				{hasChecks && (
					<span data-testid="study-autonomy-rate" className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
						{autonomy.autonomousRate}% autonomous · {autonomy.totalChecks}{" "}
						{autonomy.totalChecks === 1 ? "check" : "checks"}
					</span>
				)}
			</div>

			{!hasChecks ? (
				<div className="flex flex-1 items-center py-6">
					<p data-testid="study-autonomy-empty" className="text-sm text-muted-foreground">
						No graded checks or practice outcomes in this period yet.
					</p>
				</div>
			) : (
				<div className="mt-5 flex flex-col items-center gap-6 sm:flex-row sm:items-center">
					<div className="relative size-[132px] shrink-0">
						<svg width="132" height="132" viewBox="0 0 132 132" className="-rotate-90" aria-hidden="true">
							<circle
								cx="66"
								cy="66"
								r={radius}
								fill="none"
								stroke="var(--muted)"
								strokeWidth="14"
							/>
							{segments.map((seg) => (
								<circle
									key={seg.key}
									cx="66"
									cy="66"
									r={radius}
									fill="none"
									stroke={seg.color}
									strokeWidth="14"
									strokeDasharray={`${seg.dash.toFixed(1)} ${circumference.toFixed(1)}`}
									strokeDashoffset={seg.offset.toFixed(1)}
								/>
							))}
						</svg>
						<div className="absolute inset-0 flex flex-col items-center justify-center text-center">
							<span className="font-mono text-2xl font-medium tabular-nums leading-none text-foreground">
								{autonomy.autonomousRate ?? 0}%
							</span>
							<span className="mt-1 text-[11px] text-muted-foreground">independent</span>
						</div>
					</div>

					<div className="flex w-full min-w-0 flex-1 flex-col divide-y divide-border/60">
						{rows.map((row) => (
							<div key={row.key} data-testid={`study-autonomy-${row.key}`} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
								<div className="min-w-0">
									<div className="flex items-center gap-2 text-xs font-medium text-foreground">
										<span
											aria-hidden="true"
											className="inline-block size-2 shrink-0 rounded-full"
											style={{ backgroundColor: row.color }}
										/>
										<span>{row.label}</span>
									</div>
									<div className="mt-0.5 pl-4 text-[11px] text-muted-foreground">{row.detail}</div>
								</div>
								<div className="shrink-0 text-right font-mono tabular-nums">
									<div className="text-xs font-medium text-foreground">{row.rate}%</div>
									<div className="text-[11px] text-muted-foreground">{row.count}</div>
								</div>
							</div>
						))}
					</div>
				</div>
			)}
		</section>
	);
}

function CalibrationSection({ calibration }: { calibration: CalibrationSummary }) {
	const meta = calibrationVerdictMeta(calibration.verdict);
	return (
		<section data-testid="study-calibration">
			<div className="flex items-baseline justify-between gap-3">
				<h3 className="text-sm font-semibold text-foreground">Calibration</h3>
				<span className="inline-flex items-center gap-1.5 text-xs font-medium" style={{ color: meta.color }}>
					<span className="size-1.5 rounded-full" style={{ backgroundColor: meta.color }} aria-hidden="true" />
					{meta.label}
				</span>
			</div>
			<p data-testid="study-calibration-summary" className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
				{calibration.summaryText}
			</p>
			{calibration.verdict !== "insufficient_data" && (
				<div className="mt-4 flex flex-col gap-2.5">
					{calibration.buckets.map((bucket) => {
						const hasData = bucket.count > 0 && bucket.accuracy !== null && bucket.avgConfidence !== null;
						const accuracyPct = bucket.accuracy ?? 0;
						const idealPct = bucket.avgConfidence ?? Math.round((bucket.minConfidence + bucket.maxConfidence) / 2);
						return (
							<div key={bucket.id} data-testid={`study-cal-bucket-${bucket.id}`} className="grid grid-cols-[minmax(0,11rem)_1fr_5.5rem] items-center gap-3 text-xs">
								<span className="flex min-w-0 items-baseline gap-1.5 text-muted-foreground">
									<span className="truncate">{bucket.label}</span>
									<span className="shrink-0 font-mono tabular-nums text-[11px] opacity-70">n={bucket.count}</span>
								</span>
								<div className="relative h-3.5 min-w-0 rounded-sm bg-muted">
									{hasData && (
										<>
											<div
												className="h-full rounded-sm bg-primary"
												style={{ width: `${Math.max(0, Math.min(100, accuracyPct))}%` }}
											/>
											<div
												aria-hidden="true"
												title={`Stated confidence: ${Math.round(idealPct)}%`}
												className="absolute -top-0.5 -bottom-0.5 w-0.5 rounded-full bg-foreground/85"
												style={{ left: `${Math.max(0, Math.min(100, idealPct))}%` }}
											/>
										</>
									)}
								</div>
								<span className="text-right font-mono tabular-nums text-muted-foreground">
									{hasData ? `${Math.round(accuracyPct)}% vs ${Math.round(idealPct)}%` : "—"}
								</span>
							</div>
						);
					})}
					<p className="mt-0.5 text-[11px] text-muted-foreground">
						Bar = actual accuracy · vertical tick = stated confidence.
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
		<section data-testid="study-blind-spots">
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<h3 className="text-sm font-semibold text-foreground">High-confidence misses</h3>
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
									<span className="flex min-w-0 flex-1 items-center gap-2">
										<span
											className="size-1.5 shrink-0 rounded-full"
											style={{
												backgroundColor: item.status === "repaired" ? "var(--lh-success)" : "var(--lh-error)",
											}}
											aria-hidden="true"
										/>
										<span className="truncate font-medium text-foreground" title={item.statement}>
											{item.name}
										</span>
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
						<div className="flex justify-end pt-1">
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
								className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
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
		<div data-testid="study-metacognition" className="grid grid-cols-1 gap-4 lg:grid-cols-2">
			<AutonomyDonutPanel autonomy={metacognition.autonomy} />
			<div className="lh-surface-subtle flex flex-col divide-y divide-border/70 rounded-xl border border-border p-5">
				<div className="pb-5">
					<CalibrationSection calibration={metacognition.calibration} />
				</div>
				<div className="pt-5">
					<BlindSpotsSection blindSpots={metacognition.blindSpots} onStartReview={onStartReview} />
				</div>
			</div>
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
			<div className="flex flex-col gap-5">
				<div className="lh-surface-subtle rounded-xl border border-border p-6">
					<p data-testid="study-empty" className="text-sm text-muted-foreground">
						No study time yet. Time spent in a chat appears here after you leave the chat, switch windows, or go {idle} without input.
					</p>
				</div>
				{hasMeta && summary.metacognition && (
					<MetacognitionPanels metacognition={summary.metacognition} onStartReview={onStartReview} />
				)}
			</div>
		);
	} else {
		const perChat = groupPerChat(summary.range.perChat, titles);
		const maxChat = Math.max(0, ...perChat.map((c) => c.ms));
		const rangeTotalMs = perChat.reduce((acc, c) => acc + c.ms, 0);
		const hours = summary.range.hours;
		const maxHour = Math.max(0, ...hours);
		const peakHourIndex = maxHour > 0 ? hours.indexOf(maxHour) : -1;
		const activeDays = summary.grid.days.filter((d) => d.ms > 0).length;

		const showTime = activeTab === "all" || activeTab === "time";
		const showMastery = activeTab === "all" || activeTab === "mastery";
		const metacognition = summary.metacognition;
		const showBoth = showTime && showMastery && Boolean(metacognition);

		const fourthKpi = metacognition && metacognition.autonomy.autonomousRate !== null
			? {
				label: "Autonomy",
				value: `${metacognition.autonomy.autonomousRate}%`,
				hint: `${metacognition.autonomy.totalChecks} ${metacognition.autonomy.totalChecks === 1 ? "check" : "checks"}`,
			}
			: {
				label: "Peak hour",
				value: peakHourIndex >= 0 ? `${String(peakHourIndex).padStart(2, "0")}:00` : "—",
				hint: peakHourIndex >= 0 ? formatStudyDuration(maxHour) : "No activity in period",
			};

		content = (
			<div className={cn("flex flex-col gap-5 transition-opacity", state === "loading" && "opacity-50")}>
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

				{/* Row 1: Unified editorial KPI strip (Brightpath-inspired, single surface with hairlines) */}
				{showTime && (
					<div className="lh-surface-subtle grid grid-cols-2 divide-y divide-border rounded-xl border border-border sm:grid-cols-4 sm:divide-x sm:divide-y-0">
						<div data-testid="study-card-today" className="px-5 py-4">
							<div className="text-xs text-muted-foreground">Today</div>
							<div className="mt-1 font-mono text-2xl font-medium tracking-tight tabular-nums text-foreground sm:text-[26px]">
								{formatStudyDuration(summary.cards.todayMs)}
							</div>
							<div className="mt-1 text-[11px] text-muted-foreground">Active focus today</div>
						</div>
						<div data-testid="study-card-this-week" className="px-5 py-4">
							<div className="text-xs text-muted-foreground">This week</div>
							<div className="mt-1 font-mono text-2xl font-medium tracking-tight tabular-nums text-foreground sm:text-[26px]">
								{formatStudyDuration(summary.cards.weekMs)}
							</div>
							<div className="mt-1 text-[11px] text-muted-foreground">Current 7-day pace</div>
						</div>
						<div data-testid="study-card-total" className="px-5 py-4">
							<div className="text-xs text-muted-foreground">Total</div>
							<div className="mt-1 font-mono text-2xl font-medium tracking-tight tabular-nums text-foreground sm:text-[26px]">
								{formatStudyDuration(summary.cards.totalMs)}
							</div>
							<div className="mt-1 font-mono text-[11px] tabular-nums text-muted-foreground">
								{activeDays} {activeDays === 1 ? "active day" : "active days"} in 52w
							</div>
						</div>
						<div className="px-5 py-4">
							<div className="text-xs text-muted-foreground">{fourthKpi.label}</div>
							<div className="mt-1 font-mono text-2xl font-medium tracking-tight tabular-nums text-foreground sm:text-[26px]">
								{fourthKpi.value}
							</div>
							<div className="mt-1 font-mono text-[11px] tabular-nums text-muted-foreground">{fourthKpi.hint}</div>
						</div>
					</div>
				)}

				{/* Row 2: Time of day rhythm + Autonomy donut (Tallyfold 1.65fr / 1fr pairing) */}
				{(showTime || (showMastery && metacognition)) && (
					<div className={cn("grid grid-cols-1 gap-4", showBoth && "lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]")}>
						{showTime && (
							<section className="lh-surface-subtle flex min-w-0 flex-col justify-between rounded-xl border border-border p-5">
								<div className="flex flex-wrap items-baseline justify-between gap-2">
									<div>
										<h3 className="text-sm font-semibold text-foreground">Time of day</h3>
										<p className="mt-0.5 text-xs text-muted-foreground">Hourly study distribution in selected range</p>
									</div>
									{peakHourIndex >= 0 && (
										<span className="font-mono text-xs tabular-nums text-muted-foreground">
											Peak {formatHourSpan(peakHourIndex)} · {formatStudyDuration(maxHour)}
										</span>
									)}
								</div>

								{maxHour === 0 ? (
									<div className="flex flex-1 items-center py-10">
										<p className="text-sm text-muted-foreground">No study time in this period.</p>
									</div>
								) : (
									<div data-testid="study-hours" className="mt-5">
										<div className="grid grid-cols-[2.75rem_minmax(0,1fr)] gap-2.5">
											<div className="flex h-36 flex-col justify-between text-right font-mono text-[11px] tabular-nums text-muted-foreground">
												<span>{formatStudyDuration(maxHour)}</span>
												<span>{formatStudyDuration(Math.round(maxHour / 2))}</span>
												<span>0m</span>
											</div>
											<div className="relative h-36">
												<div className="pointer-events-none absolute inset-0 flex flex-col justify-between" aria-hidden="true">
													<div className="border-t border-dashed border-border/60" />
													<div className="border-t border-dashed border-border/60" />
													<div className="border-t border-border/80" />
												</div>
												<div className="relative flex h-full items-end gap-1">
													{hours.map((ms, h) => {
														const isPeak = h === peakHourIndex;
														return (
															<div
																key={h}
																data-testid="study-hour-bar"
																title={`${formatHourSpan(h)} · ${formatStudyDuration(ms)}`}
																className={cn(
																	"min-w-0 flex-1 rounded-t-xs transition-opacity hover:opacity-100",
																	isPeak ? "bg-primary" : "bg-primary/65",
																)}
																style={{ height: `${(ms / maxHour) * 100}%` }}
															/>
														);
													})}
												</div>
											</div>
										</div>
										<div className="relative mt-2 ml-[3.375rem] h-4 font-mono text-[11px] tabular-nums text-muted-foreground">
											{[0, 6, 12, 18].map((h) => (
												<span key={h} className="absolute" style={{ left: `${(h / 24) * 100}%` }}>
													{String(h).padStart(2, "0")}:00
												</span>
											))}
										</div>
									</div>
								)}
							</section>
						)}

						{showMastery && metacognition && (
							<AutonomyDonutPanel autonomy={metacognition.autonomy} />
						)}
					</div>
				)}

				{/* Row 3: Per-chat horizontal bars + Calibration & Blind spots (Tallyfold 1fr / 1.15fr pairing) */}
				{(showTime || (showMastery && metacognition)) && (
					<div className={cn("grid grid-cols-1 gap-4", showBoth && "lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:items-start")}>
						{showTime && (
							<section className="lh-surface-subtle min-w-0 rounded-xl border border-border p-5">
								<div className="flex items-baseline justify-between gap-2">
									<div>
										<h3 className="text-sm font-semibold text-foreground">By chat</h3>
										<p className="mt-0.5 text-xs text-muted-foreground">Time spent per lesson or session</p>
									</div>
									{rangeTotalMs > 0 && (
										<span className="font-mono text-xs tabular-nums text-muted-foreground">
											{formatStudyDuration(rangeTotalMs)}
										</span>
									)}
								</div>

								{perChat.length === 0 ? (
									<p className="mt-4 text-sm text-muted-foreground">No study time in this period.</p>
								) : (
									<div data-testid="study-per-chat" className="mt-4 flex flex-col gap-3">
										{perChat.map((c, index) => (
											<div key={c.key} className="grid grid-cols-[minmax(0,10.5rem)_1fr_4rem] items-center gap-3 text-xs">
												<span className="truncate font-medium text-foreground" title={c.label}>
													{c.label}
												</span>
												<div className="h-3.5 min-w-0 rounded-sm bg-muted">
													<div
														className={cn("h-full rounded-sm", index === 0 ? "bg-primary" : "bg-primary/60")}
														style={{ width: `${maxChat > 0 ? (c.ms / maxChat) * 100 : 0}%` }}
													/>
												</div>
												<span className="text-right font-mono tabular-nums text-muted-foreground">
													{formatStudyDuration(c.ms)}
												</span>
											</div>
										))}
									</div>
								)}
							</section>
						)}

						{showMastery && metacognition && (
							<div data-testid="study-metacognition" className="lh-surface-subtle flex min-w-0 flex-col divide-y divide-border/70 rounded-xl border border-border p-5">
								<div className="pb-5">
									<CalibrationSection calibration={metacognition.calibration} />
								</div>
								<div className="pt-5">
									<BlindSpotsSection blindSpots={metacognition.blindSpots} onStartReview={onStartReview} />
								</div>
							</div>
						)}
					</div>
				)}

				{/* Row 4: Full-width 52-week consistency heatmap */}
				{showTime && (
					<section className="lh-surface-subtle min-w-0 rounded-xl border border-border p-5">
						<div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
							<div>
								<h3 className="text-sm font-semibold text-foreground">Last 52 weeks</h3>
								<p className="mt-0.5 text-xs text-muted-foreground">
									{activeDays} {activeDays === 1 ? "day" : "days"} with recorded focus
								</p>
							</div>
							<div className="flex items-center gap-1.5 text-[11px] text-muted-foreground" aria-hidden="true">
								<span>Less</span>
								<span className="size-2.5 rounded-xs" style={{ background: "var(--muted)" }} />
								{[1, 2, 3, 4].map((level) => (
									<span
										key={level}
										className="size-2.5 rounded-xs"
										style={{ background: "var(--primary)", opacity: level * 0.25 }}
									/>
								))}
								<span>More</span>
							</div>
						</div>
						<ContributionGrid grid={summary.grid} />
					</section>
				)}
			</div>
		);
	}

	return (
		<div className="mx-auto flex w-full max-w-7xl flex-col gap-5 px-6 py-6 lg:px-10">
			{!embeddedHeader && (
				<div>
					<h2 className="font-title text-2xl font-medium">Study time</h2>
				</div>
			)}
			{content}
			<p data-testid="study-explanation" className="text-xs text-muted-foreground">
				{explanation}
			</p>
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
				if (rangeRef.current !== key) return;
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
