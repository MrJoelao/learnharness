"use client";

/**
 * The saved session tools layout, shared by every chat. Reads and writes race
 * (another window, a slow GET, a failing PUT), so one rule covers reads: only
 * an answer that nothing has happened since is applied. Writes are optimistic,
 * one at a time, with the latest wanted layout queued behind.
 */

import { useSyncExternalStore } from "react";
import { DEFAULT_TOOL_LAYOUT, sanitizeUserSettings, type ToolLayout } from "@/src/core";
import { notifySettingsSaved } from "@/components/settings-signal";

export interface SessionToolsLayoutState {
	/** `failed`: no read has ever succeeded, so nothing may be saved. */
	status: "loading" | "ready" | "failed";
	/** The last layout the server confirmed. */
	saved: ToolLayout;
	/** The layout to show: `saved`, or the move still being written. */
	desired: ToolLayout;
	/** The last write failed; cleared by the next move. */
	saveFailed: boolean;
}

const INITIAL: SessionToolsLayoutState = { status: "loading", saved: DEFAULT_TOOL_LAYOUT, desired: DEFAULT_TOOL_LAYOUT, saveFailed: false };

let state = INITIAL;
const listeners = new Set<() => void>();
/** Moved on by each read, move and finished write; a read applies only if it did not. */
let epoch = 0;
let writing = false;
let readWanted = false;
let started = false;

function update(next: Partial<SessionToolsLayoutState>) {
	state = { ...state, ...next };
	for (const listener of listeners) listener();
}

/** The layout in a settings record, or the default when it holds none. Throws
 *  when the answer says nothing reliable about the saved layout. */
function layoutIn(settings: unknown): ToolLayout {
	if (settings === null) return DEFAULT_TOOL_LAYOUT;
	const record = sanitizeUserSettings(settings);
	if (!record) throw new Error("not a settings record");
	return record.sessionTools ?? DEFAULT_TOOL_LAYOUT;
}

/** Call at every panel opening, so another window's change shows. */
export async function readSessionToolsLayout(): Promise<void> {
	started = true;
	if (writing) {
		readWanted = true;
		return;
	}
	const read = ++epoch;
	try {
		const response = await fetch("/api/settings");
		if (!response.ok) throw new Error(`settings read ${response.status}`);
		const body = await response.json() as { settings?: unknown; readable?: unknown };
		if (body.readable !== true) throw new Error("settings file unreadable");
		const layout = layoutIn(body.settings);
		if (read === epoch) update({ status: "ready", saved: layout, desired: layout });
	} catch {
		if (read === epoch && state.status !== "ready") update({ status: "failed" });
	}
}

async function write() {
	writing = true;
	for (let sent: ToolLayout | undefined; sent !== state.desired;) {
		sent = state.desired;
		try {
			const response = await fetch("/api/settings/sessionTools", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(sent),
			});
			if (!response.ok) throw new Error(`settings write ${response.status}`);
			const saved = layoutIn((await response.json() as { settings?: unknown }).settings);
			epoch++;
			if (sent === state.desired) {
				sent = saved;
				update({ saved, desired: saved });
			} else update({ saved });
			notifySettingsSaved("sessionTools");
		} catch {
			epoch++;
			// The queued move was made on top of the one that failed: drop both.
			sent = state.saved;
			update({ desired: state.saved, saveFailed: true });
		}
	}
	writing = false;
	if (readWanted) {
		readWanted = false;
		void readSessionToolsLayout();
	}
}

/** One finished move. Ignored until a read has succeeded. */
export function saveSessionToolsLayout(layout: ToolLayout): void {
	if (state.status !== "ready") return;
	epoch++;
	update({ desired: layout, saveFailed: false });
	if (!writing) void write();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	// The first chat reads; later ones keep what is known until a panel opens.
	if (!started) void readSessionToolsLayout();
	return () => { listeners.delete(listener); };
}

export const getSessionToolsLayout = () => state;
const serverSnapshot = () => INITIAL;

export function useSessionToolsLayout(): SessionToolsLayoutState {
	return useSyncExternalStore(subscribe, getSessionToolsLayout, serverSnapshot);
}

export function _resetSessionToolsLayoutForTest() {
	state = INITIAL;
	epoch++;
	writing = false;
	readWanted = false;
	started = false;
}
