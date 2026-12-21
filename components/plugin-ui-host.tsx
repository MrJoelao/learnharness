"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { PluginUi } from "@/src/core";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { createUiFor } from "./plugin-ui-factory";
import { WidgetStore, type WidgetEntry } from "./plugin-ui-mount";
import { WidgetErrorBoundary } from "./plugin-ui-widgets";
export { PluginSettingsRows } from "@/components/plugin-settings-rows";

export interface PluginUiFactoryOptions { signal: AbortSignal; pluginId?: string; onError?: (error: unknown) => void }

/** Imperative plugin calls become portals in the host tree, never isolated React roots. */
export function createPluginUiStore() {
	const store = new WidgetStore();
	return {
		subscribe: store.subscribe,
		getSnapshot: store.getSnapshot,
		bindInteractions: store.bindInteractions,
		createUi({ signal: lifetime, pluginId, onError }: PluginUiFactoryOptions): PluginUi {
			const report = (error: unknown) => {
				if (lifetime.aborted) return;
				try { if (onError) onError(error); else console.error("Plugin UI failed", error); }
				catch (reportError) { console.error("Plugin UI error reporter failed", reportError); }
			};
			return createUiFor({ store, lifetime, pluginId, report, menus: new WeakMap(), popovers: new WeakMap() });
		},
	};
}
export type PluginUiStore = ReturnType<typeof createPluginUiStore>;

function WidgetRender({ entry }: { entry: WidgetEntry }) {
	return entry.render(entry.props as never, entry.runtime);
}

export function PluginUiHost({ store }: { store: PluginUiStore }) {
	const interactions = useOptionalInteractionLayers();
	useLayoutEffect(() => store.bindInteractions(interactions), [store, interactions]);
	const entries = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
	return <>{entries.map((entry) => createPortal(
		<WidgetErrorBoundary key={entry.id} runtime={entry.runtime}><WidgetRender entry={entry} /></WidgetErrorBoundary>,
		entry.target, String(entry.id),
	))}</>;
}
