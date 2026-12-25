"use client";

import type { ComponentType, ReactNode } from "react";
import type { PluginUi } from "@/src/core";
import type { FloatingFrame } from "./floating-window-geometry";
import type { PanelIntent } from "./right-panel-layout";
import type { RegisteredPageWindowSource } from "./plugin-manager";
import type { SurfaceBoundary } from "./plugin-surface-targets";
import type { CloseOutcome, InteractionLayersController } from "./interaction-layers";
import type { DockablePageWidget } from "./dockable-page-widget";

export const openRegisteredWidget = Symbol();

export interface RegisteredWindowPresentation {
	boundary: SurfaceBoundary;
	passive: boolean;
	pinned?: PanelIntent;
	frame?: FloatingFrame;
	intent(frame?: FloatingFrame): PanelIntent;
	commitFrame(frame: FloatingFrame): void;
	close(): void;
	failed(): void;
}

export interface PluginUiFactoryOptions {
	signal: AbortSignal;
	pluginId?: string;
	onError?: (error: unknown) => void;
}

export interface PluginUiRuntime {
	target: HTMLElement;
	signal: AbortSignal;
	activation: AbortSignal;
	report(error: unknown): void;
	dispose(): void;
	closePanel?(): void;
	beforeDispose?: { current?: () => void };
	dock?: DockablePageWidget;
	anchor?: HTMLElement;
	closePageWidget?(): CloseOutcome;
	onRenderError?(): void;
}

export interface WidgetEntry {
	id: number;
	surface: boolean;
	target: HTMLElement;
	props: unknown;
	runtime: PluginUiRuntime;
	render(props: never, runtime: PluginUiRuntime): ReactNode;
}

export type PluginUiWithInternal = PluginUi & {
	[openRegisteredWidget](source: RegisteredPageWindowSource, presentation: RegisteredWindowPresentation): { dispose(): void };
};

export interface PluginUiHostBridge {
	mountRegisteredWindow(source: RegisteredPageWindowSource, presentation: RegisteredWindowPresentation): { dispose(): void };
	createUi(options: PluginUiFactoryOptions): PluginUiWithInternal;
}

export type PluginUiHostFactory = (internals: {
	getSnapshot(): readonly WidgetEntry[];
	setSnapshot(next: readonly WidgetEntry[]): void;
	publish(): void;
	getInteractions(): InteractionLayersController | null;
}) => PluginUiHostBridge;

let defaultHostFactory: PluginUiHostFactory | null = null;
let defaultHostComponent: ComponentType<{ store: PluginUiStore }> | null = null;
const pendingStores = new Set<(factory: PluginUiHostFactory) => void>();

/** Registered by components/plugin-ui-host.tsx when it loads so the store
 *  module stays free of heavy widget, markdown, and syntax-highlighting imports. */
export function registerDefaultPluginUiHost(
	factory: PluginUiHostFactory,
	component?: ComponentType<{ store: PluginUiStore }>,
) {
	defaultHostFactory = factory;
	if (component) defaultHostComponent = component;
	for (const attach of [...pendingStores]) {
		pendingStores.delete(attach);
		attach(factory);
	}
}

export function getDefaultPluginUiHostComponent(): ComponentType<{ store: PluginUiStore }> | null {
	return defaultHostComponent;
}

