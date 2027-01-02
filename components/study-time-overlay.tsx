"use client";

/**
 * THE STUDY TIME OVERLAY: full-pane Studio Mosaic workspace for active study
 * time, 24h focus skyline, proportional time-by-chat breakdown, 52-week
 * consistency mosaic, and metacognitive diagnostics (proportional autonomy
 * bar, diverging calibration bias scale with per-bucket sample counts and
 * stated confidence vs. accuracy, and blind-spot practice queue).
 * StudyTimeBody is a pure render (props in, markup out) so the render suite
 * can pin it statically; StudyTimeOverlay owns the fetches, pins controls in
 * TopBar (SidebarToggle + WCO clearance), and mounts as the LAST child of its
 * root (the drag-area DOM-order law).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRightIcon, XIcon } from "lucide-react";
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

const RANGES: { key: StudyRangeKey; label: string; fullLabel: string }[] = [
	{ key: "week", label: "Week", fullLabel: "This week" },
	{ key: "month", label: "Month", fullLabel: "This month" },
	{ key: "last7", label: "7D", fullLabel: "Last 7 days" },
	{ key: "last30", label: "30D", fullLabel: "Last 30 days" },
	{ key: "all", label: "All", fullLabel: "All time" },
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
		} else if (c.chatId.startsWith("tb_")) {
			rows.push({ key: `tb:${c.chatId}`, label: "Explain back session", ms: c.ms });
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

function verdictMeta(verdict: CalibrationSummary["verdict"]): { label: string; color: string } {
	switch (verdict) {
		case "well_calibrated":
			return { label: "Well calibrated", color: "var(--primary)" };
		case "overconfident":
			return { label: "Overconfident", color: "color-mix(in oklab, var(--primary) 55%, var(--muted))" };
		case "underconfident":
			return { label: "Underconfident", color: "color-mix(in oklab, var(--primary) 72%, var(--muted))" };
		case "insufficient_data":
			return { label: "Needs more data", color: "var(--muted-foreground)" };
	}
}

function RangeSwitch({
	range,
	onRange,
}: {
	range: StudyRangeKey;
	onRange: (key: StudyRangeKey) => void;
}) {
	return (
		<div
			data-testid="study-range-switch"
			role="group"
			aria-label="Study time range"
			className="lh-no-drag inline-flex items-center gap-0.5 rounded-lg border border-border lh-surface-subtle p-0.5"
		>
			{RANGES.map((r) => (
				<button
					key={r.key}
					type="button"
					title={r.fullLabel}
					aria-label={r.fullLabel}
					data-testid={`study-range-${r.key}`}
					aria-pressed={range === r.key}
					onClick={() => onRange(r.key)}
					className={cn(
						"cursor-pointer rounded-md px-2.5 py-1 font-mono text-xs transition-[background-color,color] duration-(--lh-duration) motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
						range === r.key
							? "bg-background font-semibold text-foreground shadow-xs"
							: "text-muted-foreground hover:text-foreground",
					)}
				>
					{r.label}
				</button>
			))}
		</div>
	);
}

function ContributionGrid({ grid }: { grid: StudySummary["grid"] }) {
	const columns = Math.ceil(grid.days.length / 7);
	const { monthHeaders, weekdayHeaders, cells } = useMemo(() => {
		const months: { col: number; label: string }[] = [];
		for (let c = 0; c < columns; c++) {
			const first = grid.days[c * 7];
			const prev = c > 0 ? grid.days[(c - 1) * 7] : undefined;
			if (!first || (prev && prev.date.slice(5, 7) === first.date.slice(5, 7))) continue;
			months.push({ col: c, label: monthLabel.format(utcDate(first.date)) });
		}
		const weekdays: { row: number; label: string }[] = [];
		for (let r = 0; r < 7; r++) {
			const day = grid.days[r];
			if (!day || (r !== 0 && r !== 2 && r !== 4)) continue;
			weekdays.push({ row: r, label: weekdayLabel.format(utcDate(day.date)) });
		}
		const nextCells = grid.days.map((d, i) => ({
			date: d.date,
			level: d.level,
			title: `${dayLabel.format(utcDate(d.date))} · ${formatStudyDuration(d.ms)}`,
			row: (i % 7) + 2,
			col: Math.floor(i / 7) + 2,
		}));
		return { monthHeaders: months, weekdayHeaders: weekdays, cells: nextCells };
	}, [grid.days, columns]);

	return (
		<div
			data-testid="study-grid"
			className="grid w-full gap-1"
			style={{ gridTemplateColumns: `auto repeat(${columns}, minmax(0, 1fr))` }}
		>
			{monthHeaders.map((m) => (
				<span
					key={`m${m.col}`}
					className="whitespace-nowrap font-mono text-[11px] tabular-nums leading-4 text-muted-foreground"
					style={{ gridRow: 1, gridColumn: m.col + 2 }}
				>
					{m.label}
				</span>
			))}
			{weekdayHeaders.map((w) => (
				<span
					key={`w${w.row}`}
					className="pr-1.5 font-mono text-[11px] leading-none text-muted-foreground"
					style={{ gridRow: w.row + 2, gridColumn: 1, alignSelf: "center" }}
				>
					{w.label}
				</span>
			))}
			{cells.map((cell) => (
				<div
					key={cell.date}
					data-testid="study-grid-cell"
					data-level={cell.level}
					title={cell.title}
					className="aspect-square min-w-0 rounded-xs"
					style={{
						gridRow: cell.row,
						gridColumn: cell.col,
						...(cell.level === 0
							? { background: "var(--muted)" }
							: { background: "var(--primary)", opacity: cell.level * 0.25 }),
					}}
				/>
			))}
		</div>
	);
}

function hasMetacognitionData(summary: StudySummary | null): boolean {
	const meta = summary?.metacognition;
	if (!meta) return false;
	return (
		meta.calibration.sampleCount > 0 ||
		meta.autonomy.totalChecks > 0 ||
		meta.blindSpots.totalCount > 0
	);
}

function AutonomyMosaicCard({ autonomy }: { autonomy: AutonomySummary }) {
	const hasChecks = autonomy.totalChecks > 0;
	const segments = [
		{
			key: "solo",
			label: "solo",
			count: autonomy.autonomousCount,
			rate: autonomy.autonomousRate ?? Math.round((autonomy.autonomousCount / Math.max(1, autonomy.totalChecks)) * 100),
			color: "var(--primary)",
			testId: "study-autonomy-autonomous",
		},
		{
			key: "guided",
			label: "guided",
			count: autonomy.guidedCount,
			rate: autonomy.guidedRate ?? Math.round((autonomy.guidedCount / Math.max(1, autonomy.totalChecks)) * 100),
			color: "color-mix(in oklab, var(--primary) 50%, var(--muted))",
			testId: "study-autonomy-guided",
		},
		{
			key: "hints",
			label: "hints",
			count: autonomy.hintDependentCount,
			rate: autonomy.hintDependentRate ?? Math.round((autonomy.hintDependentCount / Math.max(1, autonomy.totalChecks)) * 100),
			color: "color-mix(in oklab, var(--primary) 24%, var(--muted))",
			testId: "study-autonomy-dependent",
		},
	];

	const radius = 56;
	const circumference = 2 * Math.PI * radius;
	let cumulativeFraction = 0;
	const arcs = segments.map((seg) => {
		const fraction = autonomy.totalChecks > 0 ? seg.count / autonomy.totalChecks : 0;
		const length = fraction * circumference;
		const offset = -cumulativeFraction * circumference;
		cumulativeFraction += fraction;
		return { ...seg, length, offset };
	});

	return (
		<section data-testid="study-autonomy" className="lh-surface-subtle flex flex-col justify-between rounded-xl border border-border p-4">
			<div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
				<h3 className="shrink-0 whitespace-nowrap text-xs font-semibold text-foreground">Autonomy</h3>
				{hasChecks && autonomy.autonomousRate !== null && (
					<span data-testid="study-autonomy-rate" className="shrink-0 whitespace-nowrap font-mono text-xs font-medium tabular-nums text-muted-foreground">
						{autonomy.autonomousRate}% autonomous
					</span>
				)}
			</div>

			{!hasChecks ? (
				<p data-testid="study-autonomy-empty" className="my-4 text-xs text-muted-foreground">
					No graded checks or practice outcomes in this period yet.
				</p>
			) : (
				<div className="my-auto flex items-center gap-4 pt-3">
					<div
						data-testid="study-autonomy-bar"
						role="img"
						aria-label={`${autonomy.autonomousCount} solo (${segments[0]!.rate}%), ${autonomy.guidedCount} guided (${segments[1]!.rate}%), ${autonomy.hintDependentCount} with hints (${segments[2]!.rate}%)`}
						className="relative size-32 shrink-0"
					>
						<svg viewBox="0 0 144 144" className="size-full -rotate-90" aria-hidden="true">
							<circle
								cx="72"
								cy="72"
								r={radius}
								fill="none"
								stroke="var(--muted)"
								strokeWidth="12"
							/>
							{arcs.map((arc) =>
								arc.count > 0 ? (
									<circle
										key={arc.key}
										cx="72"
										cy="72"
										r={radius}
										fill="none"
										stroke={arc.color}
										strokeWidth="12"
										strokeDasharray={`${arc.length} ${circumference}`}
										strokeDashoffset={arc.offset}
									>
										<title>{`${arc.label}: ${arc.count} (${arc.rate}%)`}</title>
									</circle>
								) : null,
							)}
						</svg>
						<div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
							<span className="font-mono text-2xl font-semibold leading-none tracking-tight tabular-nums text-foreground">
								{autonomy.autonomousRate ?? segments[0]!.rate}%
							</span>
							<span className="mt-1 font-mono text-[10px] tabular-nums text-muted-foreground">
								{autonomy.totalChecks} {autonomy.totalChecks === 1 ? "check" : "checks"}
							</span>
						</div>
					</div>

					<div className="flex min-w-0 flex-1 flex-col gap-2 font-mono text-[11px] tabular-nums">
						{segments.map((seg) => (
							<div key={seg.key} data-testid={seg.testId} className="flex items-center gap-2 border-b border-border/50 pb-1.5 last:border-b-0 last:pb-0">
								<span className="size-2 shrink-0 rounded-xs" style={{ background: seg.color }} aria-hidden="true" />
								<span className="truncate text-foreground">{seg.count} {seg.label} ({seg.rate}%)</span>
							</div>
						))}
					</div>
				</div>
			)}
		</section>
	);
}

function CalibrationMosaicCard({ calibration }: { calibration: CalibrationSummary }) {
	const meta = verdictMeta(calibration.verdict);
	const hasCurve = calibration.verdict !== "insufficient_data";
	const bias = calibration.calibrationBias ?? 0;
	const biasScale = Math.max(30, Math.ceil(Math.abs(bias) / 10) * 10);
	const markerLeftPct = 50 + (bias / biasScale) * 50;

	const shortBucketLabel: Record<CalibrationSummary["buckets"][number]["id"], string> = {
		low: "Low",
		medium: "Medium",
		high: "High",
		certain: "Very sure",
	};

	const populated = calibration.buckets.filter(
		(b) => b.count > 0 && b.avgConfidence !== null && b.accuracy !== null,
	);
	const totalRated = populated.reduce((sum, b) => sum + b.count, 0);
	const avgStated = totalRated > 0
		? Math.round(populated.reduce((sum, b) => sum + b.avgConfidence! * b.count, 0) / totalRated)
		: null;
	const avgActual = totalRated > 0
		? Math.round(populated.reduce((sum, b) => sum + b.accuracy! * b.count, 0) / totalRated)
		: null;

	return (
		<section data-testid="study-calibration" className="lh-surface-subtle flex flex-col justify-between rounded-xl border border-border p-4">
			<div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
				<h3 className="shrink-0 whitespace-nowrap text-xs font-semibold text-foreground">Calibration</h3>
				<span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-medium text-foreground">
					{hasCurve && (
						<span className="size-1.5 shrink-0 rounded-full" style={{ background: meta.color }} aria-hidden="true" />
					)}
					{hasCurve && calibration.calibrationBias !== null ? (
						<>
							<span className="font-mono tabular-nums">{bias > 0 ? `+${bias}%` : `${bias}%`}</span>
							<span className="text-muted-foreground">·</span>
							<span>{meta.label}</span>
						</>
					) : (
						<span className="text-muted-foreground">{meta.label}</span>
					)}
				</span>
			</div>

			{hasCurve ? (
				<div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] sm:gap-0">
					<div className="flex flex-col justify-between gap-3 sm:pr-5">
						<div>
							<div
								className="relative h-2.5 w-full rounded-full bg-muted"
								role="img"
								aria-label={`Calibration bias ${bias > 0 ? `+${bias}%` : `${bias}%`} on a -${biasScale}% to +${biasScale}% scale`}
							>
								<div className="absolute -top-1 -bottom-1 left-1/2 w-0.5 bg-foreground/50" />
								<div
									className="absolute top-0 bottom-0 rounded-full"
									style={{
										left: bias >= 0 ? "50%" : `${markerLeftPct}%`,
										width: `${Math.abs(markerLeftPct - 50)}%`,
										background: meta.color,
									}}
								/>
								<div
									className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background"
									style={{ left: `${markerLeftPct}%`, background: meta.color }}
								/>
							</div>
							<div className="mt-1.5 flex justify-between font-mono text-[10px] tabular-nums text-muted-foreground">
								<span>-{biasScale}%</span>
								<span>0%</span>
								<span>+{biasScale}%</span>
							</div>
						</div>

						{avgStated !== null && avgActual !== null && (
							<div className="grid grid-cols-2 gap-3 border-t border-border/60 pt-2.5">
								<div>
									<p className="text-[10px] text-muted-foreground">Stated</p>
									<p className="mt-0.5 font-mono text-lg font-medium tabular-nums text-foreground">{avgStated}%</p>
								</div>
								<div>
									<p className="text-[10px] text-muted-foreground">Actual</p>
									<p className="mt-0.5 font-mono text-lg font-medium tabular-nums text-foreground">{avgActual}%</p>
								</div>
							</div>
						)}

						<p data-testid="study-calibration-summary" className="text-[11px] leading-relaxed text-muted-foreground">
							{calibration.summaryText}
						</p>
					</div>

					<div className="flex flex-col justify-between gap-2.5 border-t border-border/60 pt-3 sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0">
						<div className="flex flex-col gap-1.5 text-xs">
							<div className="grid grid-cols-[minmax(0,1fr)_2.75rem_2.75rem] gap-x-2 text-[10px] text-muted-foreground">
								<span>Level</span>
								<span className="text-right">Stated</span>
								<span className="text-right">Actual</span>
							</div>
							{calibration.buckets.map((b) => {
								const hasData = b.count > 0 && b.accuracy !== null && b.avgConfidence !== null;
								return (
									<div
										key={b.id}
										data-testid={`study-cal-bucket-${b.id}`}
										className="grid grid-cols-[minmax(0,1fr)_2.75rem_2.75rem] items-baseline gap-x-2"
										title={
											hasData
												? `${b.label}: ${Math.round(b.avgConfidence!)}% stated vs ${Math.round(b.accuracy!)}% actual (${b.count} ${b.count === 1 ? "check" : "checks"})`
												: `${b.label}: no samples`
										}
									>
										<span className="truncate text-muted-foreground">{shortBucketLabel[b.id]}</span>
										<span className="text-right font-mono tabular-nums text-muted-foreground">
											{hasData ? `${Math.round(b.avgConfidence!)}%` : "—"}
										</span>
										<span className="text-right font-mono tabular-nums text-foreground">
											{hasData ? `${Math.round(b.accuracy!)}%` : "—"}
										</span>
									</div>
								);
							})}
						</div>

						<div className="flex flex-col gap-0.5">
							<p
								data-testid="study-calibration-sample-count"
								title={
									calibration.expectedCalibrationError !== null
										? `Expected calibration error: ${Math.round(calibration.expectedCalibrationError)}%`
										: undefined
								}
								className="font-mono text-[10px] tabular-nums text-muted-foreground"
							>
								{calibration.sampleCount} rated {calibration.sampleCount === 1 ? "check" : "checks"}
							</p>
							{calibration.dontKnowExcludedCount > 0 && (
								<p data-testid="study-calibration-dontknow-note" className="text-[10px] text-muted-foreground/80">
									Excludes {calibration.dontKnowExcludedCount}{" "}
									{calibration.dontKnowExcludedCount === 1 ? '"I don\'t know" response' : '"I don\'t know" responses'}.
								</p>
							)}
						</div>
					</div>
				</div>
			) : (
				<>
					<p data-testid="study-calibration-summary" className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
						{calibration.summaryText}
					</p>
					{calibration.dontKnowExcludedCount > 0 && (
						<p data-testid="study-calibration-dontknow-note" className="mt-1 text-[10px] text-muted-foreground/80">
							Excludes {calibration.dontKnowExcludedCount}{" "}
							{calibration.dontKnowExcludedCount === 1 ? '"I don\'t know" response' : '"I don\'t know" responses'}.
						</p>
					)}
				</>
			)}
		</section>
	);
}

function BlindSpotsMosaicCard({
	blindSpots,
	onStartReview,
}: {
	blindSpots: BlindSpotsSummary;
	onStartReview?: (targets: ReviewTarget[], title: string) => void;
}) {
	const openItems = blindSpots.items.filter((item) => item.status === "open");
	const visibleItems = blindSpots.items.slice(0, 4);

	return (
		<section data-testid="study-blind-spots" className="lh-surface-subtle flex flex-col justify-between rounded-xl border border-border p-4">
			<div className="flex items-baseline justify-between gap-2">
				<h3 className="text-xs font-semibold text-foreground">High-confidence misses</h3>
				{blindSpots.totalCount > 0 && (
					<span data-testid="study-blind-spots-counts" className="font-mono text-xs tabular-nums text-muted-foreground">
						{blindSpots.openCount} open · {blindSpots.repairedCount} repaired
					</span>
				)}
			</div>

			{blindSpots.totalCount === 0 ? (
				<p data-testid="study-blind-spots-empty" className="my-4 text-xs text-muted-foreground">
					No high-confidence misses recorded in this period.
				</p>
			) : (
				<div className="mt-3 flex flex-1 flex-col gap-2.5">
					<ul className="divide-y divide-border/60">
						{visibleItems.map((item) => (
							<li
								key={item.nodeId}
								data-testid={`study-blind-spot-${item.nodeId}`}
								className="flex items-center justify-between gap-2 py-1.5 text-xs first:pt-0 last:pb-0"
							>
								<span className="flex min-w-0 flex-1 items-center gap-2">
									<span
										className="size-1.5 shrink-0 rounded-full"
										style={{ background: item.status === "repaired" ? "color-mix(in oklab, var(--primary) 35%, var(--muted))" : "var(--primary)" }}
										aria-hidden="true"
									/>
									<span className="truncate font-medium text-foreground" title={item.statement}>
										{item.name}
									</span>
								</span>
								<span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
									{item.confidence !== null ? `${item.confidence}%` : item.status}
								</span>
							</li>
						))}
					</ul>
					{blindSpots.items.length > visibleItems.length && (
						<p className="font-mono text-[10px] tabular-nums text-muted-foreground">
							+{blindSpots.items.length - visibleItems.length} more recorded
						</p>
					)}
					{openItems.length > 0 && onStartReview && (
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
							className="mt-auto inline-flex w-fit cursor-pointer items-center gap-1.5 pt-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
						>
							<span>Practice {openItems.length} open</span>
							<ArrowRightIcon className="size-3.5" aria-hidden="true" />
						</button>
					)}
				</div>
			)}
		</section>
	);
}

function MetacognitionTrio({
	metacognition,
	onStartReview,
}: {
	metacognition: StudyMetacognitionSummary;
	onStartReview?: (targets: ReviewTarget[], title: string) => void;
}) {
	return (
		<div data-testid="study-metacognition" className="grid flex-1 grid-cols-1 gap-4 sm:grid-cols-[0.9fr_0.95fr_1.15fr]">
			<AutonomyMosaicCard autonomy={metacognition.autonomy} />
			<CalibrationMosaicCard calibration={metacognition.calibration} />
			<BlindSpotsMosaicCard blindSpots={metacognition.blindSpots} onStartReview={onStartReview} />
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
	onClose,
	onRetry,
	activeTab = "all",
	embeddedHeader = false,
}: {
	summary: StudySummary | null;
	titles: ReadonlyMap<string, string>;
	range: StudyRangeKey;
	onRange: (key: StudyRangeKey) => void;
	state: StudyTimeState;
	onStartReview?: (targets: ReviewTarget[], title: string) => void;
	onClose?: () => void;
	onRetry?: () => void;
	activeTab?: "all" | "time" | "mastery";
	onTabChange?: (tab: "time" | "mastery") => void;
	embeddedHeader?: boolean;
}) {
	const idle = summary ? minutesLabel(summary.idleMinutes) : "N minutes";
	const explanation = `Counts time in a chat while its window is focused and you are typing, clicking, scrolling, moving the mouse, or dictating. Pauses after ${idle} without input.`;
	const hasMeta = hasMetacognitionData(summary);
	const showRangeControl = Boolean(summary && (summary.cards.totalMs > 0 || hasMeta));

	let content: React.ReactNode;
	if (state === "error") {
		content = (
			<div className="flex items-center gap-3 text-sm text-muted-foreground">
				<span>Could not load study time.</span>
				{onRetry && (
					<button
						type="button"
						onClick={onRetry}
						className="cursor-pointer rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
					>
						Retry
					</button>
				)}
			</div>
		);
	} else if (!summary) {
		content = <p className="text-sm text-muted-foreground">Loading…</p>;
	} else if (summary.cards.totalMs === 0) {
		content = (
			<div className={cn("flex flex-col gap-5 transition-opacity", state === "loading" && "opacity-50")}>
				<div className="lh-surface-subtle rounded-xl border border-border p-6">
					<p data-testid="study-empty" className="text-sm text-muted-foreground">
						No study time yet. Time spent in a chat appears here after you leave the chat, switch windows, or go {idle} without input.
					</p>
				</div>
				{hasMeta && summary.metacognition && (
					<MetacognitionTrio metacognition={summary.metacognition} onStartReview={onStartReview} />
				)}
			</div>
		);
	} else {
		const perChat = groupPerChat(summary.range.perChat, titles);
		const maxChat = Math.max(0, ...perChat.map((c) => c.ms));
		const totalRangeMs = perChat.reduce((acc, c) => acc + c.ms, 0);
		const hours = summary.range.hours;
		const maxHour = Math.max(0, ...hours);
		const peakIdx = maxHour > 0 ? hours.indexOf(maxHour) : -1;
		const activeDays = summary.grid.days.filter((d) => d.ms > 0).length;

		const showTime = activeTab === "all" || activeTab === "time";
		const showMastery = activeTab === "all" || activeTab === "mastery";
		const metacognition = summary.metacognition;

		const top4 = perChat.slice(0, 4);
		const overflowChats = perChat.slice(4);
		const overflowMs = overflowChats.reduce((acc, c) => acc + c.ms, 0);
		const pct = (ms: number) => (totalRangeMs > 0 ? Math.round((ms / totalRangeMs) * 100) : 0);
		const segmentColor = (index: number): string => {
			if (index === 0) return "bg-primary";
			if (index === 1) return "bg-primary/65";
			if (index === 2) return "bg-primary/40";
			return "bg-muted-foreground/45";
		};

		const timeByChatCard = (
			<section className="lh-surface-subtle flex min-w-0 flex-col rounded-xl border border-border p-5">
				<div className="flex items-baseline justify-between gap-2">
					<div>
						<h3 className="text-sm font-semibold text-foreground">Time by chat</h3>
						<p className="mt-0.5 text-xs text-muted-foreground">Proportional share across sessions</p>
					</div>
					{totalRangeMs > 0 && (
						<span className="font-mono text-xs tabular-nums text-muted-foreground">
							{formatStudyDuration(totalRangeMs)}
						</span>
					)}
				</div>

				{perChat.length === 0 ? (
					<p className="mt-4 text-sm text-muted-foreground">No study time in this period.</p>
				) : (
					<div data-testid="study-per-chat" className="mt-4 flex flex-1 flex-col gap-3.5">
						{totalRangeMs > 0 && (
							<div
								data-testid="study-per-chat-distribution"
								className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted"
								role="img"
								aria-label={perChat.map((c) => `${c.label}: ${formatStudyDuration(c.ms)} (${pct(c.ms)}%)`).join(", ")}
							>
								{top4.map((c, index) =>
									c.ms > 0 ? (
										<div
											key={c.key}
											data-testid="study-per-chat-segment"
											title={`${c.label} · ${formatStudyDuration(c.ms)} (${pct(c.ms)}%)`}
											className={cn("h-full", segmentColor(index))}
											style={{ width: `${(c.ms / totalRangeMs) * 100}%` }}
										/>
									) : null,
								)}
								{overflowMs > 0 && (
									<div
										data-testid="study-per-chat-segment"
										title={`${overflowChats.length} other ${overflowChats.length === 1 ? "chat" : "chats"} · ${formatStudyDuration(overflowMs)} (${pct(overflowMs)}%)`}
										className="h-full bg-muted-foreground/25"
										style={{ width: `${(overflowMs / totalRangeMs) * 100}%` }}
									/>
								)}
							</div>
						)}

						<div className="flex flex-col gap-2.5">
							{top4.map((c, index) => {
								const shareWidth = maxChat > 0 ? (c.ms / maxChat) * 100 : 0;
								return (
									<div key={c.key} data-testid="study-per-chat-row" className="flex flex-col gap-1">
										<div className="flex items-baseline justify-between gap-3 text-xs">
											<span className="flex min-w-0 items-center gap-2">
												<span className={cn("size-2 shrink-0 rounded-full", segmentColor(index))} aria-hidden="true" />
												<span className="truncate font-medium text-foreground" title={c.label}>
													{c.label}
												</span>
											</span>
											<span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
												{formatStudyDuration(c.ms)} · {pct(c.ms)}%
											</span>
										</div>
										<div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
											<div
												className={cn("h-full rounded-full", segmentColor(index))}
												style={{ width: `${shareWidth}%` }}
											/>
										</div>
									</div>
								);
							})}
						</div>

						{overflowChats.length > 0 && (
							<div className="divide-y divide-border/60 border-t border-border/60 pt-2">
								{overflowChats.map((c) => (
									<div key={c.key} className="flex items-center justify-between gap-3 py-1.5 text-xs">
										<span className="truncate text-foreground" title={c.label}>{c.label}</span>
										<span className="shrink-0 font-mono tabular-nums text-muted-foreground">
											{formatStudyDuration(c.ms)} · {pct(c.ms)}%
										</span>
									</div>
								))}
							</div>
						)}
					</div>
				)}
			</section>
		);

		content = (
			<div className={cn("flex flex-col gap-4 transition-opacity", state === "loading" && "opacity-50")}>
				{/* Row 1: Focus + Autonomy (compact donut) + High-confidence misses */}
				{showTime && (
					<div
						className={cn(
							"grid grid-cols-1 gap-4",
							showMastery && metacognition
								? "lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.95fr)]"
								: "lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]",
						)}
					>
						<section className="lh-surface-subtle flex flex-col justify-between gap-4 rounded-xl border border-border p-5">
							<div className="flex items-start justify-between gap-4">
								<div data-testid="study-card-total">
									<div className="text-xs text-muted-foreground">Total focus</div>
									<div className="mt-1 font-mono text-4xl font-semibold tracking-tight tabular-nums text-foreground">
										{formatStudyDuration(summary.cards.totalMs)}
									</div>
									<div className="mt-1 font-mono text-[11px] tabular-nums text-muted-foreground">
										{activeDays} {activeDays === 1 ? "active day" : "active days"} · 52 weeks
									</div>
								</div>

								<div className="flex shrink-0 gap-4 text-right">
									<div data-testid="study-card-today">
										<div className="text-[11px] text-muted-foreground">Today</div>
										<div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-foreground">
											{formatStudyDuration(summary.cards.todayMs)}
										</div>
									</div>
									<div data-testid="study-card-this-week">
										<div className="text-[11px] text-muted-foreground">This week</div>
										<div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-foreground">
											{formatStudyDuration(summary.cards.weekMs)}
										</div>
									</div>
								</div>
							</div>

							{/* 24h Stepped Skyline */}
							<div className="border-t border-border/60 pt-3">
								<div className="mb-2 flex items-baseline justify-between gap-2 text-xs">
									<span className="font-medium text-foreground">24h skyline</span>
									{peakIdx >= 0 && (
										<span className="font-mono text-[11px] tabular-nums text-muted-foreground">
											Peak {String(peakIdx).padStart(2, "0")}:00 · {formatStudyDuration(maxHour)}
										</span>
									)}
								</div>
								{maxHour === 0 ? (
									<p className="py-4 text-xs text-muted-foreground">No study time in this period.</p>
								) : (
									<div data-testid="study-hours">
										<div className="flex h-16 items-end gap-[3px]">
											{hours.map((ms, h) => (
												<div
													key={h}
													data-testid="study-hour-bar"
													title={`${formatHourSpan(h)} · ${formatStudyDuration(ms)}`}
													className={cn(
														"min-w-0 flex-1 rounded-t-xs",
														h === peakIdx ? "bg-primary" : ms > 0 ? "bg-primary/50" : "bg-muted",
													)}
													style={{ height: `${Math.max(5, Math.round((ms / maxHour) * 100))}%` }}
												/>
											))}
										</div>
										<div className="mt-1.5 flex justify-between font-mono text-[10px] text-muted-foreground">
											<span>00:00</span>
											<span>06:00</span>
											<span>12:00</span>
											<span>18:00</span>
											<span>23:00</span>
										</div>
									</div>
								)}
							</div>
						</section>

						{showMastery && metacognition ? (
							<>
								<AutonomyMosaicCard autonomy={metacognition.autonomy} />
								<BlindSpotsMosaicCard blindSpots={metacognition.blindSpots} onStartReview={onStartReview} />
							</>
						) : (
							timeByChatCard
						)}
					</div>
				)}

				{/* Row 2: Wide Time by chat & Calibration */}
				{showMastery && metacognition && (
					showTime ? (
						<div data-testid="study-metacognition" className="grid grid-cols-1 gap-4 lg:grid-cols-2">
							{timeByChatCard}
							<CalibrationMosaicCard calibration={metacognition.calibration} />
						</div>
					) : (
						<MetacognitionTrio metacognition={metacognition} onStartReview={onStartReview} />
					)
				)}

				{/* Full-Width 52-Week Mosaic */}
				{showTime && (
					<section className="lh-surface-subtle min-w-0 rounded-xl border border-border p-5">
						<div className="mb-3 flex flex-wrap items-center justify-between gap-2">
							<div className="flex items-baseline gap-2.5">
								<h3 className="text-sm font-semibold text-foreground">Last 52 weeks</h3>
								<span className="font-mono text-xs tabular-nums text-muted-foreground">
									{activeDays} {activeDays === 1 ? "active day" : "active days"}
								</span>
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
				<header className="flex flex-wrap items-center justify-between gap-3">
					<h2 className="font-title text-2xl font-medium tracking-tight text-foreground">Study time</h2>
					<div className="flex items-center gap-2.5">
						{showRangeControl && <RangeSwitch range={range} onRange={onRange} />}
						{onClose && (
							<button
								type="button"
								data-testid="study-time-close"
								onClick={onClose}
								aria-label="Close study time"
								className="lh-no-drag flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<XIcon className="size-4" />
							</button>
						)}
					</div>
				</header>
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
	const closeButtonRef = useRef<HTMLButtonElement>(null);
	const returnFocusRef = useRef<HTMLElement | null>(null);
	const abortRef = useRef<AbortController | null>(null);

	const fetchSummary = useCallback(async (key: StudyRangeKey, signal?: AbortSignal): Promise<StudySummary> => {
		const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
		const res = await fetch(`/api/study?tz=${encodeURIComponent(tz)}&range=${key}`, { cache: "no-store", signal });
		if (!res.ok) throw new Error(`study ${res.status}`);
		return (await res.json()) as StudySummary;
	}, []);

	const loadAll = useCallback((key: StudyRangeKey) => {
		abortRef.current?.abort();
		const controller = new AbortController();
		abortRef.current = controller;
		setState("loading");
		Promise.all([
			fetch("/api/chats", { signal: controller.signal }).then(async (res) => {
				if (!res.ok) throw new Error(`chats ${res.status}`);
				return (await res.json()) as { chats: ChatSummary[] };
			}),
			fetch("/api/teach-back", { signal: controller.signal })
				.then(async (res) => (res.ok ? ((await res.json()) as { teachBacks?: { id: string; scopeLabel?: string }[] }) : { teachBacks: [] }))
				.catch(() => ({ teachBacks: [] as { id: string; scopeLabel?: string }[] })),
			fetchSummary(key, controller.signal),
		])
			.then(([chats, tbData, next]) => {
				if (controller.signal.aborted || rangeRef.current !== key) return;
				const nextTitles = new Map<string, string>(chats.chats.map((c) => [c.id, c.title]));
				for (const tb of tbData.teachBacks ?? []) {
					if (!nextTitles.has(tb.id)) {
						nextTitles.set(tb.id, tb.scopeLabel ? `Explain back: ${tb.scopeLabel}` : "Explain back session");
					}
				}
				setTitles(nextTitles);
				setSummary(next);
				setState("ready");
			})
			.catch(() => {
				if (!controller.signal.aborted && rangeRef.current === key) setState("error");
			});
	}, [fetchSummary]);

	useEffect(() => {
		if (!open) return;
		returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		rangeRef.current = "week";
		setRange("week");
		setSummary(null);
		loadAll("week");
		const rafId = window.requestAnimationFrame(() => closeButtonRef.current?.focus());
		return () => {
			window.cancelAnimationFrame(rafId);
			abortRef.current?.abort();
			abortRef.current = null;
			returnFocusRef.current?.focus();
			returnFocusRef.current = null;
		};
	}, [open, loadAll]);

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
		abortRef.current?.abort();
		const controller = new AbortController();
		abortRef.current = controller;
		rangeRef.current = key;
		setRange(key);
		setState("loading");
		fetchSummary(key, controller.signal)
			.then((next) => {
				if (controller.signal.aborted || rangeRef.current !== key) return;
				setSummary(next);
				setState("ready");
			})
			.catch(() => {
				if (!controller.signal.aborted && rangeRef.current === key) setState("error");
			});
	};

	const onRetry = () => {
		if (summary) {
			onRange(rangeRef.current);
		} else {
			loadAll(rangeRef.current);
		}
	};

	const showRangeControl = Boolean(summary && (summary.cards.totalMs > 0 || hasMetacognitionData(summary)));

	return (
		<div
			role="dialog"
			aria-modal="false"
			aria-label="Study time"
			data-testid="study-time-overlay"
			className="absolute inset-0 z-40 flex flex-col bg-background"
		>
			<div className="shrink-0">
				<TopBar>
					<h2 className="lh-no-drag pl-3 font-title text-lg font-medium text-foreground lg:pl-7">Study time</h2>
					<span className="min-w-0 flex-1" />
					<div className="flex items-center gap-2.5 pr-3 lg:pr-7">
						{showRangeControl && <RangeSwitch range={range} onRange={onRange} />}
						<button
							ref={closeButtonRef}
							type="button"
							data-testid="study-time-close"
							onClick={onClose}
							aria-label="Close study time"
							className="lh-no-drag flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-border lh-surface-subtle text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						>
							<XIcon className="size-4" />
						</button>
					</div>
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
					onRetry={onRetry}
					embeddedHeader
				/>
			</div>
		</div>
	);
}
