import type { InteractionLayersController } from "./interaction-layers";
import { panelIdentityKey, type PanelIdentity, type PanelIntent, type PanelViewKey } from "./right-panel-layout";
import { cycleTab, hasTabFocus, hide, setNarrow, show } from "./right-panel-state/chrome";
import { bindPageLifetime } from "./right-panel-state/lifetime";
import { finishMotion, syncReveal } from "./right-panel-state/motion";
import { attachPin, canPresentPin, releasePin } from "./right-panel-state/pin";
import { publish } from "./right-panel-state/publish";
import { requestRemembered } from "./right-panel-state/requests";
import { captureRetirement, retire } from "./right-panel-state/retirement";
import { float, flushWidth, rememberIntent, saveVisibility, savedMutation } from "./right-panel-state/saved";
import { attach, forgetIntent, remove, select } from "./right-panel-state/selection";
import { activeEntry, createPanelCtx, EMPTY, sameIdentity, type PanelOpening, type RightPanelEntry } from "./right-panel-state/types";

export { NATIVE_SIDE_PANEL, NATIVE_SIDE_PANEL_IDENTITY, type PanelOpening, type RightPanelEntry } from "./right-panel-state/types";

const regions = new WeakMap<HTMLElement, ReturnType<typeof createRightPanelState>>();

/** Private page-local registry. Live DOM and remembered opening intent have
 * separate lifetimes; only the latter can survive an exact page boundary. */
export function rightPanelState(region: HTMLElement, interaction: InteractionLayersController) {
	let state = regions.get(region);
	if (!state) { state = createRightPanelState(region, interaction); regions.set(region, state); }
	return state;
}
function createRightPanelState(region: HTMLElement, interaction: InteractionLayersController) {
	const c = createPanelCtx(region, interaction);
	return {
		region,
		bindPageLifetime: (signal: AbortSignal, key?: PanelViewKey) => bindPageLifetime(c, signal, key),
		getLayout: () => c.layout,
		getPageLifetime: () => c.pageLifetime,
		isLayoutReady: () => c.layoutStore?.ready ?? true,
		setPreferredWidth(width: number, commit = true) {
			c.preferredWidth = width; c.widthDirty = true;
			if (commit) flushWidth(c);
			publish(c, c.snapshot.entries, c.snapshot.active, c.snapshot.visible);
		},
		flushWidth: () => flushWidth(c),
		/** Native/host adapters attach their own live roots to the same logical
		 * intent as plugin factories. Reattachment never selects or reveals. */
		attachRemembered(entry: RightPanelEntry, intent: PanelIntent, explicit: boolean) {
			if (explicit) rememberIntent(c, intent);
			c.attachedIntents.set(panelIdentityKey(intent.id), intent);
			attach(c, { ...entry, identity: intent.id }, explicit);
		},
		/** Replace source metadata without turning an async content switch into
		 * a new selection or undoing a more recent explicit Hide. */
		updateIntent(intent: PanelIntent) {
			const key = panelIdentityKey(intent.id);
			if (c.attachedIntents.has(key)) c.attachedIntents.set(key, intent);
			savedMutation(c, previous => ({ ...previous, entries: previous.entries.map(entry => sameIdentity(entry.id, intent.id) ? intent : entry) }));
		},
		forgetIntent: (identity: PanelIdentity, bothPlacements = false) => forgetIntent(c, identity, bothPlacements),
		/** Explicit placement: remember the floating opening and remove its pin
		 * in the same store mutation. The adapter owns the live DOM move. */
		rememberFloating(intent: PanelIntent) { savedMutation(c, previous => float(previous, intent)); },
		updateFloating(intent: PanelIntent) {
			savedMutation(c, previous => ({ ...previous, floating: previous.floating?.map(entry => sameIdentity(entry.id, intent.id) ? intent : entry) }));
		},
		forgetFloating(identity: PanelIdentity) {
			savedMutation(c, previous => ({ ...previous, floating: previous.floating?.filter(entry => !sameIdentity(entry.id, identity)) }));
		},
		requestRemembered: (intent: PanelIntent, generation: object, mount: (opening: PanelOpening) => void, signal?: AbortSignal, explicit = false) =>
			requestRemembered(c, intent, generation, mount, signal, explicit),
		subscribe(listener: () => void) { c.listeners.add(listener); return () => { c.listeners.delete(listener); }; },
		getSnapshot: () => c.snapshot,
		getServerSnapshot: () => EMPTY,
		bindRevealButton(button: HTMLButtonElement) {
			c.revealButton = button; syncReveal(c);
			button.toggleAttribute("data-right-panel-motion", c.motionTimer !== undefined);
			return () => { if (c.revealButton === button) c.revealButton = null; };
		},
		select: (id: string, focusTab = false, animate = false) => select(c, id, focusTab, animate),
		finishMotion: () => finishMotion(c),
		completeTabFocus() { c.completeTabFocus?.(); },
		/** A fit change can retire a focused tab or its anchored More menu. */
		retireHeaderFocus() {
			retire(c, captureRetirement(c, undefined, { chromeChanges: true, includeHeader: true, retireTabsExcept: null }), null, true);
		},
		setNarrow: (next: boolean, expand?: () => void) => setNarrow(c, next, expand),
		hide: () => hide(c),
		show: () => show(c),
		cycleTab: (backwards: boolean) => cycleTab(c, backwards),
		hasTabFocus: () => hasTabFocus(c),
		closeActive() { activeEntry(c)?.close(); },
		add(entry: RightPanelEntry) { saveVisibility(c, true); attach(c, entry, true); },
		canPresentPin: (signal: AbortSignal) => canPresentPin(c, signal),
		attachPin: (entry: RightPanelEntry & { unpin(): void }, signal: AbortSignal, move: () => boolean, intent?: PanelIntent) =>
			attachPin(c, entry, signal, move, intent),
		releasePin: (id: string, identity?: PanelIdentity, floating?: PanelIntent) => releasePin(c, id, identity, floating),
		update(id: string, title: string) {
			if (c.snapshot.entries.some(entry => entry.id === id && entry.title !== title)) publish(c, c.snapshot.entries.map(entry => entry.id === id ? { ...entry, title } : entry), c.snapshot.active);
		},
		remove: (id: string, restoreFocus = true) => remove(c, id, restoreFocus),
	};
}
export type RightPanelState = ReturnType<typeof rightPanelState>;

