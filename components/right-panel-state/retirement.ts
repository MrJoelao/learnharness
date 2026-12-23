import type { InteractionLayer } from "../interaction-layers";
import { activeEntry, NATIVE_SIDE_PANEL, type PanelCtx, type RightPanelEntry } from "./types";

export function focus(c: PanelCtx, element: HTMLElement | null) {
	if (c.interaction.getTopLayerFor(c.region) || !c.interaction.isElementEligible(element)) return false;
	element!.focus({ preventScroll: true });
	return c.region.ownerDocument.activeElement === element;
}

interface Scope { entry: RightPanelEntry | undefined; wholeRegion: boolean; includeHeader: boolean }

const anchoredWithin = (c: PanelCtx, { entry, wholeRegion, includeHeader }: Scope, anchor: Element) =>
	!!(wholeRegion ? c.region : entry?.root)?.contains(anchor) ||
	(includeHeader && c.region.contains(anchor) && !!anchor.closest("[data-right-panel-header]"));

function belongsToPanel(c: PanelCtx, scope: Scope, layer: InteractionLayer, seen = new Set<InteractionLayer>()): boolean {
	// A whole-pane picker retains a panel origin just like an anchored
	// popup. Retiring that origin closes the picker, not global dialogs.
	const anchoredPicker = layer.kind === "view" && layer.rootRef.current?.hasAttribute("data-plugin-knowledge-picker-pane");
	const noScope = !scope.entry && !scope.wholeRegion && !scope.includeHeader;
	const isPanelLayer = layer.kind === "popup" || !!anchoredPicker;
	if (noScope || !isPanelLayer || seen.has(layer)) return false;
	seen.add(layer);
	const anchor = layer.anchorRef?.current;
	if (anchor && anchoredWithin(c, scope, anchor)) return true;
	const owner = c.interaction.ownerOf(anchor ?? null) ?? (layer.ownerId ? c.interaction.getLayer(layer.ownerId) : undefined);
	return !!owner && belongsToPanel(c, scope, owner, seen);
}

export const anchoredToPanel = (c: PanelCtx, layers: readonly InteractionLayer[], entry: RightPanelEntry | undefined, wholeRegion: boolean, includeHeader: boolean) =>
	layers.filter(layer => belongsToPanel(c, { entry, wholeRegion, includeHeader }, layer));

export interface RetireOptions { chromeChanges?: boolean; wholeRegion?: boolean; includeReveal?: boolean; includeHeader?: boolean; retireTabsExcept?: string | null }

function chromeDisappears(entry: RightPanelEntry | undefined, focused: Element | null, retireTabsExcept: string | null | undefined) {
	const slot = focused?.closest?.<HTMLElement>("[data-right-panel-tab-slot]")?.dataset.rightPanelTabSlot;
	const tabGoes = !!slot && (retireTabsExcept !== undefined ? slot !== retireTabsExcept : slot === entry?.id);
	return tabGoes || !!focused?.closest?.("[data-right-panel-more]") ||
		(entry?.id === NATIVE_SIDE_PANEL && !!focused?.closest?.("[data-right-panel-native-pin]")) ||
		(!!entry?.unpin && !!focused?.closest?.("[data-right-panel-unpin]"));
}

// Capture ownership BEFORE publishing: a panel listener may dispose a
// portaled menu synchronously, and its nested anchors can disappear with it.
export function captureRetirement(c: PanelCtx, entry: RightPanelEntry | undefined, { chromeChanges = false, wholeRegion = false, includeReveal = false, includeHeader = false, retireTabsExcept }: RetireOptions = {}) {
	const layers = c.interaction.getSnapshot();
	const anchoredLayers = anchoredToPanel(c, layers, entry, wholeRegion, includeHeader);
	const focused = c.region.ownerDocument.activeElement;
	const focusInRegion = c.region.contains(focused);
	const disappearingChrome = chromeChanges && focusInRegion && chromeDisappears(entry, focused, retireTabsExcept);
	const onReveal = includeReveal && !!c.revealButton && focused === c.revealButton;
	const focusInPanel = !!entry?.root.contains(focused) || anchoredLayers.some(layer => layer.rootRef.current?.contains(focused));
	const wholeRegionFocused = wholeRegion && focusInRegion;
	const moveFocus = disappearingChrome || wholeRegionFocused || onReveal || focusInPanel;
	return { layers, anchoredLayers, focused, moveFocus, revision: c.interaction.getFocusRevision(), lifetime: c.pageLifetime };
}
export type Retirement = ReturnType<typeof captureRetirement>;