/** Imperative plugin calls become portals in the host tree, never isolated React roots. */
export function createPluginUiStore() {
	let snapshot: readonly WidgetEntry[] = [];
	let interactions: InteractionLayersController | null = null;
	let bridge: PluginUiHostBridge | null = null;
	const listeners = new Set<() => void>();
	const publish = () => { for (const listener of listeners) listener(); };
	const internals = {
		getSnapshot: () => snapshot,
		setSnapshot: (next: readonly WidgetEntry[]) => { snapshot = next; },
		publish,
		getInteractions: () => interactions,
	};
	const readyWaiters: Array<(host: PluginUiHostBridge) => void> = [];
	const ensureBridge = (): PluginUiHostBridge | null => {
		if (!bridge && defaultHostFactory) attachHost(defaultHostFactory);
		return bridge;
	};
	const attachHost = (factory: PluginUiHostFactory) => {
		if (bridge) return bridge;
		bridge = factory(internals);
		pendingStores.delete(attachHost);
		for (const waiter of readyWaiters.splice(0)) waiter(bridge);
		return bridge;
	};
	if (defaultHostFactory) {
		attachHost(defaultHostFactory);
	} else {
		pendingStores.add(attachHost);
	}
	const waitForBridge = (): Promise<PluginUiHostBridge> => {
		const active = ensureBridge();
		if (active) return Promise.resolve(active);
		return new Promise(resolve => { readyWaiters.push(resolve); });
	};
	const deferFocusable = <Props>(
		hostUi: Promise<PluginUiWithInternal>,
		options: PluginUiFactoryOptions,
		mountOptions: { signal: AbortSignal },
		invoke: (host: PluginUiWithInternal) => { update(next: Partial<Props>): void; focus(): void; dispose(): void },
	) => {
		if (options.signal.aborted || mountOptions.signal.aborted) {
			return { update() {}, focus() {}, dispose() {} };
		}
		let disposed = false;
		let inner: { update(next: Partial<Props>): void; focus(): void; dispose(): void } | null = null;
		let pendingUpdate: Partial<Props> | undefined;
		let hasUpdate = false;
		void hostUi.then(host => {
			if (disposed || options.signal.aborted || mountOptions.signal.aborted) return;
			inner = invoke(host);
			if (hasUpdate) inner.update(pendingUpdate!);
		});
		return {
			update(next: Partial<Props>) {
				if (disposed) return;
				if (inner) inner.update(next);
				else { pendingUpdate = pendingUpdate ? { ...pendingUpdate, ...next } : next; hasUpdate = true; }
			},
			focus() { inner?.focus(); },
			dispose() { disposed = true; inner?.dispose(); },
		};
	};
	const queueUntilReady = <T extends (...args: never[]) => { update?: (next: never) => void; dispose(): void }>(
		invoke: (host: PluginUiWithInternal) => ReturnType<T>,
	) => {
		let cancelled = false;
		let handle: { update?: (next: never) => void; dispose(): void } | null = null;
		let pendingUpdate: never | undefined;
		let hasUpdate = false;
		return {
			run: (hostPromise: Promise<PluginUiWithInternal>) => {
				void hostPromise.then(host => {
					if (cancelled) return;
					const created = invoke(host);
					handle = created;
					if (hasUpdate && created.update) created.update(pendingUpdate as never);
				});
			},
			handle: {
				update(next: never) {
					if (cancelled) return;
					if (handle?.update) handle.update(next);
					else { pendingUpdate = next; hasUpdate = true; }
				},
				dispose() {
					cancelled = true;
					handle?.dispose();
				},
			},
		};
	};
	const store = {
		subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
		getSnapshot() { return snapshot; },
		bindInteractions(controller: InteractionLayersController | null) {
			interactions = controller;
			return () => { if (interactions === controller) interactions = null; };
		},
		attachHost,
		mountRegisteredWindow(source: RegisteredPageWindowSource, presentation: RegisteredWindowPresentation): { dispose(): void } {
			const active = ensureBridge();
			if (active) return active.mountRegisteredWindow(source, presentation);
			let disposed = false;
			let inner: { dispose(): void } | null = null;
			void waitForBridge().then(host => {
				if (disposed || source.signal.aborted) return;
				inner = host.mountRegisteredWindow(source, presentation);
			});
			return {
				dispose() {
					disposed = true;
					inner?.dispose();
				},
			};
		},
		createUi(options: PluginUiFactoryOptions): PluginUiWithInternal {
			const active = ensureBridge();
			if (active) return active.createUi(options);
			const hostUi = waitForBridge().then(host => host.createUi(options));
			const defer = <K extends keyof PluginUiWithInternal>(key: K) =>
				((...args: never[]) => {
					if (options.signal.aborted) return { update() {}, dispose() {} };
					const queued = queueUntilReady(host => (host[key] as (...a: never[]) => { update?: (next: never) => void; dispose(): void })(...args));
					queued.run(hostUi);
					return queued.handle;
				}) as PluginUiWithInternal[K];
			return {
				[openRegisteredWidget]: defer(openRegisteredWidget),
				registerEditorTabHandler: (...args) => {
					let disposed = false;
					let inner: { dispose(): void } | null = null;
					void hostUi.then(host => {
						if (disposed || options.signal.aborted) return;
						inner = host.registerEditorTabHandler(...args);
					});
					return { dispose() { disposed = true; inner?.dispose(); } };
				},
				mountModelPicker: defer("mountModelPicker"),
				mountThinkingPicker: defer("mountThinkingPicker"),
				mountKnowledgePicker: defer("mountKnowledgePicker"),
				mountComposer: defer("mountComposer"),
				mountStandardComposer: defer("mountStandardComposer"),
				mountDictation: (target, props, mountOptions) => {
					if (options.signal.aborted) {
						return { update() {}, dispose() {}, toggle() {}, cancel() {}, finish: () => Promise.resolve(), getLevel: () => 0 };
					}
					let disposed = false;
					let inner: ReturnType<PluginUi["mountDictation"]> | null = null;
					void hostUi.then(host => {
						if (disposed || mountOptions.signal.aborted) return;
						inner = host.mountDictation(target, props, mountOptions);
					});
					return {
						update: next => inner?.update(next),
						toggle: () => inner?.toggle(),
						cancel: () => inner?.cancel(),
						finish: () => inner?.finish() ?? Promise.resolve(),
						getLevel: () => inner?.getLevel() ?? 0,
						dispose: () => { disposed = true; inner?.dispose(); },
					};
				},
				mountButton: defer("mountButton"),
				mountBadge: defer("mountBadge"),
				mountToggle: (target, props, mountOptions) => deferFocusable(hostUi, options, mountOptions, host => host.mountToggle(target, props, mountOptions)),
				mountSelect: (target, props, mountOptions) => deferFocusable(hostUi, options, mountOptions, host => host.mountSelect(target, props, mountOptions)),
				mountSlider: (target, props, mountOptions) => deferFocusable(hostUi, options, mountOptions, host => host.mountSlider(target, props, mountOptions)),
				mountSegmentedControl: (target, props, mountOptions) => deferFocusable(hostUi, options, mountOptions, host => host.mountSegmentedControl(target, props, mountOptions)),
				mountCheckbox: (target, props, mountOptions) => deferFocusable(hostUi, options, mountOptions, host => host.mountCheckbox(target, props, mountOptions)),
				mountInput: (target, props, mountOptions) => deferFocusable(hostUi, options, mountOptions, host => host.mountInput(target, props, mountOptions)),
				mountTextarea: (target, props, mountOptions) => deferFocusable(hostUi, options, mountOptions, host => host.mountTextarea(target, props, mountOptions)),
				mountDisclosure: (target, props, mountOptions) => deferFocusable(hostUi, options, mountOptions, host => host.mountDisclosure(target, props, mountOptions)),
				mountOptionList: (target, props, mountOptions) => deferFocusable(hostUi, options, mountOptions, host => host.mountOptionList(target, props, mountOptions)),
				mountAnsweredOptions: defer("mountAnsweredOptions"),
				mountConfidencePicker: (target, props, mountOptions) => deferFocusable(hostUi, options, mountOptions, host => host.mountConfidencePicker(target, props, mountOptions)),
				mountConfidenceReadout: defer("mountConfidenceReadout"),
				mountSettingsRows: defer("mountSettingsRows"),
				mountMarkdown: defer("mountMarkdown"),
				highlightCode: (props, highlightOptions) => hostUi.then(host => host.highlightCode(props, highlightOptions)),
				mountTree: defer("mountTree"),
				mountWorkerResult: defer("mountWorkerResult"),
				openMenu: defer("openMenu"),
				openPopover: defer("openPopover"),
				openDialog: defer("openDialog"),
				openSurface: defer("openSurface"),
				openFloatingWindow: defer("openFloatingWindow"),
				openSidePanel: defer("openSidePanel"),
			};
		},
	};
	return store;
}

export type PluginUiStore = ReturnType<typeof createPluginUiStore>;
