/**
 * Inline widgets — the spec boundary and the widget identity. Pure and shared
 * by server and client (record shapes: contracts/chat.ts).
 */
import { z } from "zod";
import type { WidgetId } from "./contracts/chat.ts";

/** Size and count limits, enforced where data enters (UTF-8 bytes). */
export const MAX_WIDGET_SPEC_BYTES = 16 * 1024;
export const MAX_WIDGET_HTML_BYTES = 512 * 1024;
/** Longest error string stored or sent to the builder. */
export const MAX_WIDGET_ERROR_LENGTH = 2000;
/** Widget fences built per assistant message; later ones fail. */
export const MAX_WIDGETS_PER_MESSAGE = 6;
/** Learner retries per widget. */
export const MAX_WIDGET_RETRIES = 5;

// The sandbox runs arbitrary local scripts by design. Limit resource sources
// without constraining how a self-contained widget computes or draws.
const WIDGET_CONTENT_POLICY = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; style-src 'unsafe-inline' data: blob:; img-src data: blob:; font-src data: blob:; media-src data: blob:; worker-src blob:; connect-src data: blob:; base-uri 'none'; form-action 'none'">`;

/** Place the self-contained document's policy before generated resources,
 * preserving standards mode and the explicit head in ordinary documents. */
export function withWidgetContentPolicy(html: string): string {
	const leadingHead = /^(?:\s|<!--(?:(?!-->)[\s\S])*-->)*(?:<!doctype\s+html\s*>\s*)?(?:<html(?:\s(?:"[^"]*"|'[^']*'|[^"'>])*)?>\s*)?<head(?:\s(?:"[^"]*"|'[^']*'|[^"'>])*)?>/i;
	const doctype = /^(?:\s|<!--(?:(?!-->)[\s\S])*-->)*<!doctype\s+html\s*>/i;
	const prefix = leadingHead.exec(html)?.[0] ?? doctype.exec(html)?.[0] ?? "";
	return prefix + WIDGET_CONTENT_POLICY + html.slice(prefix.length);
}

export function utf8Bytes(text: string): number {
	return new TextEncoder().encode(text).length;
}

/** The JSON inside a ```widget-spec fence. Unknown keys are dropped. */
const widgetSpecSchema = z.object({
	title: z.string().trim().min(1),
	description: z.string().trim().min(1),
	type: z.enum(["graph_stepper", "diagram", "chart", "simulation", "other"]).optional(),
	steps: z.array(z.object({ title: z.string(), state: z.unknown().optional() })).optional(),
	controls: z.array(z.string()).optional(),
	interactions: z.array(z.string()).optional(),
	/** Set only by `widget_check`: the widget is an exercise answered by interacting with it. What its `answer()` must report. */
	answerFormat: z.string().trim().min(1).optional(),
});

export type WidgetSpec = z.infer<typeof widgetSpecSchema>;

export type WidgetSpecResult = { ok: true; spec: WidgetSpec } | { ok: false; error: string };

export function parseWidgetSpec(text: string): WidgetSpecResult {
	if (utf8Bytes(text) > MAX_WIDGET_SPEC_BYTES) return { ok: false, error: `Widget spec is larger than ${MAX_WIDGET_SPEC_BYTES / 1024} KB` };
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch (error) {
		return { ok: false, error: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}` };
	}
	const parsed = widgetSpecSchema.safeParse(json);
	if (parsed.success) return { ok: true, spec: parsed.data };
	const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "spec"}: ${issue.message}`);
	return { ok: false, error: `Invalid widget spec: ${issues.join("; ")}` };
}

export function isWidgetId(value: string): value is WidgetId {
	return /^[a-f0-9]{64}$/.test(value);
}

const widgetIdentity = {
	id: z.custom<WidgetId>(value => typeof value === "string" && isWidgetId(value)),
	specText: z.string(),
	retries: z.number().optional(),
};

const widgetPreviewSchema = z.object({ html: z.string(), builtAt: z.string() });
export type WidgetPreview = z.infer<typeof widgetPreviewSchema>;

/** The widget endpoint can include a live preview alongside the stored build state. */
export const widgetViewRecordSchema = z.discriminatedUnion("status", [
	z.object({ ...widgetIdentity, status: z.literal("building"), attempt: z.number(), startedAt: z.string(), preview: widgetPreviewSchema.optional() }),
	z.object({ ...widgetIdentity, status: z.literal("ready"), html: z.string(), builtAt: z.string(), repairs: z.number() }),
	z.object({ ...widgetIdentity, status: z.literal("failed"), error: z.string(), kind: z.enum(["invalid_spec", "build", "runtime"]), failedAt: z.string() }),
]);
export type WidgetViewRecord = z.infer<typeof widgetViewRecordSchema>;

/** Stable identity of one widget fence, equal on server and client, during
 * the stream and after persist. `messageTimestamp` is the assistant message's
 * pi `timestamp`: streaming messages have no record id yet (persistTurn stamps
 * it later). `index` is the message-wide ordinal of messageWidgetFences.
 * Needs WebCrypto (Node, or a browser secure context such as localhost). */
export async function widgetId(source: { chatId: string; messageTimestamp: number; index: number; specText: string }): Promise<WidgetId> {
	return sha256Id([source.chatId, source.messageTimestamp, source.index, source.specText.trim()].join("\u0000"));
}

/** The identity of the widget a `widget_check` call carries: source-derived
 * from the call alone (docs/tool-content-recovery.md), so it is the same on
 * server and client, live and replayed, and a retry never changes it. */
export function widgetCheckId(source: { chatId: string; toolCallId: string }): Promise<WidgetId> {
	return sha256Id(["widget_check", source.chatId, source.toolCallId].join("\u0000"));
}

/** The spec text a `widget_check` call builds from: its widget plus the answer format. */
export function widgetCheckSpecText(input: { widget: object; answerFormat: string }): string {
	return JSON.stringify({ ...input.widget, answerFormat: input.answerFormat });
}

async function sha256Id(input: string): Promise<WidgetId> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
	const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
	if (!isWidgetId(hex)) throw new Error("SHA-256 produced an unexpected digest");
	return hex;
}
