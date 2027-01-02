"use client";

import { useEffect, useState, type MutableRefObject } from "react";

export function formatElapsed(seconds: number): string {
	const clamped = Math.max(0, Math.floor(seconds));
	const m = Math.floor(clamped / 60);
	const s = clamped % 60;
	return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * Isolated 1-second timer so ticking updates only this text node instead of
 * re-rendering 1,400-line exam or teach-back trees every second.
 */
export function ElapsedClock({
	initialSeconds,
	active,
	elapsedRef,
}: {
	initialSeconds: number;
	active: boolean;
	elapsedRef: MutableRefObject<number>;
}) {
	const [seconds, setSeconds] = useState(initialSeconds);

	useEffect(() => {
		setSeconds((prev) => {
			const next = active ? Math.max(prev, initialSeconds) : initialSeconds;
			elapsedRef.current = next;
			return next;
		});
	}, [initialSeconds, active, elapsedRef]);

	useEffect(() => {
		if (!active) return;
		const id = window.setInterval(() => {
			if (document.visibilityState === "visible") {
				setSeconds((prev) => {
					const next = prev + 1;
					elapsedRef.current = next;
					return next;
				});
			}
		}, 1000);
		return () => window.clearInterval(id);
	}, [active, elapsedRef]);

	return <>{formatElapsed(seconds)}</>;
}
