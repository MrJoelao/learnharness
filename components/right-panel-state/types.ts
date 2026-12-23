import type { InteractionLayersController } from "../interaction-layers";
import { panelIdentityKey, type PanelIdentity, type PanelIntent, type PanelLayout, type PanelLayoutStore, type PanelViewKey } from "../right-panel-layout";

export interface RightPanelEntry {
	id: string;
	title: string;
	root: HTMLElement;
	opener: HTMLElement | null;
	close(): void;
	/** Only a live pinned widget has a return presentation. */
	unpin?(): void;
	/** Stable layout identity, distinct from this live DOM entry's ID. */
	identity?: PanelIdentity;
}
export interface PanelSnapshot { entries: readonly RightPanelEntry[]; active: string | null; visible: boolean; preferredWidth?: number }
export interface PanelOpening {
	readonly signal: AbortSignal;
	readonly intent: PanelIntent;
	readonly explicit: boolean;
	attach(entry: RightPanelEntry): void;
	fail(): void;
	dispose(): void;
}
export interface PanelAttempt { generation: object; controller: AbortController; opening: PanelOpening; failed: boolean }

/** All mutable state of one region's panel registry, shared by the modules
 * in this folder. Each module owns one concern and mutates it through here. */
export interface PanelCtx {
	readonly region: HTMLElement;
	readonly interaction: InteractionLayersController;
	snapshot: PanelSnapshot;
	order: string[];
	recent: string[];
	layout: PanelLayout;
	layoutKey: PanelViewKey | undefined;
	layoutStore: PanelLayoutStore | undefined;
	detachLayout: (() => void) | undefined;
	updatingLayout: boolean;
	preferredWidth: number | undefined;
	widthDirty: boolean;
	/** Use of a live fallback is page-local authority, not a saved selection. */
	usedEntry: string | null;
	readonly attachedIntents: Map<string, PanelIntent>;
	readonly attempts: Map<string, PanelAttempt>;
	readonly listeners: Set<() => void>;
	lastPageOpener: HTMLElement | null;
	cancelPendingFocus: (() => void) | undefined;
	completeTabFocus: (() => void) | undefined;
	motionTimer: ReturnType<typeof setTimeout> | undefined;
	pageLifetime: AbortSignal | undefined;
	detachPageLifetime: (() => void) | undefined;
	revealButton: HTMLButtonElement | null;
	/** The page's open intent is independent of temporary desktop suppression. */
	wantsVisible: boolean;
	narrow: boolean;
	expandWindow: (() => void) | undefined;
}

export const EMPTY: PanelSnapshot = { entries: [], active: null, visible: false };
export const emptyLayout: PanelLayout = { entries: [], recent: [], active: null, visible: false };
export const NATIVE_SIDE_PANEL = "native-side-question";
export const NATIVE_SIDE_PANEL_IDENTITY = [NATIVE_SIDE_PANEL] as const;

export const entryKey = (entry: RightPanelEntry) => entry.identity ? panelIdentityKey(entry.identity) : `live:${entry.id}`;
export const sameIdentity = (a: PanelIdentity, b: PanelIdentity) => panelIdentityKey(a) === panelIdentityKey(b);
export const touch = (keys: readonly string[], key: string) => [...keys.filter(item => item !== key), key];
export const activeEntry = (c: PanelCtx) => c.snapshot.entries.find(item => item.id === c.snapshot.active);

export function createPanelCtx(region: HTMLElement, interaction: InteractionLayersController): PanelCtx {
	return {
		region, interaction, snapshot: EMPTY, order: [], recent: [], layout: emptyLayout,
		layoutKey: undefined, layoutStore: undefined, detachLayout: undefined, updatingLayout: false,
		preferredWidth: undefined, widthDirty: false, usedEntry: null,
		attachedIntents: new Map(), attempts: new Map(), listeners: new Set(),
		lastPageOpener: null, cancelPendingFocus: undefined, completeTabFocus: undefined,
		motionTimer: undefined, pageLifetime: undefined, detachPageLifetime: undefined,
		revealButton: null, wantsVisible: false, narrow: false, expandWindow: undefined,
	};
}
