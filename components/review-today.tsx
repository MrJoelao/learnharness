"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CourseReviewCount, ReviewQueueSummary } from "@/src/core";
import { useServerEvent, useServerResync } from "@/components/server-events";

export type ReviewTarget = {
	id: string;
	name: string;
	statement: string;
	retestKind?: "hypercorrection";
};

const REVIEW_SSE_DEBOUNCE_MS = 300;

export function useReviewQueue(courseId?: string, initialQueue: ReviewQueueSummary | null = null) {
	const [queueState, setQueueState] = useState<{ courseId: string | undefined; queue: ReviewQueueSummary | null }>(() => ({
		courseId,
		queue: initialQueue,
	}));
	const abortRef = useRef<AbortController | null>(null);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const initialQueueRef = useRef(initialQueue);
	initialQueueRef.current = initialQueue;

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
				if (!controller.signal.aborted && data?.queue) {
					setQueueState({ courseId, queue: data.queue });
				}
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
		if (initialQueueRef.current) {
			setQueueState({ courseId, queue: initialQueueRef.current });
		} else {
			refresh();
		}
		return () => {
			if (timerRef.current) clearTimeout(timerRef.current);
			abortRef.current?.abort();
		};
	}, [courseId, refresh]);

	useServerEvent("memory-changed", scheduleRefresh);
	useServerEvent("topics-changed", scheduleRefresh);
	useServerEvent("chats-changed", scheduleRefresh);
	useServerResync(scheduleRefresh);

	const queue = queueState.courseId === courseId ? queueState.queue : initialQueue;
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
