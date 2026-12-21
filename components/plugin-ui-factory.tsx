"use client";

import type { ReactNode } from "react";
import type { PluginDictationProps, PluginFocusableWidgetHandle, PluginSelectProps, PluginSidePanelProps, PluginSurfaceProps, PluginSurfaceTarget, PluginUi, PluginWidgetHandle, PluginWidgetOptions } from "@/src/core";
import { PluginToggle, PluginSelect, PluginSlider, PluginSegmentedControl, PluginCheckbox, PluginInput, PluginTextarea, PluginDisclosure,
	PluginOptionList, PluginAnsweredOptions, PluginConfidencePicker, PluginConfidenceReadout, PluginWidgetFocus,
	validateToggle, validateSelect, validateSlider, validateCheckbox, validateInput, validateTextarea, validateDisclosure,
	validateOptionList, validateAnsweredOptions, validateConfidencePicker, validateConfidenceReadout } from "./plugin-ui-controls";
import type { Dictation } from "@/components/dictation";
import { PluginComposer, PluginDictation, PluginStandardComposer } from "@/components/plugin-composer";
import { PluginModelPicker, PluginThinkingPicker } from "@/components/plugin-model-picker";
import { PluginKnowledgePicker } from "@/components/plugin-knowledge-picker";
import { PluginSettingsRows } from "@/components/plugin-settings-rows";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { validateBadge } from "./plugin-badge";
import { PluginWorkerResultSurface } from "@/components/plugin-worker-result";
import { HostMarkdown } from "@/components/host-markdown";
import { PluginTree, validatePluginTree } from "@/components/plugin-tree";
import { AnchoredPopover } from "./anchored-popover";
import { anchorContentScope } from "./plugin-content-scope";
import { findCurrentSurfaceBoundary, requireSurfaceBoundary } from "./plugin-surface-targets";
import { PluginSurface } from "./plugin-surface-shell";
import { onRightPanelEntryHidden } from "./right-panel-state";
import { isInteractionElementVisible, type CloseOutcome, type InteractionLayersController } from "@/components/interaction-layers";
import { invoke, mount, type MountSpec, type Runtime, type UiContext } from "./plugin-ui-mount";
import { PluginContent, PluginDialog, PluginMenu, renderContentWith } from "./plugin-ui-widgets";
import { validateButton, validatePopover, validateSidePanel, validateSurfaceBackground } from "./plugin-ui-validation";

