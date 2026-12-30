import type {
	PluginAction, PluginDashboardCard, PluginDashboardCardSize, PluginFrontendContext, PluginRegisteredPageWindow, PluginRegisteredSidePanel, PluginSettingsRegistration, PluginSurfaceTarget, PluginTopBarMountContext, PluginView,
} from "@/src/core";
import { preparePluginShortcut, preparePluginSubmissionInterceptor, type PluginSubmissionInterceptor } from "../../src/core/index.ts";
import type { RegisteredDashboardCard, RegisteredPageWindowSource, RegisteredSidePanelSource, RegisteredTopBarItem } from "../plugin-manager.ts";
import { bindPluginContentScope } from "../plugin-content-scope.ts";
import type { SubmissionInterceptorRegistration } from "../plugin-submission-runner.ts";
import type { Lifecycle } from "./lifecycle.ts";
import type { ActivationOwner } from "./owner.ts";
import { validateSettingsSchema } from "./settings-schema.ts";
import { isValidSidePanel, validateDashboardCard, validatePageWindow, validatePlacement, validateRegistration, validateTopBarItem } from "./validation.ts";

type TopBarPage = Parameters<RegisteredTopBarItem["mount"]>[1];

const noop = () => {};

export function registerEntry<T extends PluginView | PluginAction>(owner: ActivationOwner, life: Lifecycle, map: Map<string, T>, item: T, callback: "mount" | "run") {
	if (!owner.current(life)) return noop;
	validateRegistration(item, callback);
	if (map.has(item.id)) throw new Error(`Duplicate plugin registration: ${item.id}`);
	if (callback === "run" && (item as PluginAction).shortcut !== undefined) life.shortcuts.set(item.id, preparePluginShortcut((item as PluginAction).shortcut));
	map.set(item.id, item); owner.publish();
	let registered = true;
	return () => {
		if (!registered) return;
		registered = false;
		if (map.get(item.id) === item) { map.delete(item.id); if (callback === "run") life.shortcuts.delete(item.id); owner.publish(); }
	};
}

function sidePanelMounter(owner: ActivationOwner, life: Lifecycle, mount: PluginRegisteredSidePanel["mount"], current: () => boolean, unavailable = "Side panel view is no longer available"): RegisteredSidePanelSource["mount"] {
	return (container, readContext, onError) => {
		if (!current()) return noop;
		const off = owner.mount(life.id, (child, signal) => {
			if (!current() || signal.aborted) return;
			const context = readContext(signal);
			if (!context) throw new Error(unavailable);
			return mount(child, context);
		}, container, onError);
		return off;
	};
}

export function registerSidePanel(owner: ActivationOwner, life: Lifecycle, panel: PluginRegisteredSidePanel): ReturnType<PluginFrontendContext["registerSidePanel"]> {
	const inert = { dispose() {} };
	if (!owner.current(life)) return { open: () => inert, dispose() {} };
	if (!isValidSidePanel(panel)) throw new Error("Invalid side panel registration: requires a route-safe ID, nonblank title and mount function");
	const { id, title } = panel;
	if (life.sidePanels.has(id)) throw new Error(`Duplicate side panel registration: ${id}`);
	const mount = panel.mount.bind(panel);
	const controller = new AbortController();
	const abort = () => controller.abort();
	life.controller.signal.addEventListener("abort", abort, { once: true });
	const current = () => owner.current(life) && !controller.signal.aborted && life.sidePanels.get(id) === source;
	const source: RegisteredSidePanelSource = Object.freeze({ pluginId: life.id, id, title, signal: controller.signal, mount: sidePanelMounter(owner, life, mount, current) });
	life.sidePanels.set(id, source); owner.publish();
	return {
		open: target => {
			if (!current()) return inert;
			if (!owner.host.openRegisteredSidePanel) throw new Error("Registered side panel host is unavailable");
			return owner.host.openRegisteredSidePanel(source, target);
		},
		dispose: () => {
			if (!current()) return;
			life.sidePanels.delete(id); controller.abort();
			life.controller.signal.removeEventListener("abort", abort);
			owner.host.pruneSidePanelIntents?.((pluginId, panelId) => pluginId !== life.id || panelId !== id);
			owner.publish();
		},
	};
}

