import { finishMotion } from "./motion";
import { publish } from "./publish";
import { captureRetirement, retire } from "./retirement";
import { currentPage, flushWidth, saveVisibility } from "./saved";
import { select } from "./selection";
import { activeEntry, type PanelCtx } from "./types";

/** Desktop geometry may suppress presentation, without closing entries
 * or overwriting the page-local explicit open/hidden intent. */
export function setNarrow(c: PanelCtx, next: boolean, expand?: () => void) {
	c.expandWindow = expand;
	if (c.narrow === next) return;
	c.narrow = next;
	finishMotion(c);
	const visible = c.wantsVisible && !c.narrow && c.snapshot.entries.length > 0;
	if (visible === c.snapshot.visible) {
		// The pane can remain closed while the owning cover's Pin becomes available.
		for (const listener of c.listeners) listener();
		return;
	}
	const retirement = captureRetirement(c, activeEntry(c), { wholeRegion: !visible, includeReveal: visible });
	publish(c, c.snapshot.entries, c.snapshot.active, visible);
	retire(c, retirement);
}

export function hide(c: PanelCtx) {
	flushWidth(c); c.wantsVisible = false; saveVisibility(c, false);
	if (!c.snapshot.visible) return;
	const retirement = captureRetirement(c, activeEntry(c), { wholeRegion: true });
	publish(c, c.snapshot.entries, c.snapshot.active, false, true);
	retire(c, retirement);
}

export function show(c: PanelCtx) {
	const entry = activeEntry(c);
	if (!entry) return;
	// Reveal the live selection without promoting a temporary fallback
	// into saved active/MRU or discarding its page-local use authority.
	c.wantsVisible = true;
	saveVisibility(c, true);
	if (!c.snapshot.visible && !c.narrow) {
		const retirement = captureRetirement(c, entry, { includeReveal: true, includeHeader: true });
		publish(c, c.snapshot.entries, entry.id, true, true);
		retire(c, retirement);
	}
	if (c.narrow) c.expandWindow?.();
}

export function cycleTab(c: PanelCtx, backwards: boolean) {
	const { entries } = c.snapshot;
	const current = c.region.ownerDocument.activeElement;
	if (!c.region.contains(current) || !c.interaction.isElementEligible(current as HTMLElement) || entries.length < 2) return;
	const index = entries.findIndex(entry => entry.id === c.snapshot.active);
	const next = entries[(index + (backwards ? -1 : 1) + entries.length) % entries.length]!;
	select(c, next.id, (current as HTMLElement).hasAttribute("data-right-panel-tab"));
}

export function hasTabFocus(c: PanelCtx) {
	if (!currentPage(c) || !c.snapshot.visible) return false;
	const focused = c.region.ownerDocument.activeElement as HTMLElement | null;
	const active = activeEntry(c);
	return !!active && c.region.contains(focused) && c.interaction.isElementEligible(focused) &&
		(active.root.contains(focused) || !!focused?.closest("[data-right-panel-tab-strip]"));
}
