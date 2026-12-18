/**
 * The answer a widget reports to its host (`widget-answer` bridge message)
 * and how a `widget_check` answer is graded. Pure: the iframe is untrusted,
 * so every message is validated here before it becomes the learner's answer.
 */
import type { JsonValue } from "./plugin-questions.ts";
import { utf8Bytes } from "./widgets.ts";

export const MAX_WIDGET_ANSWER_BYTES = 16 * 1024;
export const MAX_WIDGET_ANSWER_SUMMARY = 300;
export const MAX_WIDGET_ANSWER_ARRAY = 200;
export const MAX_WIDGET_ANSWER_DEPTH = 8;


/** What the widget currently holds as its answer; `summary` is what the learner reads. */
export interface WidgetAnswer {
	value: JsonValue;
	summary: string;
}

/** A value a widget may report or a check may expect, within the answer limits. */
export const isJsonValue = (value: unknown): value is JsonValue => isJson(value, 0) && utf8Bytes(JSON.stringify(value)) <= MAX_WIDGET_ANSWER_BYTES;

function isJson(value: unknown, depth: number): value is JsonValue {
	if (value === null || typeof value === "boolean" || typeof value === "string") return true;
	if (typeof value === "number") return Number.isFinite(value);
	if (typeof value !== "object" || depth >= MAX_WIDGET_ANSWER_DEPTH) return false;
	if (Array.isArray(value)) return value.length <= MAX_WIDGET_ANSWER_ARRAY && Array.from(value).every((item) => isJson(item, depth + 1));
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) return false;
	return Object.values(value).every((item) => isJson(item, depth + 1));
}

/**
 * Fold one posted message into the widget's current answer. A `widget-answer`
 * with a null value means "not ready" and clears it, and so does an invalid one
 * (non-JSON, too large or deep, a bad summary): the widget shows an answer the
 * host cannot send, so none is sendable. Other message types are ignored.
 */
export function reduceWidgetAnswer(state: WidgetAnswer | null, data: unknown): WidgetAnswer | null {
	if (typeof data !== "object" || data === null) return state;
	const message = data as { type?: unknown; value?: unknown; summary?: unknown };
	if (message.type !== "widget-answer") return state;
	const summary = message.summary ?? "";
	if (typeof summary !== "string" || summary.length > MAX_WIDGET_ANSWER_SUMMARY) return null;
	if (!isJsonValue(message.value)) return null;
	if (message.value === null) return null;
	return { value: message.value, summary };
}

/** The submitted value as compact JSON, cut to `max` characters, so a summary that says nothing does not lose the answer. */
export function widgetValueText(value: JsonValue, max = 500): string {
	const text = JSON.stringify(value);
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Deep equality of two JSON values; object key order does not matter. */
export function jsonEqual(a: JsonValue, b: JsonValue): boolean {
	if (a === b) return true;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => jsonEqual(item, b[i]!));
	}
	const keys = Object.keys(a);
	return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && jsonEqual(a[key]!, b[key]!));
}
