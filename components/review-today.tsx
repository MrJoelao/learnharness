"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRightIcon, DumbbellIcon } from "lucide-react";
import type { CourseReviewCount, ReviewQueueSummary } from "@/src/core";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { SessionStarter } from "@/components/start-session";

export type ReviewTarget = {
	id: string;
	name: string;
	statement: string;
	retestKind?: "hypercorrection";
};

const REVIEW_SSE_DEBOUNCE_MS = 300;

export function useReviewQueue(courseId?: string, initialQueue: ReviewQueueSummary | null = null) {
	const [queue, setQueue] = useState<ReviewQueueSummary | null>(initialQueue);
	const abortRef = useRef<AbortController | null>(null);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const refresh = useCallback(() => {
		abortRef.current?.abort();
		const controller = new AbortController();
		abortRef.current = controller;
		const params = new URLSearchParams();
		if (courseId) params.set("courseId", courseId);
		const url = params.toString() ? `/api/review?${params}` : "/api/review";
		fetch(url, { signal: controller.signal })
			.then((res) => (res.ok ? (res.json() as Promise<{ queue: ReviewQueueSummary }>) : null))
			.then((data) => {
				if (!controller.signal.aborted && data?.queue) setQueue(data.queue);
			})
			.catch(() => {});
	}, [courseId]);

	const scheduleRefresh = useCallback(() => {
		if (timerRef.current) clearTimeout(timerRef.current);
		timerRef.current = setTimeout(() => {
			timerRef.current = null;
			refresh();
		}, REVIEW_SSE_DEBOUNCE_MS);
	}, [refresh]);

	useEffect(() => {
		refresh();
		return () => {
			if (timerRef.current) clearTimeout(timerRef.current);
			abortRef.current?.abort();
		};
	}, [refresh]);

	useServerEvent("memory-changed", scheduleRefresh);
	useServerEvent("topics-changed", scheduleRefresh);
	useServerEvent("chats-changed", scheduleRefresh);
	useServerResync(scheduleRefresh);

	return { queue, refresh };
}

export function useCourseReviewCounts(): ReadonlyMap<string, CourseReviewCount> {
	const [counts, setCounts] = useState<ReadonlyMap<string, CourseReviewCount>>(() => new Map());
	const abortRef = useRef<AbortController | null>(null);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const refresh = useCallback(() => {
		abortRef.current?.abort();
		const controller = new AbortController();
		abortRef.current = controller;
		fetch("/api/review?includeCourses=true", { signal: controller.signal })
			.then((res) => (res.ok ? (res.json() as Promise<{ courses?: CourseReviewCount[] }>) : null))
			.then((data) => {
				if (controller.signal.aborted || !data?.courses) return;
				const next = new Map<string, CourseReviewCount>();
				for (const item of data.courses) {
					if (item.totalDue > 0) next.set(item.courseId, item);
				}
				setCounts(next);
			})
			.catch(() => {});
	}, []);

	const scheduleRefresh = useCallback(() => {
		if (timerRef.current) clearTimeout(timerRef.current);
		timerRef.current = setTimeout(() => {
			timerRef.current = null;
			refresh();
		}, REVIEW_SSE_DEBOUNCE_MS);
	}, [refresh]);

	useEffect(() => {
		refresh();
		return () => {
			if (timerRef.current) clearTimeout(timerRef.current);
			abortRef.current?.abort();
		};
	}, [refresh]);

	useServerEvent("memory-changed", scheduleRefresh);
	useServerEvent("chat-organization-changed", scheduleRefresh);
	useServerEvent("chats-changed", scheduleRefresh);
	useServerResync(scheduleRefresh);

	return counts;
}

function dueSummaryText(queue: ReviewQueueSummary): string {
	const countLabel = queue.totalDue === 1 ? "1 concept due" : `${queue.totalDue} concepts due`;
	if (queue.totalDue > queue.batch.length) {
		return `${countLabel} · next ${queue.batch.length}`;
	}
	return countLabel;
}