/** Panel-origin command routing, independent of the modal/view stack. */
export function rightPanelOrigin(target: EventTarget | null): HTMLElement | null {
	return (target as Element | null)?.closest?.<HTMLElement>("[data-right-panel]") ?? null;
}

export function cycleRightPanelTabs(target: EventTarget | null, backwards: boolean): void {
	const root = rightPanelOrigin(target);
	if (root && !root.hidden && !(target as Element).closest("[data-right-panel-entry][hidden]")) regions.get(root)?.cycleTab(backwards);
}

export function closeFocusedRightPanel(target: EventTarget | null): boolean {
	const root = rightPanelOrigin(target);
	if (!root) return false;
	if (!root.hidden && !(target as Element).closest?.("[data-right-panel-entry][hidden]")) regions.get(root)?.closeActive();
	return true;
}

/** Pending/open picker origins cannot outlive their shown panel and selected tab.
 * A main-only surface opening is deliberately not a tab switch. */
export function onRightPanelEntryHidden(target: HTMLElement | null, close: () => void): (() => void) | undefined {
	const region = rightPanelOrigin(target);
	const entry = target?.closest<HTMLElement>("[data-right-panel-entry]");
	const state = region && regions.get(region);
	if (!state || !entry) return;
	return state.subscribe(() => {
		if (!state.getSnapshot().visible || entry.hidden || !state.getSnapshot().entries.some(item => item.root === entry)) close();
	});
}

/** WCO is measured in CSS pixels (already zoom-adjusted). In addition to the
 * real overlay reserve 14rem: full-size Hide, useful active tab and X,
 * More and native pin, gaps and outer padding in every 60px header. The
 * ordinary 240px minimum still wins without WCO at ordinary frame sizes. */
export function panelChromeMinimum(overlay: number, rem: number): number {
	return Math.max(0, overlay) + 14 * rem;
}

/** Original order is stable; the active entry always occupies a visible slot.
 * Use natural tab widths when possible, then shrink/truncate down to a
 * useful minimum before dedicating one fixed slot to the More menu. */
export function fitRightPanelTabs(ids: readonly string[], active: string | null, available: number, rem: number, natural: readonly number[] = []) {
	const min = 4 * rem, gap = rem / 4, more = 2.25 * rem;
	const fitsAll = ids.length * min + Math.max(0, ids.length - 1) * gap <= available;
	const capacity = fitsAll ? ids.length : Math.max(1, Math.floor((available - more) / (min + gap)));
	const visible = new Set(ids.slice(0, capacity));
	if (active && ids.includes(active) && !visible.has(active)) { visible.delete(ids[capacity - 1]!); visible.add(active); }
	const hidden = ids.filter(id => !visible.has(id));
	const budget = available - (hidden.length ? more + gap : 0) - Math.max(0, visible.size - 1) * gap;
	const needed = ids.reduce((sum, id, i) => sum + (visible.has(id) ? Math.max(min, Math.min(12 * rem, natural[i] ?? min)) : 0), 0);
	return { visible, hidden, reserveInactive: needed <= budget, minWidth: Math.max(0, Math.min(min, budget / Math.max(1, visible.size))) };
}

export function panelMinimumFrame(chromeMinimum: number): number {
	return 320 + Math.max(240, chromeMinimum);
}

/** Widening is a request, not a relaxation of the actual minimum. Native
 * WCO/viewport lengths reround on resize (one native DIP is up to 1.34 CSS
 * px at the supported .75 zoom); client/frame integer measurement can also
 * differ by a CSS pixel. Reserve four CSS px so a one-shot reveal clears
 * these errors. The desktop still caps the request at the actual work area. */
export function panelExpansionTarget(minimumFrame: number, outsideFrame: number, sidebarRequested: boolean, sidebarWidth: number, sidebarThreshold: number): number {
	const margin = 4;
	let target = Math.ceil(minimumFrame + outsideFrame + margin);
	// Native ceil may add up to two CSS pixels before the sidebar threshold.
	if (sidebarRequested && target + 2 >= sidebarThreshold) target = Math.ceil(minimumFrame + Math.max(outsideFrame, sidebarWidth) + margin);
	return target;
}

export function panelWidth(desired: number, total: number, chromeMinimum = 0): number {
	const available = Math.max(0, total);
	// Prefer both ordinary column minima. When WCO clearance cannot fit in
	// the normal ratio, give the controls priority but keep a nonzero main
	// column even at impossible synthetic dimensions.
	const min = Math.max(Math.min(240, available * 240 / 560), Math.min(chromeMinimum, Math.max(0, available - 1)));
	const max = Math.max(min, available - Math.min(320, available * 320 / 560));
	return Math.max(min, Math.min(desired, max));
}