export function registerPageWindow(owner: ActivationOwner, life: Lifecycle, window: PluginRegisteredPageWindow): ReturnType<PluginFrontendContext["registerPageWindow"]> {
	const inert = { dispose() {} };
	if (!owner.current(life)) return { open: () => inert, close() {}, dispose() {} };
	validatePageWindow(window);
	const { id, title, presentation = "floating", background, dockable = false, mount } = window;
	if (life.pageWindows.has(id)) throw new Error(`Duplicate plugin page window: ${id}`);
	const controller = new AbortController();
	const source: RegisteredPageWindowSource = Object.freeze({
		pluginId: life.id, id, title, presentation, background, dockable, signal: AbortSignal.any([controller.signal, life.controller.signal]),
		report: (error: unknown) => owner.report(life, error),
		mount: sidePanelMounter(owner, life, mount.bind(window), () => !source.signal.aborted, "Page window view is no longer available"),
	});
	const current = () => owner.current(life) && !source.signal.aborted && life.pageWindows.get(id) === source;
	life.pageWindows.set(id, source); owner.publish();
	return Object.freeze({
		open: (target?: PluginSurfaceTarget) => {
			if (!current()) return inert;
			if (!owner.host.openRegisteredPageWindow) throw new Error("No page window host is available");
			return owner.host.openRegisteredPageWindow(source, target);
		},
		close: (target?: PluginSurfaceTarget) => {
			if (!current()) return;
			if (!owner.host.closeRegisteredPageWindow) throw new Error("No page window host is available");
			owner.host.closeRegisteredPageWindow(source, target);
		},
		dispose: () => {
			if (!current()) return;
			life.pageWindows.delete(id);
			// Abort listeners can register and open the same ID synchronously.
			// Forget only the retired generation's layout, before they run.
			try { owner.host.prunePageWindowIntents?.((pluginId, windowId) => pluginId !== life.id || windowId !== id); }
			finally { controller.abort(); owner.publish(); }
		},
	});
}

export function placeAction(owner: ActivationOwner, life: Lifecycle, placement: Parameters<PluginFrontendContext["placeAction"]>[0]) {
	if (!owner.current(life)) return noop;
	validatePlacement(placement, life.actions);
	if (life.placements.has(placement.id)) throw new Error(`Duplicate plugin placement: ${placement.id}`);
	const owned = Object.freeze({ ...placement, ...(placement.location === "top-bar" ? {
		...(placement.sessions ? { sessions: [...placement.sessions] } : {}), ...(placement.views ? { views: [...placement.views] } : {}),
	} : {}) });
	life.placements.set(owned.id, owned); owner.publish();
	return () => { if (life.placements.get(owned.id) === owned) { life.placements.delete(owned.id); owner.publish(); } };
}

function topBarMounter(owner: ActivationOwner, life: Lifecycle, mount: (container: HTMLElement, context: PluginTopBarMountContext) => ReturnType<PluginView["mount"]>, mounts: Set<() => void>, current: () => boolean): RegisteredTopBarItem["mount"] {
	return (container, page: TopBarPage, readContext, onError) => {
		if (!current() || page.signal.aborted) return noop;
		const off = owner.mount(life.id, (child, signal) => {
			if (!current() || signal.aborted || page.signal.aborted) return;
			const unbind = bindPluginContentScope(child, signal, life.controller.signal);
			signal.addEventListener("abort", unbind, { once: true });
			return mount(child, Object.freeze({ signal, surfaceTarget: page.target,
				readContext: () => !signal.aborted && !page.signal.aborted && current() ? readContext() : undefined }));
		}, container, onError);
		const release = () => { mounts.delete(release); page.signal.removeEventListener("abort", release); off(); };
		mounts.add(release);
		page.signal.addEventListener("abort", release, { once: true });
		return release;
	};
}

export function registerTopBarItem(owner: ActivationOwner, life: Lifecycle, item: Parameters<PluginFrontendContext["registerTopBarItem"]>[0]) {
	if (!owner.current(life)) return noop;
	validateTopBarItem(item);
	const { id, label, width } = item;
	if (life.topBarItems.has(id)) throw new Error(`Duplicate top-bar item: ${id}`);
	const mount = item.mount.bind(item);
	const mounts = new Set<() => void>();
	const current = () => owner.current(life) && life.topBarItems.get(id) === source;
	const source: RegisteredTopBarItem = Object.freeze({ pluginId: life.id, key: `${life.id}/${id}`, label, width,
		sessions: Object.freeze([...(item.sessions ?? [])]), views: Object.freeze([...(item.views ?? [])]),
		mount: topBarMounter(owner, life, mount, mounts, current),
	});
	life.topBarItems.set(id, source); owner.publish();
	return () => {
		if (life.topBarItems.get(id) !== source) return;
		life.topBarItems.delete(id);
		for (const off of [...mounts]) off();
		owner.publish();
	};
}

const ALL_DASHBOARD_CARD_SIZES: readonly PluginDashboardCardSize[] = Object.freeze(["compact", "medium", "wide", "full"]);

