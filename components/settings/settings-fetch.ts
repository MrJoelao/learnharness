"use client";

import type { UserSettings } from "@/src/core";
import { onSettingsSaved } from "@/components/settings-signal";

export type SettingsResponseBody = { settings?: UserSettings | null; dictationEngine?: unknown };

let inFlight: Promise<SettingsResponseBody | null> | null = null;
let cached: { body: SettingsResponseBody; at: number } | null = null;
const CACHE_TTL_MS = 1000;

if (typeof window !== "undefined") {
	onSettingsSaved(() => {
		cached = null;
	});
}

/** Shared deduplicated reader for GET /api/settings.
 *  Coalesces concurrent mount fetches across Sidebar, TeachingStylePicker,
 *  and ModelPicker into a single HTTP request and invalidates on any save. */
export function fetchSettingsBody(force = false): Promise<SettingsResponseBody | null> {
	if (!force && cached && Date.now() - cached.at < CACHE_TTL_MS) {
		return Promise.resolve(cached.body);
	}
	if (!force && inFlight) return inFlight;
	const req = fetch("/api/settings", { cache: "no-store" })
		.then((res) => (res.ok ? (res.json() as Promise<SettingsResponseBody>) : null))
		.then((body) => {
			if (body) cached = { body, at: Date.now() };
			return body;
		})
		.catch(() => null)
		.finally(() => {
			if (inFlight === req) inFlight = null;
		});
	inFlight = req;
	return req;
}

export function _resetSettingsBodyCacheForTest() {
	inFlight = null;
	cached = null;
}
