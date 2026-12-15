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

import { createContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { MaximizeIcon, RotateCcwIcon, WrenchIcon, XIcon } from "lucide-react";
import { BrailleSpinner } from "@/components/braille-spinner";
import { HostDialog } from "@/components/host-dialog";
import { useNotifyHub, useOptionalServerEvent } from "@/components/server-events";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import {
	buildFrameSrcDoc,
	clampHeight,
	INITIAL_FRAME_BRIDGE_STATE,
	reduceFrameBridgeState,
	type FrameBridgeState,
	type HeightBounds,
} from "@/components/artifacts/frame-bridge";
import { composedFragment, MAX_WIDGET_ERROR_LENGTH, MAX_WIDGET_RETRIES, parseWidgetSegments, parseWidgetSpec, widgetFenceIndex, widgetId, widgetGrowth, widgetViewRecordSchema, withWidgetContentPolicy, type WidgetFence, type WidgetId, type WidgetRecord, type WidgetSource, type WidgetViewRecord } from "@/src/core";

export const WIDGET_HEIGHT_BOUNDS: HeightBounds = { min: 180, max: 4000 };

/** The chat page's widget records, seeded from the chat record and kept
 *  current by each widget (a remount reads the latest one, no refetch). */
export interface ChatWidgets {
	chatId: string;
	records: Map<string, WidgetRecord>;
}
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
function useWidgetThemeCss(): string {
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

type WidgetLoad =
	| { kind: "pending"; retryRead?: number }
	| { kind: "unknown" }
	| { kind: "record"; record: WidgetViewRecord; retryRead?: number }
	| { kind: "error"; error: string };
const PREVIEW_RECONCILE_MS = 5_000;
const PREVIEW_RETRY_MS = 500;

async function widgetRequest(url: string, init?: RequestInit): Promise<{ ok: true; record: WidgetViewRecord } | { ok: false; status: number; error: string }> {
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
	const { chatId, records } = chat;
	const [id, setId] = useState<WidgetId | null>(null);
	const [load, setLoad] = useState<WidgetLoad>({ kind: "pending" });
	/** Why the last retry/repair was refused; the record it left is still shown. */
	const [actionError, setActionError] = useState<string | null>(null);
	const [retriesExhausted, setRetriesExhausted] = useState(false);
	/** Builds the learner asked for here; each one starts from a clean card. */
	const [generation, setGeneration] = useState(0);
	const hub = useNotifyHub();
	const themeCss = useWidgetThemeCss();
	// A fence that closes while mounted is still being picked up by the server.
	const [closedAtMount] = useState(fence.closed);
	/** Only the response to the latest request (read or action) applies. */
	const latestRequest = useRef(0);
	const index = source.fenceOffset + fence.index;

	useEffect(() => {
		if (!fence.closed) return;
		let live = true;
		widgetId({ chatId, messageTimestamp: source.messageTimestamp, index, specText: fence.specText }).then(
			(next) => { if (live) setId(next); },
			(err: unknown) => { if (live) setLoad({ kind: "error", error: err instanceof Error ? err.message : String(err) }); },
		);
		return () => { live = false; };
	}, [chatId, source.messageTimestamp, index, fence.closed, fence.specText]);

	const accept = useCallback((record: WidgetViewRecord) => {
		const cached: WidgetViewRecord = record.status === "building" && record.preview ? { ...record, preview: undefined } : record;
		records.set(cached.id, cached);
		setActionError(null);
		setLoad({ kind: "record", record });
	}, [records]);

	const refetch = useCallback(async (target: WidgetId) => {
		const request = ++latestRequest.current;
		const result = await widgetRequest(`/api/chats/${encodeURIComponent(chatId)}/widgets/${target}`, {
			signal: AbortSignal.timeout(PREVIEW_RECONCILE_MS),
		});
		if (request !== latestRequest.current) return;
		if (result.ok) return accept(result.record);
		const { status } = result;
		const retryRead = status === 0 || status === 408 || status === 429 || status >= 500 ? request : undefined;
		setLoad((current) => {
			if (current.kind === "record" && current.record.status === "building") {
				const { record } = current;
				if (record.preview && status === 404 && closedAtMount) return { kind: "unknown" };
				return { kind: "record", record: record.preview ? { ...record, preview: undefined } : record, retryRead };
			}
			if (current.kind === "pending") {
				return status === 404 && closedAtMount ? { kind: "unknown" } : { kind: "pending", retryRead };
			}
			return current;
		});
	}, [chatId, accept, closedAtMount]);

	useEffect(() => {
		if (!id) return;
		const known = records.get(id);
		if (known) setLoad({ kind: "record", record: known });
		// A building record may have finished since the page was loaded.
		if (!known || known.status === "building") void refetch(id);
	}, [id, records, refetch]);

	useOptionalServerEvent("widget-changed", (payload) => {
		if (id && payload.chatId === chatId && payload.widgetId === id) void refetch(id);
	});

	const building = load.kind === "record" && load.record.status === "building";
	const preview = load.kind === "record" && load.record.status === "building" ? load.record.preview : undefined;
	const retryRead = load.kind === "record" || load.kind === "pending" ? load.retryRead : undefined;
	const unresolved = building || load.kind === "pending" || load.kind === "unknown";
	useEffect(() => {
		if (!id || !unresolved || !hub) return;
		const off = hub.onResync(() => void refetch(id));
		return () => { off(); };
	}, [id, unresolved, hub, refetch]);

	useEffect(() => {
		if (!id || (!preview && retryRead === undefined)) return;
		const timer = window.setTimeout(() => {
			if (retryRead === undefined || retryRead === latestRequest.current) void refetch(id);
		}, retryRead === undefined ? PREVIEW_RECONCILE_MS : PREVIEW_RETRY_MS);
		return () => window.clearTimeout(timer);
	}, [id, preview, refetch, retryRead]);

	const act = async (action: "retry" | "repair", error?: string) => {
		if (!id) return;
		const previous = load.kind === "record" ? load.record : null;
		setActionError(null);
		setGeneration((current) => current + 1);
		if (previous) setLoad({ kind: "record", record: { id, specText: previous.specText, status: "building", attempt: 1, startedAt: new Date().toISOString() } });
		const request = ++latestRequest.current;
		const result = await widgetRequest(`/api/chats/${encodeURIComponent(chatId)}/widgets/${id}/${action}`, {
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

	if (load.kind === "unknown") return fallback;
	const title = specTitle(fence.specText);
	const record = load.kind === "record" ? load.record : null;
	const revision = record?.status === "ready" ? record : record?.status === "building" ? record.preview : undefined;
	const state: WidgetCardState =
		!fence.closed || load.kind === "pending" ? { kind: "building", title }
		: load.kind === "error" ? { kind: "failed", title, error: load.error, specText: fence.specText }
		: revision ? { kind: "ready", title: title ?? "Visualization", html: revision.html, verifying: building }
		: load.record.status === "failed" ? { kind: "failed", title, error: load.record.error, specText: load.record.specText, invalidSpec: load.record.kind === "invalid_spec" }
		: { kind: "building", title };
	const failed = record?.status === "failed" ? record : null;
	// Retry is offered only when the server would act on it.
	const retryable = !retriesExhausted && failed?.kind !== "invalid_spec" && (failed?.retries ?? 0) < MAX_WIDGET_RETRIES;
	return (
		<WidgetCard
			key={revision ? generation : "pending"}
			state={state}
			themeCss={themeCss}
			actionError={actionError ?? undefined}
			onRetry={id && retryable ? () => void act("retry") : undefined}
			onRepair={id && record?.status === "ready" ? (error) => void act("repair", error) : undefined}
		/>
	);
}

// ─── the card (presentational) ───────────────────────────────────────────────

export type WidgetCardState =
	| { kind: "building"; title?: string }
	| { kind: "ready"; title: string; html: string; verifying?: boolean }
	| { kind: "failed"; title?: string; error: string; specText: string; invalidSpec?: boolean };

const iconButton = "flex size-6 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground";

export function WidgetCard({ state, themeCss, actionError, onRetry, onRepair }: {
	state: WidgetCardState;
	themeCss: string;
	/** A refused retry/repair, shown without replacing the widget. */
	actionError?: string;
	onRetry?: () => void;
	onRepair?: (error: string) => void;
}) {
	const [showSpec, setShowSpec] = useState(false);
	const [fullScreen, setFullScreen] = useState(false);
	const [runtimeError, setRuntimeError] = useState<string | null>(null);

	const actionNotice = actionError && (
		<div className="mt-1 flex min-w-0 flex-wrap items-center gap-2 text-xs text-error" role="status" data-testid="widget-action-error">
			<span className="shrink-0 font-medium">Couldn’t rebuild this visualization</span>
			<span className="min-w-0 flex-1 truncate font-mono" title={actionError}>{actionError}</span>
		</div>
	);

	if (state.kind === "building") {
		return (
			<div className="my-4 rounded-xl border bg-card p-4 text-card-foreground" data-testid="widget-building" aria-busy="true">
				<div className="flex min-w-0 items-center gap-2 text-xs font-medium text-muted-foreground">
					<BrailleSpinner label="Building visualization" />
					{state.title && <span className="truncate text-foreground">{state.title}</span>}
				</div>
				<div className="mt-1 text-sm text-muted-foreground">Building visualization…</div>
			</div>
		);
	}

	if (state.kind === "failed") {
		return (
			<div className="my-4 rounded-xl border bg-card p-4 text-card-foreground" data-testid="widget-failed">
				<div className="flex min-w-0 items-center gap-2 text-xs font-medium text-muted-foreground">
					<span className="shrink-0">Visualization failed</span>
					{state.title && <span className="truncate text-foreground">{state.title}</span>}
				</div>
				<p className="mt-1 text-sm break-words text-error" data-testid="widget-error">{state.error}</p>
				{state.invalidSpec && (
					<p className="mt-1 text-sm text-muted-foreground" data-testid="widget-invalid-spec">This visualization can’t be rebuilt.</p>
				)}
				{actionNotice}
				<div className="mt-3 flex flex-wrap items-center gap-2">
					{onRetry && (
						<button type="button" className="lh-pill border text-xs [--pill:1.5rem] hover:bg-accent" data-icon="start" data-testid="widget-retry" onClick={(e) => { blurAfterPointerClick(e); onRetry(); }}>
							<RotateCcwIcon aria-hidden="true" />
							Retry
						</button>
					)}
					<button type="button" className="lh-pill border text-xs text-muted-foreground [--pill:1.5rem] hover:bg-accent hover:text-foreground" aria-expanded={showSpec} data-testid="widget-spec-toggle" onClick={() => setShowSpec((v) => !v)}>
						{showSpec ? "Hide spec" : "Show spec"}
					</button>
				</div>
				{showSpec && (
					<pre className="mt-3 max-h-80 overflow-auto rounded-lg bg-background p-3 font-mono text-xs whitespace-pre-wrap break-words" data-testid="widget-spec">{state.specText}</pre>
				)}
			</div>
		);
	}

	return (
		<div className="group/widget relative my-4 min-w-0" data-testid="widget">
			{state.verifying && (
				<div className="pr-8 text-xs text-muted-foreground" role="status">Checking visualization…</div>
			)}
			<button type="button" aria-label="Open visualization full-screen" title="Full screen" data-testid="widget-fullscreen" className={`${iconButton} absolute top-0 right-0 z-10 opacity-0 transition-opacity group-hover/widget:opacity-100 focus-visible:opacity-100`} onClick={(e) => { blurAfterPointerClick(e); setFullScreen(true); }}>
				<MaximizeIcon className="size-3.5" />
			</button>
			{actionNotice}
			{runtimeError && (
				<div className="mt-1 flex min-w-0 flex-wrap items-center gap-2 text-xs text-error" data-testid="widget-runtime-error">
					<span className="shrink-0 font-medium">This visualization hit an error</span>
					<span className="min-w-0 flex-1 truncate font-mono" title={runtimeError}>{runtimeError}</span>
					{onRepair && (
						<button type="button" className="lh-pill border border-error/40 font-medium [--pill:1.5rem] hover:bg-error/15" data-icon="start" data-testid="widget-fix" onClick={(e) => { blurAfterPointerClick(e); onRepair(runtimeError); }}>
							<WrenchIcon aria-hidden="true" />
							Fix it
						</button>
					)}
				</div>
			)}
			<WidgetFrame title={state.title} html={state.html} themeCss={themeCss} onError={setRuntimeError} />
			<HostDialog
				open={fullScreen}
				onClose={() => { setFullScreen(false); return "closed"; }}
				aria-label={state.title}
				backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center lh-scrim" }}
				frame={<div className="flex h-[90vh] supports-[height:1dvh]:h-[90dvh] w-[calc(100vw-2rem)] max-w-6xl flex-col rounded-xl border lh-surface-raised p-4 shadow-lg" onClick={(e) => e.stopPropagation()} />}
			>
				<div className="mb-2 flex items-center justify-between gap-2">
					<span className="truncate text-xs font-medium text-muted-foreground">{state.title}</span>
					{state.verifying && <span className="text-xs text-muted-foreground" role="status">Checking visualization…</span>}
					<button type="button" aria-label="Close full-screen visualization" title="Close" data-testid="widget-fullscreen-close" className={iconButton} onClick={() => setFullScreen(false)}>
						<XIcon aria-hidden="true" className="size-3.5" />
					</button>
				</div>
				<WidgetFrame title={state.title} html={state.html} themeCss={themeCss} fill />
			</HostDialog>
		</div>
	);
}

/** How long a replaced document may take to report its size before it is
 *  shown anyway. */
const SWAP_TIMEOUT_MS = 1_500;
/** The same while the learner is using the old one, which says so and hands
 *  over its state by itself after ten seconds at most. */
const BUSY_TIMEOUT_MS = 12_000;

interface FrameDocument {
	/** React key: a new number is a new iframe. */
	serial: number;
	/** What the iframe was loaded with. */
	loaded: string;
	/** `loaded` plus everything grown into it since. */
	current: string;
	themeCss: string;
}

/** The sandboxed document. Inline it sizes to its content within the
 *  bounds (taller content scrolls inside); `fill` takes its container.
 *
 *  New html that only continues the running document is sent into it. Any
 *  other change loads a second iframe behind the first, hands it the
 *  learner's control values and swaps once it has been laid out and the
 *  learner has let go of the old one. */
function WidgetFrame({ title, html, themeCss, fill = false, onError }: {
	title: string;
	html: string;
	themeCss: string;
	fill?: boolean;
	onError?: (message: string | null) => void;
}) {
	const [shown, setShown] = useState<FrameDocument>(() => ({ serial: 0, loaded: html, current: html, themeCss }));
	const [incoming, setIncoming] = useState<FrameDocument | null>(null);
	const [bridge, setBridge] = useState<FrameBridgeState>(INITIAL_FRAME_BRIDGE_STATE);
	const shownRef = useRef<HTMLIFrameElement | null>(null);
	const incomingRef = useRef<HTMLIFrameElement | null>(null);
	const savedState = useRef<unknown>(null);
	/** What the swap waits for: the incoming size, the shown one's state. */
	const incomingHeight = useRef<number | null>(null);
	const released = useRef(false);
	const swapTimer = useRef(0);

	/** The shown iframe has run and can be sent messages. */
	const [ready, setReady] = useState(false);

	const newest = incoming ?? shown;
	if (newest.current !== html || newest.themeCss !== themeCss) {
		const growth = incoming || newest.themeCss !== themeCss ? null : widgetGrowth(shown.current, html);
		if (growth === null) setIncoming({ serial: newest.serial + 1, loaded: html, current: html, themeCss });
		else setShown({ ...shown, current: html });
	}

	// What the running iframe has been given so far.
	const delivered = useRef(shown.loaded);
	useEffect(() => {
		if (!ready) return;
		const growth = delivered.current === shown.current ? null : widgetGrowth(delivered.current, shown.current);
		delivered.current = shown.current;
		if (growth !== null) shownRef.current?.contentWindow?.postMessage({ type: "widget-append", html: growth }, "*");
	}, [shown, ready]);

	const swap = useCallback(() => {
		if (!incoming) return;
		if (savedState.current) incomingRef.current?.contentWindow?.postMessage({ type: "widget-restore", state: savedState.current }, "*");
		const height = incomingHeight.current;
		if (height !== null) setBridge({ height, error: null });
		delivered.current = incoming.current;
		setShown(incoming);
		setIncoming(null);
		onError?.(null);
	}, [incoming, onError]);

	useEffect(() => {
		if (!incoming) return;
		savedState.current = null;
		incomingHeight.current = null;
		released.current = !ready || composedFragment(delivered.current) === null;
		shownRef.current?.contentWindow?.postMessage({ type: "widget-save" }, "*");
		swapTimer.current = window.setTimeout(swap, SWAP_TIMEOUT_MS);
		return () => window.clearTimeout(swapTimer.current);
		// `ready` only turns true once, before any frame worth waiting for.
	}, [incoming, swap, ready]);

	useEffect(() => {
		const onMessage = (event: MessageEvent) => {
			const data: unknown = event.data;
			if (incomingRef.current && event.source === incomingRef.current.contentWindow) {
				const next = reduceFrameBridgeState(INITIAL_FRAME_BRIDGE_STATE, data, WIDGET_HEIGHT_BOUNDS);
				if (next.height === null) return;
				incomingHeight.current = next.height;
				if (released.current) swap();
				return;
			}
			if (!shownRef.current || event.source !== shownRef.current.contentWindow) return;
			if (typeof data === "object" && data !== null && "type" in data && data.type === "widget-state" && "state" in data) {
				savedState.current = data.state;
				released.current = true;
				if (incomingHeight.current !== null) swap();
				return;
			}
			if (typeof data === "object" && data !== null && "type" in data && data.type === "widget-busy") {
				window.clearTimeout(swapTimer.current);
				swapTimer.current = window.setTimeout(swap, BUSY_TIMEOUT_MS);
				return;
			}
			setReady(true);
			setBridge((prev) => reduceFrameBridgeState(prev, data, WIDGET_HEIGHT_BOUNDS));
		};
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, [swap]);
	useEffect(() => {
		if (bridge.error) onError?.(bridge.error);
	}, [bridge.error, onError]);

	const frames = incoming ? [shown, incoming] : [shown];
	return (
		<div className={fill ? "relative flex min-h-0 w-full flex-1" : "relative"}>
			{frames.map((frame) => (
				<SandboxedDocument
					key={frame.serial}
					frameRef={frame === incoming ? incomingRef : shownRef}
					title={title}
					html={frame.loaded}
					themeCss={frame.themeCss}
					hidden={frame === incoming}
					fill={fill}
					height={bridge.height ?? clampHeight(360, WIDGET_HEIGHT_BOUNDS)}
				/>
			))}
		</div>
	);
}

function SandboxedDocument({ frameRef, title, html, themeCss, hidden, fill, height }: {
	frameRef: RefObject<HTMLIFrameElement | null>;
	title: string;
	html: string;
	themeCss: string;
	hidden: boolean;
	fill: boolean;
	height: number;
}) {
	const srcDoc = useMemo(() => withWidgetContentPolicy(buildFrameSrcDoc(html, themeCss)), [html, themeCss]);
	const layout = hidden ? "pointer-events-none absolute inset-0 w-full opacity-0" : fill ? "min-h-0 w-full flex-1" : "block w-full";
	return (
		<iframe
			ref={frameRef}
			title={title}
			// allow-scripts ONLY — never allow-same-origin: the widget runs code
			// but cannot reach the app's storage, cookies or DOM.
			sandbox="allow-scripts"
			srcDoc={srcDoc}
			aria-hidden={hidden || undefined}
			tabIndex={hidden ? -1 : undefined}
			className={`${layout} bg-transparent`}
			scrolling={fill ? undefined : "no"}
			style={fill ? undefined : { height }}
			data-testid={hidden ? "widget-iframe-incoming" : "widget-iframe"}
		/>
	);
}
