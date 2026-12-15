/** What a widget's fence knows of its record, and the requests that tell it. */

import { widgetViewRecordSchema, type WidgetId, type WidgetViewRecord } from "@/src/core";

export type WidgetLoad =
	| { kind: "pending"; retryRead?: number }
	| { kind: "unknown" }
	| { kind: "record"; record: WidgetViewRecord; retryRead?: number }
	| { kind: "error"; error: string };

export async function widgetRequest(url: string, init?: RequestInit): Promise<{ ok: true; record: WidgetViewRecord } | { ok: false; status: number; error: string }> {
	try {
		const res = await fetch(url, { cache: "no-store", ...init });
		const body: unknown = await res.json().catch(() => null);
		init?.signal?.throwIfAborted();
		if (res.ok) {
			const parsed = widgetViewRecordSchema.safeParse(body);
			return parsed.success ? { ok: true, record: parsed.data } : { ok: false, status: res.status, error: "Invalid visualization response" };
		}
		const error = typeof body === "object" && body !== null && "error" in body && typeof body.error === "string" ? body.error : `Request failed (${res.status})`;
		return { ok: false, status: res.status, error };
	} catch (err) {
		return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) };
	}
}

export const widgetUrl = (chatId: string, id: WidgetId) => `/api/chats/${encodeURIComponent(chatId)}/widgets/${id}`;

/** No answer, or one that another read may improve on. */
export const isTransient = (status: number) => status === 0 || status === 408 || status === 429 || status >= 500;

/** The record without the preview of a build still running. */
export const withoutPreview = (record: WidgetViewRecord): WidgetViewRecord =>
	record.status === "building" && record.preview ? { ...record, preview: undefined } : record;

export const previewOf = (load: WidgetLoad) => load.kind === "record" && load.record.status === "building" ? load.record.preview : undefined;

/** What a failed read leaves on screen: a settled record stays, a build loses
 *  the preview nobody vouches for any more. `missing`: the server knows no
 *  such widget and is not about to. */
export function afterFailedRead(current: WidgetLoad, missing: boolean, retryRead: number | undefined): WidgetLoad {
	if (current.kind === "pending") return missing ? { kind: "unknown" } : { kind: "pending", retryRead };
	if (current.kind !== "record" || current.record.status !== "building") return current;
	if (current.record.preview && missing) return { kind: "unknown" };
	return { kind: "record", record: withoutPreview(current.record), retryRead };
}