function isCurrent(c: PanelCtx, capture: Retirement) {
	const doc = c.region.ownerDocument;
	const sameLifetime = c.pageLifetime === capture.lifetime && !capture.lifetime?.aborted;
	const sameRevision = c.interaction.getFocusRevision() === capture.revision;
	const focusUnchanged = doc.activeElement === capture.focused || doc.activeElement === doc.body || !doc.activeElement;
	const live = c.region.isConnected && sameLifetime && sameRevision;
	return live && focusUnchanged && c.interaction.getSnapshot().every(layer => capture.layers.includes(layer));
}

function focusSurvivingBody(c: PanelCtx) {
	const body = c.region.parentElement?.querySelector<HTMLElement>("[data-page-main-body]") ?? c.region.parentElement;
	const mainCover = c.interaction.getTopLayer();
	if (body && mainCover?.kind === "view" && body.contains(mainCover.rootRef.current)) {
		// If the last companion closes beside a main cover and its old
		// opener is covered, return to the surviving foreground view.
		mainCover.focusInitial?.();
	} else if (body && !mainCover && c.interaction.isElementEligible(body)) {
		if (!body.hasAttribute("tabindex")) body.tabIndex = -1;
		focus(c, body);
	}
}

function focusFallback(c: PanelCtx, active: RightPanelEntry | undefined, opener: HTMLElement | null) {
	const { snapshot } = c;
	if (focus(c, snapshot.visible ? active?.root ?? opener : snapshot.entries.length ? c.revealButton : opener) || focus(c, c.lastPageOpener)) return;
	focusSurvivingBody(c);
}

type TabFocus = "wait" | "focused" | "none";

function focusTab(c: PanelCtx, active: RightPanelEntry | undefined, tabId: string | undefined, committed: boolean): TabFocus {
	if (!tabId || !c.snapshot.visible || active?.id !== tabId) return "none";
	const tab = c.region.ownerDocument.getElementById(`${c.region.id}-tab-${tabId}`);
	// Overflow selection can reveal a previously hidden tab only
	// in the next React commit. Keep the exact focus authority.
	if (!committed && !c.interaction.isElementEligible(tab)) return "wait";
	return focus(c, tab) ? "focused" : "none";
}

export function retire(c: PanelCtx, capture: Retirement, opener: HTMLElement | null = null, restore = true, tabId?: string) {
	for (const layer of [...capture.anchoredLayers].reverse()) {
		if (c.interaction.getLayer(layer.id) === layer) c.interaction.requestClose(layer.id, "dismiss");
	}
	if (!restore) c.cancelPendingFocus?.();
	if (!restore || (!capture.moveFocus && !tabId)) return;
	c.cancelPendingFocus?.();
	let canceled = false, unsubscribe: (() => void) | undefined;
	const afterCommit = () => restoreFocus(true);
	const cancel = () => {
		canceled = true; unsubscribe?.();
		if (c.cancelPendingFocus === cancel) c.cancelPendingFocus = undefined;
		if (c.completeTabFocus === afterCommit) c.completeTabFocus = undefined;
	};
	const restoreFocus = (committed = false) => {
		if (canceled) return;
		if (!isCurrent(c, capture)) return cancel();
		const active = activeEntry(c);
		const tab = focusTab(c, active, tabId, committed);
		if (tab === "wait") { c.completeTabFocus = afterCommit; c.cancelPendingFocus = cancel; return; }
		cancel();
		if (tab === "none") focusFallback(c, active, opener);
	};
	if (!capture.anchoredLayers.length) return restoreFocus();
	// Popup unregister can precede React's DOM/coverage cleanup. Wait for
	// the exact retiring layers, then give that commit a microtask to settle.
	// Any new layer or actual focus movement revokes this transition's claim.
	const check = () => {
		if (!isCurrent(c, capture)) cancel();
		else if (capture.anchoredLayers.every(layer => c.interaction.getLayer(layer.id) !== layer)) queueMicrotask(() => restoreFocus());
	};
	c.cancelPendingFocus = cancel;
	unsubscribe = c.interaction.subscribe(check);
	check();
}
