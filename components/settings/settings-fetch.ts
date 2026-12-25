"use client";

import type { UserSettings } from "@/src/core";

export type SettingsResponseBody = { settings?: UserSettings | null; dictationEngine?: unknown };

let inFlight: Promise<SettingsResponseBody | null> | null = null;
let inFlightFetch: typeof fetch | null = null;

/** Shared in-flight coalescer for GET /api/settings.
 *  Coalesces concurrent mount fetches across Sidebar, TeachingStylePicker,
 *  ModelPicker, and DictationLanguageStore into a single HTTP request without
 *  retaining stale state across sequential reads or tests. */
export function fetchSettingsBody(force = false): Promise<SettingsResponseBody | null> {
	const currentFetch = globalThis.fetch;
	if (!force && inFlight && inFlightFetch === currentFetch) return inFlight;
	const req = currentFetch("/api/settings", { cache: "no-store" })
		.then((res) => (res.ok ? (res.json() as Promise<SettingsResponseBody>) : null))
		.catch(() => null)
		.finally(() => {
			if (inFlight === req) {
				inFlight = null;
				inFlightFetch = null;
			}
		});
	inFlight = req;
	inFlightFetch = currentFetch;
	return req;
}

export function _resetSettingsBodyCacheForTest() {
	inFlight = null;
	inFlightFetch = null;
}
