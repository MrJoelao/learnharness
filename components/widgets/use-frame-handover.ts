"use client";

/** How one widget document gives way to the next without interrupting the
 *  learner. */

import { useCallback, useEffect, useRef, type RefObject } from "react";
import { INITIAL_FRAME_BRIDGE_STATE, reduceFrameBridgeState, type HeightBounds } from "@/components/artifacts/frame-bridge";

export const WIDGET_HEIGHT_BOUNDS: HeightBounds = { min: 180, max: 4000 };

/** How long a replaced document may take to report its size before it is
 *  shown anyway. */
const SWAP_TIMEOUT_MS = 1_500;
/** The same while the learner is using the old one, which says so and hands
 *  over its state by itself after ten seconds at most. */
const BUSY_TIMEOUT_MS = 12_000;

export type FrameRef = RefObject<HTMLIFrameElement | null>;

export interface FrameDocument {
	/** React key: a new number is a new iframe. */
	serial: number;
	/** What the iframe was loaded with. */
	loaded: string;
	/** `loaded` plus everything grown into it since. */
	current: string;
	themeCss: string;
}

export const send = (frame: FrameRef, message: object) => frame.current?.contentWindow?.postMessage(message, "*");

/** What the shown document says about the handover, or null. */
function handoverMessage(data: unknown): { type: "busy" } | { type: "state"; state: unknown } | null {
	if (typeof data !== "object" || data === null || !("type" in data)) return null;
	if (data.type === "widget-busy") return { type: "busy" };
	return data.type === "widget-state" && "state" in data ? { type: "state", state: data.state } : null;
}

/** Replaces the shown document by the incoming one, with the learner's control
 *  values, once the new one has been laid out and the learner has let go of
 *  the old one. Each receiver takes that iframe's messages. */
export function useHandover({ shownRef, incomingRef, incoming, immediate, onSwap }: {
	shownRef: FrameRef;
	incomingRef: FrameRef;
	incoming: FrameDocument | null;
	/** Whether the shown document has no state to wait for. */
	immediate: () => boolean;
	onSwap: (document: FrameDocument, height: number | null) => void;
}) {
	const savedState = useRef<unknown>(null);
	/** What the swap waits for: the incoming size, the shown one's state. */
	const height = useRef<number | null>(null);
	const released = useRef(false);
	const timer = useRef(0);

	const swap = useCallback(() => {
		if (!incoming) return;
		if (savedState.current) send(incomingRef, { type: "widget-restore", state: savedState.current });
		onSwap(incoming, height.current);
	}, [incoming, incomingRef, onSwap]);

	useEffect(() => {
		if (!incoming) return;
		savedState.current = null;
		height.current = null;
		released.current = immediate();
		send(shownRef, { type: "widget-save" });
		timer.current = window.setTimeout(swap, SWAP_TIMEOUT_MS);
		return () => window.clearTimeout(timer.current);
	}, [incoming, swap, immediate, shownRef]);

	const fromIncoming = useCallback((data: unknown) => {
		const next = reduceFrameBridgeState(INITIAL_FRAME_BRIDGE_STATE, data, WIDGET_HEIGHT_BOUNDS);
		if (next.height !== null) {
			height.current = next.height;
			if (released.current) swap();
		}
	}, [swap]);

	/** True when the message was about the handover. */
	const fromShown = useCallback((data: unknown): boolean => {
		const message = handoverMessage(data);
		if (message?.type === "state") {
			savedState.current = message.state;
			released.current = true;
			if (height.current !== null) swap();
		} else if (message?.type === "busy") {
			window.clearTimeout(timer.current);
			timer.current = window.setTimeout(swap, BUSY_TIMEOUT_MS);
		}
		return message !== null;
	}, [swap]);

	return { fromIncoming, fromShown };
}
