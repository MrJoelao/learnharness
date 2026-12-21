"use client";

import { Component, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import type { PluginDialogProps, PluginMenuProps } from "@/src/core";
import { HostDialog } from "@/components/host-dialog";
import { MenuShell } from "@/components/menu-shell";
import { isInteractionElementVisible, useInteractionLayers, type CloseOutcome, type CloseReason } from "@/components/interaction-layers";
import { bindPluginContentScope } from "./plugin-content-scope";
import { invoke, type Runtime } from "./plugin-ui-mount";

export class WidgetErrorBoundary extends Component<{ children: ReactNode; runtime: Runtime }, { failed: boolean }> {
	state = { failed: false };
	static getDerivedStateFromError() { return { failed: true }; }
	componentDidCatch(error: unknown) { this.props.runtime.report(error); this.props.runtime.dispose(); }
	render() { return this.state.failed ? null : this.props.children; }
}

export function PluginMenu({ anchor, items, label, preferredSide = "down", closeMenu, runtime }: PluginMenuProps & { anchor: HTMLElement; runtime: Runtime; closeMenu(): boolean }) {
	const root = useRef<HTMLDivElement>(null);
	const anchorRef = useRef(anchor);
	const controller = useInteractionLayers();
	const close = (reason: CloseReason = "action"): CloseOutcome => {
		if (!closeMenu()) return "closed";
		const owner = controller.ownerOf(anchor);
		if (reason === "escape" && isInteractionElementVisible(anchor) && (!owner || controller.isLayerEligible(owner.id))) anchor.focus();
		return "closed";
	};
	useEffect(() => {
		const pointer = (event: PointerEvent) => {
			if (!controller.isElementEligible(root.current)) return;
			if (event.target instanceof Node && !root.current?.contains(event.target) && !anchor.contains(event.target)) close("outside");
		};
		document.addEventListener("pointerdown", pointer);
		return () => document.removeEventListener("pointerdown", pointer);
	});
	return <MenuShell anchorRef={anchorRef} testid="plugin-menu" onClose={close} preferredSide={preferredSide} menuClass="flex w-56 flex-col gap-0.5 rounded-xl border lh-surface-raised p-2 text-xs">
		<div ref={root} role="menu" aria-label={label}>{items.map((item) => <button type="button" role="menuitem" key={item.key} disabled={item.disabled}
			className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-card-foreground transition-colors hover:bg-muted disabled:opacity-40"
			onClick={() => {
				try { void Promise.resolve(item.onSelect()).then(() => close()).catch(runtime.report); } catch (error) { runtime.report(error); }
			}}>{typeof item.icon === "string" && item.icon.trim() && <span data-slot="menu-item-icon" aria-hidden="true" className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground [&>svg]:size-4" dangerouslySetInnerHTML={{ __html: item.icon }} />}{item.label}</button>)}</div>
	</MenuShell>;
}

type Cleanup = void | (() => void);
interface ContentState { cleaned: boolean; cleanup: Cleanup }

function attempt(fn: Cleanup, report: Runtime["report"]) {
	try { fn?.(); } catch (error) { report(error); }
}

function startContent(content: PluginDialogProps["content"], host: HTMLElement, signal: AbortSignal, state: ContentState, report: Runtime["report"]) {
	if (typeof content !== "function") { host.append(content); return; }
	try {
		void Promise.resolve(content(host, signal)).then((result) => {
			if (state.cleaned) attempt(result, report);
			else state.cleanup = result;
		}).catch(report);
	} catch (error) { report(error); }
}

export function PluginContent({ content, runtime, className }: Pick<PluginDialogProps, "content"> & { runtime: Runtime; className?: string }) {
	const root = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const host = root.current!;
		const scope = new AbortController();
		const unbind = bindPluginContentScope(host, scope.signal);
		const state: ContentState = { cleaned: false, cleanup: undefined };
		const dispose = () => {
			if (state.cleaned) return;
			state.cleaned = true; scope.abort();
			attempt(state.cleanup, runtime.report);
			unbind();
			root.current?.replaceChildren();
		};
		runtime.signal.addEventListener("abort", dispose, { once: true });
		if (runtime.signal.aborted) dispose();
		else startContent(content, host, scope.signal, state, runtime.report);
		return () => { runtime.signal.removeEventListener("abort", dispose); dispose(); };
	}, [content, runtime]);
	return <div ref={root} className={className} />;
}

export function renderContentWith(runtime: Runtime) {
	return (content: PluginDialogProps["content"]) => <PluginContent content={content} runtime={runtime} />;
}

export function PluginDialog({ title, content, onClose, runtime, opener }: PluginDialogProps & { runtime: Runtime; opener: HTMLElement | null }) {
	const controller = useInteractionLayers();
	const ownerId = useRef(controller.ownerOf(opener)?.id ?? null);
	const closing = useRef(false);
	const latestOnClose = useRef(onClose);
	latestOnClose.current = onClose;
	const close = (): CloseOutcome => {
		if (closing.current || runtime.signal.aborted) return "closed";
		closing.current = true;
		invoke(latestOnClose.current, runtime.report);
		runtime.dispose();
		return "closed";
	};
	return <HostDialog open onClose={close} ownerId={ownerId.current} aria-label={title}
		backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center lh-scrim" }}
		frame={<div data-plugin-ui-dialog="" tabIndex={-1} className="relative mx-4 flex max-h-[85vh] supports-[height:1dvh]:max-h-[85dvh] w-full max-w-lg flex-col overflow-hidden rounded-xl border lh-surface-raised shadow-lg outline-none" />}>
		<div data-plugin-ui-dialog-scroll="" className="min-h-0 overflow-y-auto p-5">
			<PluginContent content={content} runtime={runtime} />
		</div>
		<button type="button" aria-label="Close dialog" title="Close" onClick={close}
			className="absolute right-2 top-2 z-10 size-7 rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
			<svg viewBox="0 0 16 16" className="mx-auto size-3.5" fill="none" stroke="currentColor" strokeWidth="1.5">
				<path d="M4 4l8 8M12 4l-8 8" />
			</svg>
		</button>
	</HostDialog>;
}
