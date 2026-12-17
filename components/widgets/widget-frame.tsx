"use client";

/**
 * The sandboxed iframe a built widget runs in, and how one document gives way
 * to the next: new html that only continues the running document is sent into
 * it, anything else loads behind it and takes over (useHandover).
 */

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
	buildFrameSrcDoc,
	clampHeight,
	INITIAL_FRAME_BRIDGE_STATE,
	reduceFrameBridgeState,
	type FrameBridgeState,
} from "@/components/artifacts/frame-bridge";
import { send, useHandover, WIDGET_HEIGHT_BOUNDS, type FrameDocument, type FrameRef } from "@/components/widgets/use-frame-handover";
import { composedFragment, widgetGrowth, withWidgetContentPolicy, type WidgetAnswer } from "@/src/core";

interface Frames {
	shown: FrameDocument;
	incoming: FrameDocument | null;
}

/** The frames that lead to this html: the same ones when it is already there,
 *  a longer shown document when it only grew, else a new incoming one. */
function framesFor(frames: Frames, html: string, themeCss: string): Frames {
	const { shown, incoming } = frames;
	const newest = incoming ?? shown;
	const sameTheme = newest.themeCss === themeCss;
	if (sameTheme && newest.current === html) return frames;
	if (sameTheme && !incoming && widgetGrowth(shown.current, html) !== null) return { shown: { ...shown, current: html }, incoming };
	return { shown, incoming: { serial: newest.serial + 1, loaded: html, current: html, themeCss } };
}

/** Sends the running iframe what its document has grown by. Returns what the
 *  iframe has been given so far. */
function useGrowth(shownRef: FrameRef, shown: FrameDocument, ready: boolean): RefObject<string> {
	const delivered = useRef(shown.loaded);
	useEffect(() => {
		if (!ready) return;
		const growth = delivered.current === shown.current ? null : widgetGrowth(delivered.current, shown.current);
		delivered.current = shown.current;
		if (growth !== null) send(shownRef, { type: "widget-append", html: growth });
	}, [shownRef, shown, ready]);
	return delivered;
}

export interface WidgetExercise {
	locked: boolean;
	/** The submitted answer, sent with the lock so the widget can show it. */
	lockValue?: WidgetAnswer["value"];
	/** The last submitted answer of an open exercise, shown again (not locked)
	 *  whenever a document is loaded; read at that moment, never a trigger. */
	restoreValue?: WidgetAnswer["value"];
	/** Each message the shown document posts, after the frame has taken its own. */
	onMessage: (data: unknown) => void;
	/** A replacement document starts loading (any reason, a theme change included): the shown document's answer is stale. */
	onReplace?: () => void;
}

/** The widget's iframe. Inline it sizes to its content within the bounds
 *  (taller content scrolls inside); `fill` takes its container. */
export function WidgetFrame({ title, html, themeCss, fill = false, onError, exercise }: {
	title: string;
	html: string;
	themeCss: string;
	fill?: boolean;
	onError?: (message: string | null) => void;
	/** The widget is a `widget_check` exercise: its messages reach the host,
	 *  and a locked one is told so, again after every document it is rebuilt as. */
	exercise?: WidgetExercise;
}) {
	const [frames, setFrames] = useState<Frames>(() => ({ shown: { serial: 0, loaded: html, current: html, themeCss }, incoming: null }));
	const [bridge, setBridge] = useState<FrameBridgeState>(INITIAL_FRAME_BRIDGE_STATE);
	/** The shown iframe has run and can be sent messages. */
	const [ready, setReady] = useState(false);
	const shownRef = useRef<HTMLIFrameElement | null>(null);
	const incomingRef = useRef<HTMLIFrameElement | null>(null);

	const exerciseRef = useRef(exercise);
	exerciseRef.current = exercise;
	const locked = exercise?.locked;
	const lockValue = exercise?.lockValue;
	const wanted = framesFor(frames, html, themeCss);
	if (wanted !== frames) setFrames(wanted);
	const { shown, incoming } = wanted;
	// While a replacement loads, the shown frame is the outgoing document: its
	// answers belong to a document the host no longer wants.
	const replacing = useRef(false);
	replacing.current = incoming !== null;

	const replacementSerial = incoming?.serial;
	useEffect(() => {
		if (replacementSerial !== undefined) exerciseRef.current?.onReplace?.();
	}, [replacementSerial]);

	const delivered = useGrowth(shownRef, shown, ready);
	// `ready` only turns true once, before any frame worth waiting for.
	const immediate = useCallback(() => !ready || composedFragment(delivered.current) === null, [ready, delivered]);
	const onSwap = useCallback((document: FrameDocument, height: number | null) => {
		if (height !== null) setBridge({ height, error: null });
		delivered.current = document.current;
		setFrames({ shown: document, incoming: null });
		onError?.(null);
	}, [delivered, onError]);
	const { fromIncoming, fromShown } = useHandover({ shownRef, incomingRef, incoming, immediate, onSwap });

	useEffect(() => {
		const onMessage = ({ source, data }: MessageEvent<unknown>) => {
			if (!source) return;
			if (source === incomingRef.current?.contentWindow) return fromIncoming(data);
			if (source !== shownRef.current?.contentWindow || fromShown(data)) return;
			setReady(true);
			setBridge((prev) => reduceFrameBridgeState(prev, data, WIDGET_HEIGHT_BOUNDS));
			if (!replacing.current) exerciseRef.current?.onMessage(data);
		};
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, [fromIncoming, fromShown]);
	// A document's lock is not persisted, so it is told again whenever the
	// shown document changes; an open one is asked to repeat its answer.
	useEffect(() => {
		if (!ready || locked === undefined) return;
		const restoreValue = exerciseRef.current?.restoreValue;
		if (locked) send(shownRef, { type: "widget-lock", value: lockValue });
		else {
			if (restoreValue !== undefined) send(shownRef, { type: "widget-restore-answer", value: restoreValue });
			send(shownRef, { type: "widget-answer-request" });
		}
	}, [ready, locked, lockValue, shown.serial]);
	useEffect(() => {
		if (bridge.error) onError?.(bridge.error);
	}, [bridge.error, onError]);

	return (
		<div className={fill ? "relative flex min-h-0 w-full flex-1" : "relative"}>
			{(incoming ? [shown, incoming] : [shown]).map((frame) => (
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
	frameRef: FrameRef;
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
