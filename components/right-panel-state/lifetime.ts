import { panelIdentityKey, rightPanelLayouts, type PanelViewKey } from "../right-panel-layout";
import { finishMotion } from "./motion";
import { publish } from "./publish";
import { flushWidth } from "./saved";
import { activeFor, syncSavedLayout, trackUse } from "./selection";
import { emptyLayout, type PanelCtx } from "./types";

// Capture before plugin handlers can stop propagation, including
// interactions in panel-owned controls portaled outside the split.
// Scripted focus can emit trusted focusin; only actual current
// focus (checked at passive activation) is authority on its own.
const USE_EVENTS = ["pointerdown", "click", "keydown", "input", "change"];

function resetForPage(c: PanelCtx, signal: AbortSignal, key: PanelViewKey | undefined) {
	c.lastPageOpener = null;
	c.usedEntry = null;
	c.pageLifetime = signal;
	c.layoutKey = key; c.layoutStore = key ? rightPanelLayouts(c.region.ownerDocument) : undefined;
	c.layout = key && c.layoutStore ? c.layoutStore.get(key) : emptyLayout;
	c.order = c.layout.entries.map(entry => panelIdentityKey(entry.id)); c.recent = c.layout.recent.map(panelIdentityKey);
	c.widthDirty = false;
	c.preferredWidth = c.layout.width ?? c.layoutStore?.legacyWidth;
	c.wantsVisible = c.layout.visible;
}

/** Activity can retain this DOM registry across page entries. Bind focus
 * authority to the exact live boundary, not the region's connectivity. */
export function bindPageLifetime(c: PanelCtx, signal: AbortSignal, key?: PanelViewKey) {
	if (c.pageLifetime === signal) return;
	c.cancelPendingFocus?.(); finishMotion(c); flushWidth(c); c.detachLayout?.(); c.detachPageLifetime?.();
	resetForPage(c, signal, key);
	publish(c, c.snapshot.entries, activeFor(c, c.snapshot.entries), c.wantsVisible);
	c.detachLayout = c.layoutStore?.subscribe(() => syncSavedLayout(c));
	const doc = c.region.ownerDocument;
	const onUse = (event: Event) => trackUse(c, event);
	if (key) for (const type of USE_EVENTS) doc.addEventListener(type, onUse, true);
	const stopTracking = () => { if (key) for (const type of USE_EVENTS) doc.removeEventListener(type, onUse, true); };
	const expire = () => {
		if (c.pageLifetime !== signal) return;
		stopTracking(); c.usedEntry = null;
		c.detachLayout?.(); c.detachLayout = undefined; flushWidth(c);
		c.cancelPendingFocus?.(); finishMotion(c);
		for (const attempt of c.attempts.values()) attempt.controller.abort();
		c.attempts.clear();
	};
	signal.addEventListener("abort", expire, { once: true });
	c.detachPageLifetime = () => { stopTracking(); signal.removeEventListener("abort", expire); };
	if (signal.aborted) expire();
}
