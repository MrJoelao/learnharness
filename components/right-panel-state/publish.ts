import { beginMotion, finishMotion, syncReveal } from "./motion";
import { entryKey, type PanelCtx, type RightPanelEntry } from "./types";

function applyEntryAttributes(c: PanelCtx, entry: RightPanelEntry, active: string | null) {
	const hidden = entry.id !== active;
	const { id } = c.region;
	entry.root.id = `${id}-entry-${entry.id}`;
	entry.root.setAttribute("role", "tabpanel");
	entry.root.setAttribute("aria-labelledby", `${id}-tab-${entry.id}`);
	entry.root.hidden = hidden;
	entry.root.style.display = hidden ? "none" : "";
	entry.root.toggleAttribute("inert", hidden);
	if (hidden) entry.root.setAttribute("aria-hidden", "true");
	else entry.root.removeAttribute("aria-hidden");
}

function applyRegionAttributes(c: PanelCtx, retained: boolean, visible: boolean) {
	// Publish eligibility synchronously, before dependent widget/menu listeners.
	c.region.toggleAttribute("data-right-panel-retained", retained);
	c.region.hidden = !visible;
	c.region.toggleAttribute("inert", !visible);
	if (visible) c.region.removeAttribute("aria-hidden"); else c.region.setAttribute("aria-hidden", "true");
}

export function publish(c: PanelCtx, entries: readonly RightPanelEntry[], active: string | null, visible = c.snapshot.visible, animate = false) {
	entries = [...entries].sort((a, b) => c.order.indexOf(entryKey(a)) - c.order.indexOf(entryKey(b)));
	visible &&= entries.length > 0 && !c.narrow;
	if (visible !== c.snapshot.visible) {
		if (animate && entries.length && !c.narrow) beginMotion(c); else finishMotion(c);
	} else if (!entries.length) finishMotion(c);
	for (const entry of entries) applyEntryAttributes(c, entry, active);
	c.snapshot = { entries, active, visible, preferredWidth: c.preferredWidth };
	applyRegionAttributes(c, entries.length > 0, visible);
	syncReveal(c);
	for (const listener of c.listeners) listener();
}
