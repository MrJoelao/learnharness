"use client";

import { useCallback, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { openModelPicker, selectedModelUnavailable, type useModelSetup } from "./setup-cta";
import type { useTeachingStyles } from "./teaching-style-picker";

const START_READ_DEADLINE_MS = 5000;

/** What Home and New session check before creating a session. A start waits
 *  for the model catalog (and, when teaching, the styles) to be read, then
 *  takes the values of that moment: an unchanged retry must be the same start.
 *  The wait ends after START_READ_DEADLINE_MS even if a read has not answered:
 *  the start takes what is known by then, and the server's gate decides. A
 *  catalog still being refreshed by then is stale, so it is not judged.
 *  Null means nothing may be created. `release` unlocks the composer. */
export function useStartGate(
	setup: ReturnType<typeof useModelSetup>,
	styles: ReturnType<typeof useTeachingStyles>,
	openSetup: () => void,
) {
	const { configured, zeroKeys, catalog, refreshing, whenCatalogRead } = setup;
	const { startStyleId, whenRead } = styles;
	const latest = useRef({ configured, zeroKeys, catalog, refreshing, startStyleId });
	useLayoutEffect(() => { latest.current = { configured, zeroKeys, catalog, refreshing, startStyleId }; });
	return useCallback(async (teach: boolean, signal: AbortSignal, release: () => void) => {
		const from = document.activeElement;
		// The inert composer lost the focus. A dialog returns to what is focused
		// when it opens, so the composer takes it back first.
		const handBack = () => {
			flushSync(release);
			if (from instanceof HTMLElement && document.activeElement === document.body) from.focus();
		};
		let deadline: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([
			Promise.all([whenCatalogRead(), teach ? whenRead() : undefined]),
			new Promise<void>((resolve) => { deadline = setTimeout(resolve, START_READ_DEADLINE_MS); }),
		]);
		clearTimeout(deadline);
		if (signal.aborted) return null;
		const now = latest.current;
		// Unconfigured or keyless: the send intercepts into the setup flow and
		// the draft stays in the composer. The key guards run BEFORE creation,
		// or a refused first send leaves an orphan error-shell chat; the
		// server's admission gate remains the belt.
		const stale = now.catalog !== undefined && now.refreshing;
		if (!stale && (!now.configured || now.zeroKeys)) {
			handBack();
			openSetup();
			return null;
		}
		const catalogNow = stale ? undefined : now.catalog;
		const strong = catalogNow?.slots.strong?.model;
		if (selectedModelUnavailable(catalogNow, strong ? `${strong.provider}:${strong.id}` : undefined)) {
			handBack();
			openModelPicker(); // The learner replaces it explicitly, then sends again.
			return null;
		}
		return { strong: catalogNow?.slots.strong, styleId: teach ? now.startStyleId : undefined };
	}, [whenCatalogRead, whenRead, openSetup]);
}