export function ReviewTodayPill({
	onStartReview,
	disabled = false,
}: {
	onStartReview: (targets: ReviewTarget[], title: string) => void;
	disabled?: boolean;
}) {
	const { queue } = useReviewQueue();
	if (!queue || queue.totalDue === 0 || queue.batch.length === 0) return null;

	const indicatorColor = queue.fragileCount > 0 ? "var(--lh-error)" : "var(--lh-warning)";

	return (
		<button
			type="button"
			data-testid="review-today-btn"
			disabled={disabled}
			title={dueSummaryText(queue)}
			onClick={() => {
				const targets = queue.batch.map((item) => ({
					id: item.id,
					name: item.name,
					statement: item.statement,
					...(item.hypercorrectionRetest ? { retestKind: "hypercorrection" as const } : {}),
				}));
				onStartReview(targets, "Review today: interleaved practice on due concepts");
			}}
			className="lh-pill flex shrink-0 cursor-pointer items-center gap-2 border border-border bg-card font-ui text-xs text-foreground transition-colors hover:bg-accent disabled:opacity-50"
		>
			<span
				aria-hidden="true"
				className="inline-block size-2 shrink-0 rounded-full"
				style={{ backgroundColor: indicatorColor }}
			/>
			<span className="font-medium">Review</span>
			<span className="font-mono tabular-nums text-muted-foreground">
				{queue.totalDue} due
			</span>
		</button>
	);
}

export function ReviewTodayBanner({
	onStartReview,
	disabled = false,
}: {
	onStartReview: (targets: ReviewTarget[], title: string) => void;
	disabled?: boolean;
}) {
	const { queue } = useReviewQueue();
	if (!queue || queue.totalDue === 0 || queue.batch.length === 0) return null;

	const indicatorColor = queue.fragileCount > 0 ? "var(--lh-error)" : "var(--lh-warning)";

	return (
		<div className="mb-2 flex items-center justify-between gap-3 rounded-lg border border-border lh-surface-floating px-3 py-2 text-xs">
			<div className="flex min-w-0 items-center gap-2">
				<span
					aria-hidden="true"
					className="inline-block size-2 shrink-0 rounded-full"
					style={{ backgroundColor: indicatorColor }}
				/>
				<span className="font-medium text-foreground">Review today</span>
				<span className="truncate font-mono tabular-nums text-muted-foreground">
					{dueSummaryText(queue)}
				</span>
			</div>
			<button
				type="button"
				data-testid="review-today-btn"
				disabled={disabled}
				onClick={() => {
					const targets = queue.batch.map((item) => ({
						id: item.id,
						name: item.name,
						statement: item.statement,
						...(item.hypercorrectionRetest ? { retestKind: "hypercorrection" as const } : {}),
					}));
					onStartReview(targets, "Review today: interleaved practice on due concepts");
				}}
				className="flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50 cursor-pointer"
			>
				<DumbbellIcon className="size-3.5" aria-hidden="true" />
				<span>Start practice</span>
				<ArrowRightIcon className="size-3" aria-hidden="true" />
			</button>
		</div>
	);
}

export function CourseReviewBanner({
	courseId,
	courseName,
	onLaunched,
}: {
	courseId: string;
	courseName: string;
	onLaunched?: () => void;
}) {
	const router = useRouter();
	const { queue } = useReviewQueue(courseId);
	const starterRef = useRef(new SessionStarter());
	const [busy, setBusy] = useState(false);

	if (!queue || queue.totalDue === 0 || queue.batch.length === 0) return null;

	const indicatorColor = queue.fragileCount > 0 ? "var(--lh-error)" : "var(--lh-warning)";

	const launch = async () => {
		if (busy) return;
		setBusy(true);
		try {
			const targets = queue.batch.map((item) => ({
				id: item.id,
				name: item.name,
				statement: item.statement,
			}));
			const targetUrl = await starterRef.current.start(
				{
					title: `Review today (${courseName}): practice due concepts`,
					kind: "practice",
					folderId: courseId,
					graphContext: { propositions: targets },
				},
				fetch,
			);
			onLaunched?.();
			router.push(targetUrl);
		} catch {
			setBusy(false);
		}
	};

	return (
		<div
			data-testid="course-review-banner"
			className="flex items-center justify-between gap-3 rounded-lg border border-border lh-surface-subtle px-3 py-2 text-xs"
		>
			<div className="flex min-w-0 items-center gap-2">
				<span
					aria-hidden="true"
					className="inline-block size-2 shrink-0 rounded-full"
					style={{ backgroundColor: indicatorColor }}
				/>
				<span className="font-medium text-foreground">Review today</span>
				<span className="truncate font-mono tabular-nums text-muted-foreground">
					{dueSummaryText(queue)}
				</span>
			</div>
			<button
				type="button"
				data-testid="course-review-today-btn"
				disabled={busy}
				onClick={() => void launch()}
				className="flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50 cursor-pointer"
			>
				<DumbbellIcon className="size-3.5" aria-hidden="true" />
				<span>{busy ? "Starting…" : "Practice"}</span>
			</button>
		</div>
	);
}
