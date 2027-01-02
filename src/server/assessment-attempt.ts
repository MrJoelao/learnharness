import type { StudyInterval } from "../core/contracts/study.ts";
import { stores } from "./stores.ts";

export function createAssessmentAttemptRunner<T>() {
	const attempts = new Map<string, {
		controller: AbortController;
		promise: Promise<T>;
		callers: number;
	}>();

	return async function run(id: string, signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
		signal?.throwIfAborted();
		let attempt = attempts.get(id);
		while (attempt?.controller.signal.aborted) {
			await attempt.promise.catch(() => undefined);
			signal?.throwIfAborted();
			attempt = attempts.get(id);
		}
		if (!attempt) {
			const controller = new AbortController();
			const promise = Promise.resolve().then(() => {
				controller.signal.throwIfAborted();
				return work(controller.signal);
			}).finally(() => attempts.delete(id));
			attempt = { controller, promise, callers: 0 };
			attempts.set(id, attempt);
		}

		const joined = attempt;
		joined.callers++;
		const leave = () => {
			joined.callers--;
			if (joined.callers === 0 && attempts.get(id) === joined) joined.controller.abort();
		};
		signal?.addEventListener("abort", leave, { once: true });
		try {
			const result = await joined.promise;
			signal?.throwIfAborted();
			return result;
		} finally {
			signal?.removeEventListener("abort", leave);
			if (!signal?.aborted) leave();
		}
	};
}

export function recordAssessmentStudyInterval(chatId: string, startedAt: string, end: string, elapsedSeconds: number): void {
	if (elapsedSeconds <= 0) return;
	const endMs = Date.parse(end);
	const startedMs = Date.parse(startedAt);
	const elapsedStart = endMs - elapsedSeconds * 1000;
	const startMs = Number.isFinite(startedMs) ? Math.max(startedMs, elapsedStart) : elapsedStart;
	if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs >= endMs) return;

	const interval: StudyInterval = { v: 1, chatId, start: new Date(startMs).toISOString(), end, endReason: "stop" };
	const exists = stores.studyStore.readIntervals().some((item) =>
		item.chatId === chatId && item.start === interval.start && item.end === end && item.endReason === interval.endReason,
	);
	if (!exists) stores.studyStore.appendIntervals([interval]);
}
