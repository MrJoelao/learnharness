"use client";

import { useCallback, useEffect, useState } from "react";

/** A promise for the next commit in which `done` is true, this one included.
 *  It resolves from an effect, so the render that made it true is on screen. */
export function useSettled(done: boolean): () => Promise<void> {
	const [waiting] = useState<(() => void)[]>(() => []);
	const [, setAsked] = useState(0);
	useEffect(() => { if (done) for (const resolve of waiting.splice(0)) resolve(); });
	return useCallback(() => new Promise<void>((resolve) => {
		waiting.push(resolve);
		setAsked((asked) => asked + 1); // Commit again, with any update still pending.
	}), [waiting]);
}
