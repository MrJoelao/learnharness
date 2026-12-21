import type { ReactNode } from "react";
import type { PluginSidePanelProps, PluginWidgetHandle, PluginWidgetOptions } from "@/src/core";
import type { CloseOutcome, InteractionLayersController } from "@/components/interaction-layers";
import type { RightPanelState } from "./right-panel-state";
import { createProtector } from "./plugin-ui-protect";

export interface Runtime {
	target: HTMLElement;
	signal: AbortSignal;
	report(error: unknown): void;
	dispose(): void;
	closePanel?(): void;
}
export interface WidgetEntry {
	id: number;
	surface: boolean;
	target: HTMLElement;
	props: unknown;
	runtime: Runtime;
	render(props: never, runtime: Runtime): ReactNode;
}

export function invoke(callback: (() => void | Promise<void>) | undefined, report: Runtime["report"]) {
	try { void Promise.resolve(callback?.()).catch(report); } catch (error) { report(error); }
}

/** Portal entries rendered by PluginUiHost; owns identity, ordering and subscriptions. */
export class WidgetStore {
	private serial = 0;
	private snapshot: readonly WidgetEntry[] = [];
	private readonly listeners = new Set<() => void>();
	interactions: InteractionLayersController | null = null;

	subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
	getSnapshot = () => this.snapshot;
	bindInteractions = (controller: InteractionLayersController | null) => {
		this.interactions = controller;
		return () => { if (this.interactions === controller) this.interactions = null; };
	};
	publish = () => { for (const listener of this.listeners) listener(); };
	nextId() { return ++this.serial; }
	add(entry: WidgetEntry) { this.snapshot = [...this.snapshot, entry]; }
	remove(id: number) { this.snapshot = this.snapshot.filter(entry => entry.id !== id); }
	replace(entry: WidgetEntry) { this.snapshot = this.snapshot.map(item => item.id === entry.id ? entry : item); }
	/** Innermost surface or right-panel entry containing the anchor. */
	surfaceOwnerOf(anchor: HTMLElement) {
		return [...this.snapshot].reverse().find(entry => (entry.surface || entry.target.hasAttribute("data-right-panel-entry")) && entry.target.contains(anchor));
	}
}

/** Per createUi owner: identity is this owner's exact element, not a plugin id or selector. */
export interface UiContext {
	store: WidgetStore;
	lifetime: AbortSignal;
	pluginId?: string;
	report(error: unknown): void;
	menus: WeakMap<HTMLElement, { close(): boolean }>;
	popovers: WeakMap<HTMLElement, () => CloseOutcome>;
}

export interface PanelSpec<Props> {
	state: RightPanelState;
	title(props: Props): string;
	onClose(props: Props): PluginSidePanelProps["onClose"];
	signal: AbortSignal;
}

export interface MountSpec<Props> {
	render(props: Props, runtime: Runtime): ReactNode;
	/** Extra scope that also disposes the widget. */
	nativeSignal?: AbortSignal;
	surface?: boolean;
	validate?(props: Props): void;
	contentRecords?: readonly string[];
	onMount?(runtime: Runtime, current: () => Props): void;
	admitChange?(props: Props, value: unknown): boolean;
	panel?: PanelSpec<Props>;
}

class MountedWidget<Props> {
	private readonly scope = new AbortController();
	private readonly target: HTMLElement;
	private readonly id: number;
	private readonly panelId: string;
	private readonly signals: AbortSignal[];
	private readonly protect: (value: unknown) => unknown;
	private readonly runtime: Runtime;
	private current: Props;
	private disposed = false;

	constructor(private readonly ctx: UiContext, private readonly container: HTMLElement, props: Props, options: PluginWidgetOptions, private readonly spec: MountSpec<Props>) {
		this.target = container.ownerDocument.createElement("div");
		this.target.dataset.pluginUiWidget = "";
		// Surface portal wrappers are transparent to the shared local paint stack.
		if (spec.surface) this.target.style.display = "contents";
		this.current = props;
		this.id = ctx.store.nextId();
		this.panelId = `plugin-panel-${this.id}`;
		this.signals = [ctx.lifetime, options.signal, spec.nativeSignal].filter((signal): signal is AbortSignal => !!signal);
		this.runtime = { target: this.target, signal: this.scope.signal, report: ctx.report, dispose: this.dispose };
		if (spec.panel) this.runtime.closePanel = this.makeClosePanel(spec.panel);
		this.protect = createProtector({ current: () => this.current, aborted: () => this.scope.signal.aborted, contentRecords: spec.contentRecords ?? [], admitChange: spec.admitChange });
	}

	dispose = () => {
		if (this.disposed) return;
		this.disposed = true;
		for (const signal of this.signals) signal.removeEventListener("abort", this.dispose);
		const { panel } = this.spec;
		panel?.state.remove(this.panelId, !panel.signal.aborted);
		this.scope.abort();
		this.ctx.store.remove(this.id);
		this.target.remove();
		this.ctx.store.publish();
	};

	private makeClosePanel(panel: PanelSpec<Props>) {
		let closing = false;
		return () => {
			if (closing || this.disposed) return;
			closing = true;
			invoke(panel.onClose(this.current), this.ctx.report);
			this.dispose();
		};
	}

	private entry(): WidgetEntry {
		return { id: this.id, surface: !!this.spec.surface, target: this.target, props: this.protect(this.current), runtime: this.runtime, render: this.spec.render as WidgetEntry["render"] };
	}

	private registerPanel(panel: PanelSpec<Props>, close: () => void) {
		this.target.className = "relative flex min-h-0 min-w-0 flex-1 flex-col outline-none";
		this.target.tabIndex = -1;
		this.target.dataset.rightPanelEntry = "";
		const opener = this.container.ownerDocument.activeElement;
		panel.state.add({ id: this.panelId, title: panel.title(this.current), root: this.target, opener: opener instanceof HTMLElement ? opener : null, close });
	}

	start() {
		if (this.signals.some(signal => signal.aborted)) {
			this.disposed = true;
			this.scope.abort();
			return;
		}
		this.spec.validate?.(this.current);
		this.spec.onMount?.(this.runtime, () => this.current);
		this.container.append(this.target);
		for (const signal of this.signals) signal.addEventListener("abort", this.dispose, { once: true });
		this.ctx.store.add(this.entry());
		const { panel } = this.spec;
		if (panel && this.runtime.closePanel) this.registerPanel(panel, this.runtime.closePanel);
		this.ctx.store.publish();
	}

	update(next: Partial<Props>) {
		if (this.disposed) return;
		const updated = { ...this.current, ...next };
		this.spec.validate?.(updated);
		this.current = updated;
		this.spec.panel?.state.update(this.panelId, this.spec.panel.title(this.current));
		this.ctx.store.replace(this.entry());
		this.ctx.store.publish();
	}
}

export function mount<Props>(ctx: UiContext, container: HTMLElement, props: Props, options: PluginWidgetOptions, spec: MountSpec<Props>): PluginWidgetHandle<Props> {
	const widget = new MountedWidget(ctx, container, props, options, spec);
	widget.start();
	return { update: next => widget.update(next), dispose: widget.dispose };
}
