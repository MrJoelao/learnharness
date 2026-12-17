"use client";

/**
 * Inline widgets (plan D3/D5/D8/D10): a ```widget-spec fence in an assistant
 * message renders as the widget the server built from it. Identity is
 * widgetId(chatId, message timestamp, message-wide fence index, spec text);
 * the record arrives with the page (ChatWidgetsContext) or via
 * GET /api/chats/:id/widgets/:widgetId, refetched on `widget-changed`.
 *
 * The built HTML runs in a sandbox="allow-scripts" iframe (never
 * allow-same-origin) with the app theme resolved into fixed tokens and the
 * frame bridge (resize + runtime errors) injected by the host. Runtime
 * errors go to the builder ("Fix it" → repair), never to the chat.
 *
 * A widget being built arrives several times: after each script the builder
 * finishes, and once more if the review corrected it. The frame on screen
 * grows or is replaced underneath, so the learner's state survives.
 */

import { createContext, useEffect, useState, type ReactNode } from "react";
import { useWidgetId, useWidgetRecord, type ChatWidgets } from "@/components/widgets/use-widget-record";
import { WidgetCard, type WidgetCardState } from "@/components/widgets/widget-card";
import type { WidgetLoad } from "@/components/widgets/widget-load";
import { MAX_WIDGET_RETRIES, parseWidgetSegments, parseWidgetSpec, widgetFenceIndex, type WidgetFence, type WidgetSource } from "@/src/core";

export const ChatWidgetsContext = createContext<ChatWidgets | null>(null);

/** The assistant text part being rendered: its text and its widgetSource. */
export const WidgetSourceContext = createContext<(WidgetSource & { text: string }) | null>(null);

// ─── fence resolution + theme (pure) ─────────────────────────────────────────

/** The parsed widget fence a rendered code block is, found by the ordinal in
 *  its meta (numberWidgetFences), or null when the parser does not read it as
 *  one (the block then stays a plain code block). */
export function resolveWidgetFence(text: string, meta: string): WidgetFence | null {
	const index = widgetFenceIndex(meta);
	if (index === null) return null;
	const fences = parseWidgetSegments(text).filter((segment): segment is WidgetFence => segment.kind === "widget");
	return fences[index] ?? null;
}

/** App theme token → widget token (the builder's theme contract). */
const WIDGET_TOKENS: ReadonlyArray<readonly [widget: string, app: string]> = [
	["--bg", "--background"],
	["--surface", "--card"],
	["--text", "--foreground"],
	["--text-muted", "--muted-foreground"],
	["--accent", "--lh-accent"],
	["--border", "--border"],
	["--success", "--lh-success"],
	["--error", "--lh-error"],
	["--warning", "--lh-warning"],
	["--font-sans", "--font-prose"],
	["--font-mono", "--font-mono"],
];

/** The `:root{…}` rule injected into a widget, from resolved app values (the
 *  iframe cannot see the parent's variables). Characters that could end the
 *  declaration or the style element are dropped. */
export function widgetThemeCss(read: (property: string) => string): string {
	const clean = (value: string) => value.replace(/[<>{};]/g, "").trim();
	const declarations = WIDGET_TOKENS.map(([widget, app]) => `${widget}:${clean(read(app))}`);
	const scheme = clean(read("color-scheme"));
	if (scheme && scheme !== "normal") declarations.push(`color-scheme:${scheme}`);
	return `:root{${declarations.join(";")}}`;
}

function readWidgetThemeCss(): string {
	if (typeof document === "undefined") return widgetThemeCss(() => "");
	const style = getComputedStyle(document.documentElement);
	return widgetThemeCss((property) => style.getPropertyValue(property));
}

/** The live theme tokens. Appearance applies themes as inline custom
 *  properties/classes on <html> with no event, so watch those attributes;
 *  an unchanged result keeps the same string (no iframe reload). */
export function useWidgetThemeCss(): string {
	const [css, setCss] = useState(readWidgetThemeCss);
	useEffect(() => {
		const update = () => setCss(readWidgetThemeCss());
		const observer = new MutationObserver(update);
		observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class", "data-theme"] });
		const media = window.matchMedia("(prefers-color-scheme: dark)");
		media.addEventListener("change", update);
		update();
		return () => {
			observer.disconnect();
			media.removeEventListener("change", update);
		};
	}, []);
	return css;
}

/** The spec's title, also from a partial (streaming) spec. */
function specTitle(specText: string): string | undefined {
	const parsed = parseWidgetSpec(specText);
	if (parsed.ok) return parsed.spec.title;
	const raw = /"title"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(specText)?.[1];
	if (!raw) return undefined;
	try {
		const title: unknown = JSON.parse(raw);
		return typeof title === "string" && title.trim() ? title : undefined;
	} catch {
		return undefined;
	}
}

// ─── the live widget ─────────────────────────────────────────────────────────

/** What can be run of this widget: the finished document, or a build's preview. */
function revisionOf(load: WidgetLoad): { html: string } | undefined {
	if (load.kind !== "record") return undefined;
	const { record } = load;
	if (record.status === "ready") return record;
	return record.status === "building" ? record.preview : undefined;
}

/** The card a closed widget's record (or failure to read one) shows. */
export function loadedCardState(title: string | undefined, specText: string, load: WidgetLoad): WidgetCardState {
	if (load.kind === "error") return { kind: "failed", title, error: load.error, specText };
	const revision = revisionOf(load);
	const record = load.kind === "record" ? load.record : null;
	if (revision) return { kind: "ready", title: title ?? "Visualization", html: revision.html, verifying: record?.status === "building" };
	if (record?.status === "failed") return { kind: "failed", title, error: record.error, specText: record.specText, invalidSpec: record.kind === "invalid_spec" };
	return { kind: "building", title };
}

function cardState(fence: WidgetFence, load: WidgetLoad): WidgetCardState {
	const title = specTitle(fence.specText);
	return fence.closed ? loadedCardState(title, fence.specText, load) : { kind: "building", title };
}

/** One fence → its widget. `fence.index` is per-text; `fenceOffset` (from
 *  the view) makes it message-wide, the server's index. */
export function InlineWidget({ chat, source, fence, fallback }: {
	chat: ChatWidgets;
	source: WidgetSource;
	fence: WidgetFence;
	/** Rendered when the server knows no such widget: a 404 for a fence that
	 *  was already closed when this mounted. */
	fallback: ReactNode;
}) {
	const themeCss = useWidgetThemeCss();
	// A fence that closes while mounted is still being picked up by the server.
	const [closedAtMount] = useState(fence.closed);
	const { id, error: idError } = useWidgetId({ chatId: chat.chatId, messageTimestamp: source.messageTimestamp, index: source.fenceOffset + fence.index, fence });
	const widget = useWidgetRecord(chat, id, closedAtMount);
	const load: WidgetLoad = idError === undefined ? widget.load : { kind: "error", error: idError };

	if (load.kind === "unknown") return fallback;
	const record = load.kind === "record" ? load.record : null;
	const failed = record?.status === "failed" ? record : null;
	// Retry is offered only when the server would act on it.
	const retryable = !widget.retriesExhausted && failed?.kind !== "invalid_spec" && (failed?.retries ?? 0) < MAX_WIDGET_RETRIES;
	return (
		<WidgetCard
			key={revisionOf(load) ? widget.generation : "pending"}
			state={cardState(fence, load)}
			themeCss={themeCss}
			actionError={widget.actionError ?? undefined}
			onRetry={id && retryable ? () => void widget.act("retry") : undefined}
			onRepair={id && record?.status === "ready" ? (error) => void widget.act("repair", error) : undefined}
		/>
	);
}
