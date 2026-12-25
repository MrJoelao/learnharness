"use client";

export interface CoalescedChatRecordResponse {
	ok: boolean;
	status: number;
	text: string;
}

interface InFlightEntry {
	fetchFn: typeof fetch;
	promise: Promise<CoalescedChatRecordResponse>;
}

const inFlight = new Map<string, InFlightEntry>();

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
	if (!signal) return promise;
	if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(
			(val) => { signal.removeEventListener("abort", onAbort); resolve(val); },
			(err) => { signal.removeEventListener("abort", onAbort); reject(err); },
		);
	});
}

/** Shared in-flight coalescer for GET /api/chats/[id].
 *  Collapses simultaneous mount reads from SessionModel (useMountRead),
 *  ModelControl, and ExtractionCoverage into a single HTTP request without
 *  retaining stale state across sequential reads or mocked tests. */
export function fetchChatRecordCoalesced(chatId: string, signal?: AbortSignal): Promise<CoalescedChatRecordResponse> {
	const currentFetch = globalThis.fetch;
	const existing = inFlight.get(chatId);
	if (existing && existing.fetchFn === currentFetch) {
		return raceAbort(existing.promise, signal);
	}
	const url = `/api/chats/${encodeURIComponent(chatId)}`;
	const promise = currentFetch(url)
		.then(async (res): Promise<CoalescedChatRecordResponse> => ({
			ok: res.ok,
			status: res.status,
			text: await res.text(),
		}))
		.finally(() => {
			if (inFlight.get(chatId)?.promise === promise) {
				inFlight.delete(chatId);
			}
		});
	inFlight.set(chatId, { fetchFn: currentFetch, promise });
	return raceAbort(promise, signal);
}

export function _resetChatRecordFetchForTest(): void {
	inFlight.clear();
}
