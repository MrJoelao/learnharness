import type { PanelCtx } from "./types";

export function finishMotion(c: PanelCtx) {
	if (c.motionTimer !== undefined) clearTimeout(c.motionTimer);
	c.motionTimer = undefined;
	c.region.removeAttribute("data-right-panel-motion");
	c.revealButton?.removeAttribute("data-right-panel-motion");
}

export function beginMotion(c: PanelCtx) {
	if (c.motionTimer !== undefined) clearTimeout(c.motionTimer);
	c.region.setAttribute("data-right-panel-motion", "");
	c.revealButton?.setAttribute("data-right-panel-motion", "");
	// CSS uses the sidebar's 200ms transition. A bounded fallback also
	// settles reduced-motion or a detached/nonpainted view.
	c.motionTimer = setTimeout(() => finishMotion(c), 220);
}

export function syncReveal(c: PanelCtx) {
	const button = c.revealButton;
	if (!button) return;
	const { entries, visible } = c.snapshot;
	const hidden = visible || !entries.length;
	button.toggleAttribute("data-right-panel-retained", entries.length > 0);
	button.hidden = hidden;
	button.toggleAttribute("inert", hidden);
	if (hidden) button.setAttribute("aria-hidden", "true"); else button.removeAttribute("aria-hidden");
}