function dashboardCardMounter(
	owner: ActivationOwner,
	life: Lifecycle,
	mount: PluginDashboardCard["mount"],
	mounts: Set<() => void>,
	current: () => boolean,
): RegisteredDashboardCard["mount"] {
	return (container, options, onError) => {
		if (!current()) return noop;
		const off = owner.mount(life.id, (child, signal) => {
			if (!current() || signal.aborted) return;
			const unbind = bindPluginContentScope(child, signal, life.controller.signal);
			signal.addEventListener("abort", unbind, { once: true });
			const context = {
				signal,
				get size() { return options.readSize(); },
				onSizeChange(listener: (size: PluginDashboardCardSize) => void) {
					if (signal.aborted) return noop;
					const unsubscribe = options.subscribeSize(next => {
						if (!signal.aborted && current()) listener(next);
					});
					signal.addEventListener("abort", unsubscribe, { once: true });
					return () => {
						signal.removeEventListener("abort", unsubscribe);
						unsubscribe();
					};
				},
			};
			return mount(child, context);
		}, container, onError);
		const release = () => { mounts.delete(release); off(); };
		mounts.add(release);
		return release;
	};
}

export function registerDashboardCard(owner: ActivationOwner, life: Lifecycle, card: PluginDashboardCard, pluginIcon?: string) {
	if (!owner.current(life)) return noop;
	validateDashboardCard(card);
	const { id, title, description } = card;
	if (life.dashboardCards.has(id)) throw new Error(`Duplicate dashboard card: ${id}`);
	const allowedSizes = Object.freeze(card.allowedSizes ? [...new Set(card.allowedSizes)] : [...ALL_DASHBOARD_CARD_SIZES]);
	const defaultSize: PluginDashboardCardSize = card.defaultSize ?? allowedSizes[0] ?? "compact";
	const mount = card.mount.bind(card);
	const mounts = new Set<() => void>();
	const current = () => owner.current(life) && life.dashboardCards.get(id) === source;
	const source: RegisteredDashboardCard = Object.freeze({
		pluginId: life.id,
		id,
		key: `${life.id}/${id}`,
		title,
		description,
		icon: card.icon ?? pluginIcon,
		defaultSize,
		allowedSizes,
		mount: dashboardCardMounter(owner, life, mount, mounts, current),
	});
	life.dashboardCards.set(id, source);
	owner.publish();
	return () => {
		if (life.dashboardCards.get(id) !== source) return;
		life.dashboardCards.delete(id);
		for (const off of [...mounts]) off();
		owner.publish();
	};
}

export function registerSubmissionInterceptor(owner: ActivationOwner, life: Lifecycle, pluginName: string, definition: PluginSubmissionInterceptor) {
	if (!owner.current(life)) return noop;
	const validated = preparePluginSubmissionInterceptor(definition);
	const interceptor = Object.freeze({ ...validated, intercept: definition.intercept.bind(definition), ...(definition.hasPendingInput ? { hasPendingInput: definition.hasPendingInput.bind(definition) } : {}) });
	if (life.submissionInterceptors.has(interceptor.id)) throw new Error(`Duplicate submission interceptor: ${interceptor.id}`);
	const controller = new AbortController();
	const abort = () => controller.abort();
	life.controller.signal.addEventListener("abort", abort, { once: true });
	const registration: SubmissionInterceptorRegistration = Object.freeze({ pluginId: life.id, pluginName, interceptor, signal: controller.signal,
		isCurrent: () => owner.current(life) && life.submissionInterceptors.get(interceptor.id) === registration,
		report: (error: unknown) => owner.report(life, error),
	});
	life.submissionInterceptors.set(interceptor.id, registration); owner.publish();
	return () => {
		if (life.submissionInterceptors.get(interceptor.id) !== registration) return;
		life.submissionInterceptors.delete(interceptor.id); controller.abort();
		life.controller.signal.removeEventListener("abort", abort); owner.publish();
	};
}

export function registerSettings(owner: ActivationOwner, life: Lifecycle, settings: PluginSettingsRegistration): (() => void) | { update(next: Partial<import("@/src/core").PluginSettingsSchema>): void; dispose(): void } {
	if (!owner.current(life)) return typeof settings === "function" ? noop : { update() {}, dispose() {} };
	if (typeof settings !== "function") validateSettingsSchema(settings);
	if (life.settings) throw new Error("Plugin settings are already registered");
	let owned = settings;
	life.settings = owned; owner.publish();
	let registered = true;
	const dispose = () => {
		if (!registered) return;
		registered = false;
		if (life.settings === owned) { life.settings = undefined; owner.publish(); }
	};
	if (typeof settings === "function") return dispose;
	return {
		update: (next: Partial<import("@/src/core").PluginSettingsSchema>) => {
			if (!registered || !owner.current(life) || life.settings !== owned) return;
			const schema = { ...owned, ...next };
			validateSettingsSchema(schema);
			owned = schema; life.settings = schema; owner.publish();
		},
		dispose,
	};
}
