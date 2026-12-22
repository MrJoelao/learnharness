"use client";

import { useCallback, useEffect, useState } from "react";

/** A promise for the first time `done` is committed as true. It resolves from
 *  an effect, so the render that made it true is already on screen. */
export function useSettled(done: boolean): () => Promise<void> {
	const [deferred] = useState(() => {
		let resolve!: () => void;
		const promise = new Promise<void>((r) => { resolve = r; });
		return { promise, resolve };
	});
	useEffect(() => { if (done) deferred.resolve(); }, [done, deferred]);
	return useCallback(() => deferred.promise, [deferred]);
}
