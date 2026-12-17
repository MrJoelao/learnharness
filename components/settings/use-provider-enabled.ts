"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { UserSettings } from "@/src/core";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";

/** Reads and saves a provider's `enabled` flag (`/api/settings/<key>`), with
 *  aborts so a newer read or write supersedes an older in-flight one. */
export function useProviderEnabled(key: "antigravity" | "claudeCode", label: string) {
	const [enabled, setEnabled] = useState(false);
	const [loaded, setLoaded] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const settingsRead = useRef<AbortController | null>(null);
	const settingsWrite = useRef<AbortController | null>(null);

	const read = useCallback(async () => {
		settingsRead.current?.abort();
		const controller = new AbortController();
		settingsRead.current = controller;
		setLoaded(false);
		try {
			const response = await fetch("/api/settings", { cache: "no-store", signal: controller.signal });
			if (!response.ok) throw new Error("settings unavailable");
			const body = await response.json() as { settings: UserSettings | null };
			if (!controller.signal.aborted) {
				setEnabled(body.settings?.[key]?.enabled === true);
				setLoaded(true);
				setError(null);
			}
		} catch {
			if (!controller.signal.aborted) setError(`Could not load ${label} settings.`);
		}
	}, [key, label]);
	useEffect(() => {
		void read();
		return () => { settingsRead.current?.abort(); settingsWrite.current?.abort(); };
	}, [read]);
	useSettingsSaved((section) => { if (section === key) void read(); });

	const save = async (next: boolean) => {
		const controller = new AbortController();
		settingsWrite.current = controller;
		settingsRead.current?.abort();
		setSaving(true);
		setError(null);
		try {
			const response = await fetch(`/api/settings/${key}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ enabled: next }),
				signal: controller.signal,
			});
			if (!response.ok) throw new Error("settings write failed");
			const body = await response.json() as { settings: UserSettings };
			const saved = body.settings?.[key]?.enabled;
			if (typeof saved !== "boolean") throw new Error("invalid settings response");
			if (!controller.signal.aborted) {
				setEnabled(saved);
				notifySettingsSaved(key);
			}
		} catch {
			if (!controller.signal.aborted) setError(`Could not save ${label} settings.`);
		} finally {
			if (!controller.signal.aborted) setSaving(false);
		}
	};

	return { enabled, loaded, saving, error, save };
}
