import type { PluginFrontendContext, PluginInfo, PluginManifest } from "@/src/core";
import { pluginViewPath } from "./paths.ts";
import type { Lifecycle } from "./lifecycle.ts";
import type { ActivationOwner } from "./owner.ts";
import { registerModeRenderer, registerProblemRenderer, registerQuestionRenderer, registerRenderer } from "./renderers.ts";
import {
	placeAction, registerDashboardCard, registerEntry, registerPageWindow, registerSettings, registerSidePanel, registerSubmissionInterceptor, registerTopBarItem,
} from "./registrations.ts";

function listen<T>(owner: ActivationOwner, life: Lifecycle, set: Set<T>, listener: T) {
	if (!owner.current(life)) return () => {};
	set.add(listener);
	return () => { set.delete(listener); };
}

function createDocuments(owner: ActivationOwner, info: PluginInfo, life: Lifecycle): PluginFrontendContext["documents"] {
	return {
		toMarkdown: async (file, options) => {
			const signal = options?.signal ? AbortSignal.any([life.controller.signal, options.signal]) : life.controller.signal;
			const requireCurrent = () => {
				if (!owner.current(life)) throw new Error("Plugin is no longer active");
				signal.throwIfAborted();
			};
			requireCurrent();
			if (!(file instanceof File)) throw new TypeError("Document conversion requires a File");
			const form = new FormData(); form.append("file", file);
			try {
				const result = await owner.json(`/api/plugins/${encodeURIComponent(info.id)}/documents/markdown`, {
					method: "POST", body: form, signal,
				}) as Awaited<ReturnType<PluginFrontendContext["documents"]["toMarkdown"]>>;
				requireCurrent();
				return result;
			} catch (error) { requireCurrent(); throw error; }
		},
	};
}

function createApp(owner: ActivationOwner, info: PluginInfo, life: Lifecycle): PluginFrontendContext["app"] {
	return {
		pathname: () => owner.host.pathname(),
		openHome: () => { if (owner.current(life)) owner.host.navigate("/"); },
		openSession: id => { if (owner.current(life)) owner.host.navigate(`/chat/${encodeURIComponent(id)}`); },
		openView: id => {
			if (!owner.current(life)) return;
			owner.host.navigate(pluginViewPath(info.id, id));
			for (const launch of [...life.launches]) {
				try { launch.onOpenView(id); } catch { /* a launch observer must never break the plugin's own call */ }
			}
		},
		openSettings: () => { if (owner.current(life)) owner.host.openSettings?.(info.id); },
	};
}

async function callPlugin<T>(owner: ActivationOwner, info: PluginInfo, life: Lifecycle, operation: string, input?: unknown): Promise<T> {
	if (!owner.current(life)) throw new Error("Plugin is no longer active");
	const body = await owner.json(`/api/plugins/${encodeURIComponent(info.id)}/call`, {
		method: "POST", headers: { "content-type": "application/json" },
		body: JSON.stringify({ operation, ...(input === undefined ? {} : { input }) }), signal: life.controller.signal,
	}) as { result: T };
	if (!owner.current(life)) throw new Error("Plugin is no longer active");
	return body.result;
}

/** The frontend API one activation generation hands to its plugin. */
export function createFrontendContext(owner: ActivationOwner, info: PluginInfo, manifest: PluginManifest, life: Lifecycle): PluginFrontendContext {
	let ui: import("@/src/core").PluginUi | undefined;
	return {
		manifest, signal: life.controller.signal,
		cleanup: cleanup => { owner.addCleanup(life, cleanup); },
		registerView: view => registerEntry(owner, life, life.views, view, "mount"),
		registerModeRenderer: (pluginId, modeId, renderer) => registerModeRenderer(owner, life, pluginId, modeId, renderer),
		registerSidePanel: panel => registerSidePanel(owner, life, panel),
		registerPageWindow: window => registerPageWindow(owner, life, window),
		registerAction: action => registerEntry(owner, life, life.actions, action, "run"),
		placeAction: placement => placeAction(owner, life, placement),
		registerTopBarItem: item => registerTopBarItem(owner, life, item),
		registerDashboardCard: card => registerDashboardCard(owner, life, card, manifest.icon),
		refreshActions: () => { if (owner.current(life)) owner.publish(); },
		registerSelectionAction: action => owner.registerSelectionAction(life, action),
		registerTranscriptEntryAction: action => owner.registerTranscriptEntryAction(life, action),
		refreshSubmissions: () => { if (owner.current(life)) owner.publish(); },
		registerSubmissionInterceptor: definition => registerSubmissionInterceptor(owner, life, manifest.name, definition),
		get ui() {
			if (!ui) {
				if (!owner.host.createUi) throw new Error("Plugin UI host is unavailable");
				ui = owner.host.createUi({ signal: life.controller.signal, pluginId: life.id, onError: error => owner.report(life, error) });
			}
			return ui;
		},
		registerCodeBlock: renderer => registerRenderer(owner, life, life.codeBlocks, renderer, "language"),
		registerToolRenderer: renderer => registerRenderer(owner, life, life.toolRenderers, renderer, "toolName"),
		registerQuestionRenderer: renderer => registerQuestionRenderer(owner, life, renderer),
		registerProblemRenderer: renderer => registerProblemRenderer(owner, life, renderer),
		registerSettings: (settings => registerSettings(owner, life, settings)) as PluginFrontendContext["registerSettings"],
		call: <T>(operation: string, input?: unknown) => callPlugin<T>(owner, info, life, operation, input),
		documents: createDocuments(owner, info, life),
		onNotification: listener => listen(owner, life, life.notifications, listener),
		onAppEvent: listener => listen(owner, life, life.events, listener),
		onResync: listener => listen(owner, life, life.resyncs, listener),
		app: createApp(owner, info, life),
	};
}