const HIDDEN_PANEL = "[data-right-panel][hidden], [data-right-panel-entry][hidden]";
const SPACE_KEYS = [" "];
const RANGE_KEYS = [...SPACE_KEYS, "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
const OPTION_KEYS = [...SPACE_KEYS, "ArrowUp", "ArrowDown"];

function inertHandle<Props>(): PluginWidgetHandle<Props> { return { update() {}, dispose() {} }; }
const isDead = (ctx: UiContext, options: PluginWidgetOptions) => ctx.lifetime.aborted || options.signal.aborted;

function orderedChoiceKeys<T>(options: readonly T[], key: (option: T) => string, eligible: (option: T) => boolean, selected: (option: T) => boolean): string[] {
	const enabled = options.filter(eligible);
	return [...enabled.filter(selected), ...enabled.filter(option => !selected(option))].map(key);
}
const isEnabledOption = (props: { options: readonly { value: string; disabled?: boolean }[] }, value: unknown) =>
	props.options.some(option => option.value === value && !option.disabled);

/** A plain controlled widget: props in, rendered portal out. */
const plain = <Props,>(ctx: UiContext, render: MountSpec<Props>["render"], extra: Omit<MountSpec<Props>, "render"> = {}) =>
	(target: HTMLElement, props: Props, options: PluginWidgetOptions) => mount(ctx, target, props, options, { render, ...extra });

interface FocusSpec<Props> {
	render(props: Props, runtime: Runtime, current: () => Props): ReactNode;
	validate(props: Props): void;
	selector: string;
	localKeys?: string[];
	choice?: { attribute: string; order(props: Props): readonly string[] };
	admitValue?(props: Props, value: unknown): boolean;
}

function focusable<Props extends { disabled?: boolean }>(ctx: UiContext, container: HTMLElement, props: Props, options: PluginWidgetOptions, spec: FocusSpec<Props>): PluginFocusableWidgetHandle<Props> {
	let current = () => props;
	const focus = { current: null as (() => void) | null };
	const disabled = () => !!current().disabled;
	const { choice } = spec;
	// Props are accepted synchronously; React may not yet have committed.
	// Resolve choice identity/order from accepted props, then find only
	// currently rendered, eligible elements with those identities.
	const orderedCandidates = choice && ((elements: HTMLElement[]) => {
		const byKey = new Map(elements.map(element => [element.getAttribute(choice.attribute), element]));
		return choice.order(current()).flatMap(key => byKey.get(key) ?? []);
	});
	const handle = mount(ctx, container, props, options, {
		render: (props, runtime) => <PluginWidgetFocus target={runtime.target} selector={spec.selector}
			orderedCandidates={orderedCandidates} localKeys={spec.localKeys ?? SPACE_KEYS} action={focus} disabled={disabled}>{spec.render(props, runtime, current)}</PluginWidgetFocus>,
		validate: spec.validate,
		onMount: (runtime, getCurrent) => {
			current = getCurrent;
			runtime.signal.addEventListener("abort", () => { focus.current = null; }, { once: true });
		},
		admitChange: (props, value) => !props.disabled && (!spec.admitValue || spec.admitValue(props, value)),
	});
	return { ...handle, focus() { focus.current?.(); } };
}
const control = <Props extends { disabled?: boolean }>(ctx: UiContext, spec: FocusSpec<Props>) =>
	(target: HTMLElement, props: Props, options: PluginWidgetOptions) => focusable(ctx, target, props, options, spec);

function pickerWidgets(ctx: UiContext): Pick<PluginUi, "mountModelPicker" | "mountThinkingPicker" | "mountKnowledgePicker" | "mountComposer" | "mountStandardComposer" | "mountDictation"> {
	return {
		mountModelPicker: plain(ctx, (props, runtime) => <PluginModelPicker {...props} onError={runtime.report} />),
		mountThinkingPicker: plain(ctx, (props, runtime) => <PluginThinkingPicker {...props} onError={runtime.report} />),
		mountKnowledgePicker: plain(ctx, (props, runtime) => <PluginKnowledgePicker {...props} signal={runtime.signal} onError={runtime.report} />),
		mountComposer: plain(ctx, (props, runtime) => <PluginComposer {...props} onError={runtime.report} />),
		mountStandardComposer: plain(ctx, (props, runtime) => <PluginStandardComposer {...props} signal={runtime.signal} onError={runtime.report} />),
		mountDictation: (target, props, options) => {
			const actions: { current: Dictation | null } = { current: null };
			const handle = plain<PluginDictationProps>(ctx, (props, runtime) => <PluginDictation {...props} actionRef={actions} signal={runtime.signal} onError={runtime.report} />)(target, props, options);
			const usable = () => !isDead(ctx, options) && !target.closest(HIDDEN_PANEL);
			return { ...handle,
				toggle: () => { if (usable()) actions.current?.toggle(); },
				cancel: () => actions.current?.cancel(),
				finish: () => actions.current?.finish() ?? Promise.resolve(),
				getLevel: () => actions.current?.levelRef.current ?? 0,
				dispose: () => { actions.current?.cancel(); actions.current = null; handle.dispose(); },
			};
		},
	};
}

function displayWidgets(ctx: UiContext): Pick<PluginUi, "mountButton" | "mountBadge" | "mountAnsweredOptions" | "mountConfidenceReadout" | "mountSettingsRows" | "mountMarkdown" | "mountTree" | "mountWorkerResult"> {
	return {
		mountButton: plain(ctx, (props, runtime) => <Button type="button"
			variant={props.variant} colors={props.colors} size={props.size} disabled={props.disabled} title={props.title}
			aria-label={props.iconOnly ? props.label : undefined} onClick={() => invoke(props.onClick, runtime.report)}>
			{props.icon && <span data-slot="button-icon" aria-hidden="true" className="inline-flex shrink-0 items-center justify-center" dangerouslySetInnerHTML={{ __html: props.icon }} />}
			{!props.iconOnly && props.label}
		</Button>, { validate: validateButton }),
		mountBadge: plain(ctx, props => <StatusBadge {...props} />, { validate: validateBadge }),
		mountAnsweredOptions: plain(ctx, (props, runtime) => <PluginAnsweredOptions {...props} renderContent={renderContentWith(runtime)} />, { validate: validateAnsweredOptions }),
		mountConfidenceReadout: plain(ctx, props => <PluginConfidenceReadout {...props} />, { validate: validateConfidenceReadout }),
		mountSettingsRows: plain(ctx, (schema, runtime) => <PluginSettingsRows schema={schema} onError={runtime.report} />),
		mountMarkdown: plain(ctx, props => <HostMarkdown text={props.text} />),
		mountTree: plain(ctx, (tree, runtime) => <PluginTree {...tree} signal={runtime.signal} onError={runtime.report} renderContent={renderContentWith(runtime)} />,
			{ validate: validatePluginTree, contentRecords: ["cells"] }),
		mountWorkerResult: plain(ctx, (props, runtime) => <PluginWorkerResultSurface label={props.label} status={props.status} text={props.text} presentation={props.presentation}>
			{props.content && <PluginContent content={props.content} runtime={runtime} />}
		</PluginWorkerResultSurface>),
	};
}

function controlWidgets(ctx: UiContext): Pick<PluginUi, "mountToggle" | "mountSelect" | "mountSlider" | "mountSegmentedControl" | "mountCheckbox" | "mountInput" | "mountTextarea" | "mountDisclosure" | "mountOptionList" | "mountConfidencePicker"> {
	return {
		mountToggle: control(ctx, { render: (props, runtime) => <PluginToggle {...props} report={runtime.report} />, validate: validateToggle, selector: 'button[role="switch"]' }),
		mountSelect: control<PluginSelectProps>(ctx, { render: (props, runtime) => <PluginSelect {...props} report={runtime.report} />, validate: validateSelect, selector: "button[data-thin-select]", localKeys: RANGE_KEYS, admitValue: isEnabledOption }),
		mountSlider: control(ctx, { render: (props, runtime) => <PluginSlider {...props} report={runtime.report} />, validate: validateSlider, selector: 'input[type="range"]', localKeys: RANGE_KEYS }),
		mountSegmentedControl: control<PluginSelectProps>(ctx, {
			render: (props, runtime) => <PluginSegmentedControl {...props} report={runtime.report} />, validate: validateSelect, selector: 'button[role="radio"]', localKeys: RANGE_KEYS,
			choice: { attribute: "data-option-value", order: props => orderedChoiceKeys(props.options, option => option.value, option => !option.disabled, option => option.value === props.value) },
			admitValue: isEnabledOption,
		}),
		mountCheckbox: control(ctx, { render: (props, runtime) => <PluginCheckbox {...props} report={runtime.report} />, validate: validateCheckbox, selector: 'input[type="checkbox"]' }),
		mountInput: control(ctx, { render: (props, runtime) => <PluginInput {...props} report={runtime.report} />, validate: validateInput, selector: "input" }),
		mountTextarea: control(ctx, { render: (props, runtime) => <PluginTextarea {...props} report={runtime.report} />, validate: validateTextarea, selector: "textarea" }),
		mountDisclosure: control(ctx, { render: (props, runtime) => <PluginDisclosure {...props} report={runtime.report} renderContent={renderContentWith(runtime)} />, validate: validateDisclosure, selector: "button[data-plugin-disclosure-trigger]" }),
		mountOptionList: control(ctx, {
			render: (props, runtime, current) => <PluginOptionList props={props} current={current} report={runtime.report} renderContent={renderContentWith(runtime)} />,
			validate: validateOptionList, selector: "button[data-plugin-choice]", localKeys: OPTION_KEYS,
			choice: { attribute: "data-plugin-choice", order: props => orderedChoiceKeys(props.options, option => option.key, option => !option.disabled, option => props.selected.includes(option.key)) },
		}),
		mountConfidencePicker: control(ctx, { render: (props, runtime) => <PluginConfidencePicker {...props} report={runtime.report} />, validate: validateConfidencePicker, selector: 'input[type="range"]', localKeys: RANGE_KEYS }),
	};
}

/** Tracks an anchored overlay: forgets its registration on abort and when the anchor's right-panel entry hides. */
function trackAnchoredOverlay(anchor: HTMLElement, runtime: Runtime, forget: () => void) {
	const detachPanel = onRightPanelEntryHidden(anchor, runtime.dispose);
	runtime.signal.addEventListener("abort", () => { forget(); detachPanel?.(); }, { once: true });
}

function registerMenu(ctx: UiContext, anchor: HTMLElement, runtime: Runtime, current: () => { onClose?: () => void | Promise<void> }) {
	let closing = false;
	const forget = () => { if (ctx.menus.get(anchor) === menu) ctx.menus.delete(anchor); };
	const menu = { close() {
		if (closing || runtime.signal.aborted) return false;
		closing = true;
		// Release before callbacks: reentrant opens own a fresh entry, and
		// disposing this old widget must not erase their registration.
		forget();
		invoke(current().onClose, runtime.report);
		runtime.dispose();
		return true;
	} };
	ctx.menus.set(anchor, menu); // Before publish, including synchronous subscribers.
	trackAnchoredOverlay(anchor, runtime, forget);
	return menu.close;
}

// A menu is an anchored interactive child, not another visual stack
// sibling. It cannot outlive its surface and reportal to the body.
const openMenu: (ctx: UiContext) => PluginUi["openMenu"] = ctx => (anchor, props, options) => {
	if (isDead(ctx, options) || !anchor.isConnected || anchor.closest(HIDDEN_PANEL)) return inertHandle();
	const existing = ctx.menus.get(anchor);
	existing?.close();
	if (existing) return inertHandle();
	let closeMenu = () => false;
	return mount(ctx, anchor.ownerDocument.body, props, options, {
		render: (props, runtime) => <PluginMenu anchor={anchor} {...props} runtime={runtime} closeMenu={closeMenu} />,
		nativeSignal: ctx.store.surfaceOwnerOf(anchor)?.runtime.signal,
		onMount: (runtime, current) => { closeMenu = registerMenu(ctx, anchor, runtime, current); },
	});
};

function blockedByModal(interactions: InteractionLayersController | null, anchor: HTMLElement) {
	const owner = interactions?.ownerOf(anchor);
	const modal = interactions?.getActiveModal();
	return !!modal && !(owner && interactions?.belongsTo(owner.id, modal.id));
}

function popoverOriginSignal(anchor: HTMLElement) {
	const boundary = findCurrentSurfaceBoundary(anchor.ownerDocument);
	const scopes = [boundary?.frame.contains(anchor) ? boundary.signal : undefined, anchorContentScope(anchor)]
		.filter((signal): signal is AbortSignal => !!signal);
	return scopes.length > 1 ? AbortSignal.any(scopes) : scopes[0];
}

function registerPopover(ctx: UiContext, anchor: HTMLElement, runtime: Runtime, current: () => { onClose?: () => void | Promise<void> }) {
	const forget = () => { if (ctx.popovers.get(anchor) === close) ctx.popovers.delete(anchor); };
	const close = (): CloseOutcome => {
		if (runtime.signal.aborted || ctx.popovers.get(anchor) !== close) return "closed";
		forget();
		invoke(current().onClose, runtime.report);
		runtime.dispose();
		return "closed";
	};
	ctx.popovers.set(anchor, close);
	trackAnchoredOverlay(anchor, runtime, forget);
	return close;
}

const openPopover: (ctx: UiContext) => PluginUi["openPopover"] = ctx => (anchor, props, options) => {
	if (isDead(ctx, options) || !isInteractionElementVisible(anchor)) return inertHandle();
	const existing = ctx.popovers.get(anchor);
	existing?.();
	if (existing || blockedByModal(ctx.store.interactions, anchor)) return inertHandle();
	const doc = anchor.ownerDocument;
	const owner = ctx.store.interactions?.ownerOf(anchor);
	const opener = anchor.contains(doc.activeElement) ? doc.activeElement as HTMLElement : anchor;
	const anchorRef = { current: anchor };
	let close: () => CloseOutcome = () => "closed";
	return mount(ctx, doc.body, props, options, {
		render: (props, runtime) => <AnchoredPopover anchorRef={anchorRef}
			owner={owner} opener={opener} title={props.title} preferredSide={props.preferredSide} align={props.align}
			onClose={close} onExpire={runtime.dispose} followAnchor returnFocus testid="plugin-popover"
			className="w-max rounded-xl border bg-popover p-3 text-sm text-popover-foreground shadow-xl">
			<PluginContent content={props.content} runtime={runtime} />
		</AnchoredPopover>,
		nativeSignal: popoverOriginSignal(anchor),
		validate: validatePopover,
		onMount: (runtime, current) => { close = registerPopover(ctx, anchor, runtime, current); },
	});
};

/** Normalizes the (props, options) and (target, props, options) overloads of openSurface/openSidePanel. */
function overlayArgs<Props>(a: PluginSurfaceTarget | Props, b: Props | PluginWidgetOptions, c: PluginWidgetOptions | undefined) {
	return {
		options: c ?? b as PluginWidgetOptions,
		props: (c ? b : a) as Props,
		boundary: () => requireSurfaceBoundary(c ? a as PluginSurfaceTarget : findCurrentSurfaceBoundary(document)?.target),
	};
}

const openSurface = (ctx: UiContext): PluginUi["openSurface"] => (a: PluginSurfaceTarget | PluginSurfaceProps, b: PluginSurfaceProps | PluginWidgetOptions, c?: PluginWidgetOptions) => {
	const { options, props, boundary: resolveBoundary } = overlayArgs<PluginSurfaceProps>(a, b, c);
	// Abort wins over page capture and validation, matching existing inert handles.
	if (isDead(ctx, options)) return inertHandle<PluginSurfaceProps>();
	const boundary = resolveBoundary();
	const opener = boundary.body.ownerDocument.activeElement;
	return mount(ctx, boundary.stack!.querySelector<HTMLElement>("[data-session-surface-mounts]")!, props, options, {
		render: (props, runtime) => <PluginSurface pluginId={ctx.pluginId} title={props.title} background={props.background} onClose={props.onClose} runtime={runtime} boundary={boundary}
			opener={opener instanceof HTMLElement ? opener : null}>
			<PluginContent content={props.content} runtime={runtime} className="h-full w-full" />
		</PluginSurface>,
		nativeSignal: boundary.signal, surface: true, validate: validateSurfaceBackground,
	});
};

const openSidePanel = (ctx: UiContext): PluginUi["openSidePanel"] => (a: PluginSurfaceTarget | PluginSidePanelProps, b: PluginSidePanelProps | PluginWidgetOptions, c?: PluginWidgetOptions) => {
	const { options, props, boundary: resolveBoundary } = overlayArgs<PluginSidePanelProps>(a, b, c);
	if (isDead(ctx, options)) return inertHandle<PluginSidePanelProps>();
	const boundary = resolveBoundary();
	const panel = boundary.rightPanel;
	const slot = panel?.region.querySelector<HTMLElement>("[data-right-panel-mounts]");
	if (!panel || !slot?.isConnected) throw new Error("Right panel target is no longer active");
	return mount(ctx, slot, props, options, {
		render: (props, runtime) => <div role="region" aria-label={props.title} data-plugin-shortcut-owner={ctx.pluginId}
			className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
			<div className="min-h-0 flex-1 overflow-auto"><PluginContent content={props.content} runtime={runtime} className="h-full w-full" /></div>
		</div>,
		nativeSignal: boundary.signal, validate: validateSidePanel,
		panel: { state: panel, title: props => props.title, onClose: props => props.onClose, signal: boundary.signal },
	});
};

const openDialog: (ctx: UiContext) => PluginUi["openDialog"] = ctx => (props, options) => {
	const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
	return mount(ctx, document.body, props, options, { render: (props, runtime) => <PluginDialog {...props} opener={opener} runtime={runtime} /> });
};

export function createUiFor(ctx: UiContext): PluginUi {
	return {
		...pickerWidgets(ctx), ...displayWidgets(ctx), ...controlWidgets(ctx),
		openMenu: openMenu(ctx), openPopover: openPopover(ctx), openDialog: openDialog(ctx),
		openSurface: openSurface(ctx), openSidePanel: openSidePanel(ctx),
	};
}
