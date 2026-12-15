"use client";

/** One widget's record as the server knows it: read on mount, kept current
 *  while it is being built, and the learner's retry and repair. */

import { useCallback, useEffect, useRef, useState } from "react";
import { useNotifyHub, useOptionalServerEvent } from "@/components/server-events";
import { afterFailedRead, isTransient, previewOf, widgetRequest, widgetUrl, withoutPreview, type WidgetLoad } from "@/components/widgets/widget-load";
import { MAX_WIDGET_ERROR_LENGTH, widgetId, type WidgetFence, type WidgetId, type WidgetRecord, type WidgetViewRecord } from "@/src/core";

/** The chat page's widget records, seeded from the chat record and kept
 *  current by each widget (a remount reads the latest one, no refetch). */
export interface ChatWidgets {
	chatId: string;
	records: Map<string, WidgetRecord>;
}

const PREVIEW_RECONCILE_MS = 5_000;
const PREVIEW_RETRY_MS = 500;

/** The widget's id once its fence is closed, or why it has none. */
export function useWidgetId({ chatId, messageTimestamp, index, fence }: {
	chatId: string;
	messageTimestamp: number;
	index: number;
	fence: WidgetFence;
}): { id: WidgetId | null; error?: string } {
	const [identity, setIdentity] = useState<{ id: WidgetId | null; error?: string }>({ id: null });
	const { closed, specText } = fence;
	useEffect(() => {
		if (!closed) return;
		let live = true;
		widgetId({ chatId, messageTimestamp, index, specText }).then(
			(id) => { if (live) setIdentity({ id }); },
			(err: unknown) => { if (live) setIdentity({ id: null, error: err instanceof Error ? err.message : String(err) }); },
		);
		return () => { live = false; };
	}, [chatId, messageTimestamp, index, closed, specText]);
	return identity;
}

/** Reads again when the record may have moved on: the server said so, the
 *  event stream reconnected, or a preview or a failed read has aged. */
function useRefetch(chatId: string, id: WidgetId | null, load: WidgetLoad, refetch: (id: WidgetId, after?: number) => Promise<void>) {
	const hub = useNotifyHub();
	useOptionalServerEvent("widget-changed", (payload) => {
		if (id && payload.chatId === chatId && payload.widgetId === id) void refetch(id);
	});

	const unresolved = load.kind === "record" ? load.record.status === "building" : load.kind !== "error";
	useEffect(() => {
		if (!id || !unresolved || !hub) return;
		const off = hub.onResync(() => void refetch(id));
		return () => { off(); };
	}, [id, unresolved, hub, refetch]);

	const preview = previewOf(load);
	const retryRead = "retryRead" in load ? load.retryRead : undefined;
	useEffect(() => {
		if (!id || (!preview && retryRead === undefined)) return;
		const timer = window.setTimeout(() => void refetch(id, retryRead), retryRead === undefined ? PREVIEW_RECONCILE_MS : PREVIEW_RETRY_MS);
		return () => window.clearTimeout(timer);
	}, [id, preview, refetch, retryRead]);
}

export function useWidgetRecord({ chatId, records }: ChatWidgets, id: WidgetId | null, closedAtMount: boolean) {
	const [load, setLoad] = useState<WidgetLoad>({ kind: "pending" });
	/** Why the last retry/repair was refused; the record it left is still shown. */
	const [actionError, setActionError] = useState<string | null>(null);
	const [retriesExhausted, setRetriesExhausted] = useState(false);
	/** Builds the learner asked for here; each one starts from a clean card. */
	const [generation, setGeneration] = useState(0);
	/** Only the response to the latest request (read or action) applies. */
	const latestRequest = useRef(0);

	const accept = useCallback((record: WidgetViewRecord) => {
		records.set(record.id, withoutPreview(record));
		setActionError(null);
		setLoad({ kind: "record", record });
	}, [records]);

	/** `after`: only while that request is still the latest. */
	const refetch = useCallback(async (target: WidgetId, after?: number) => {
		if (after !== undefined && after !== latestRequest.current) return;
		const request = ++latestRequest.current;
		const result = await widgetRequest(widgetUrl(chatId, target), { signal: AbortSignal.timeout(PREVIEW_RECONCILE_MS) });
		if (request !== latestRequest.current) return;
		if (result.ok) return accept(result.record);
		const missing = result.status === 404 && closedAtMount;
		const retryRead = isTransient(result.status) ? request : undefined;
		setLoad((current) => afterFailedRead(current, missing, retryRead));
	}, [chatId, accept, closedAtMount]);

	useEffect(() => {
		if (!id) return;
		const known = records.get(id);
		if (known) setLoad({ kind: "record", record: known });
		// A building record may have finished since the page was loaded.
		if (!known || known.status === "building") void refetch(id);
	}, [id, records, refetch]);

	useRefetch(chatId, id, load, refetch);

	const act = async (action: "retry" | "repair", error?: string) => {
		if (!id) return;
		const previous = load.kind === "record" ? load.record : null;
		setActionError(null);
		setGeneration((current) => current + 1);
		if (previous) setLoad({ kind: "record", record: { id, specText: previous.specText, status: "building", attempt: 1, startedAt: new Date().toISOString() } });
		const request = ++latestRequest.current;
		const result = await widgetRequest(`${widgetUrl(chatId, id)}/${action}`, {
			method: "POST",
			...(error !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ error: error.slice(0, MAX_WIDGET_ERROR_LENGTH) }) } : {}),
		});
		// A newer read (the action's own widget-changed event) supersedes this.
		if (request !== latestRequest.current) return;
		if (result.ok) return accept(result.record);
		// A 429 from retry means the cap (a busy queue answers with a record).
		if (action === "retry" && result.status === 429) setRetriesExhausted(true);
		if (!previous) return setLoad({ kind: "error", error: result.error });
		setLoad({ kind: "record", record: previous });
		setActionError(result.error);
	};

	return { load, generation, actionError, retriesExhausted, act };
}
