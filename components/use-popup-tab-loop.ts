import { useLayoutEffect, type RefObject } from "react";
import { useInteractionLayers } from "./interaction-layers";

const CONTROL = "a[href], button, input, select, textarea, summary, [contenteditable]:not([contenteditable='false']), [tabindex]";

/** The app turns native Tab off, so a popup walks its own controls: Tab and
 *  Shift+Tab wrap inside the topmost popup holding `ref`. `defaultPrevented`
 *  is ignored on purpose: the app sets it on every Tab. */
export function usePopupTabLoop(ref: RefObject<HTMLElement | null>, phase: "capture" | "bubble" | undefined) {
	const controller = useInteractionLayers();
	// No dependency list: a portaled popup can appear on any render.
	useLayoutEffect(() => {
		const host = ref.current?.closest<HTMLElement>("[data-lh-menu], [data-lh-popover]");
		if (!phase || !host) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
			if (controller.getTopLayer()?.rootRef.current !== host) return;
			event.preventDefault();
			event.stopPropagation();
			// Bubbling, the popup's own content went first and may have moved focus.
			if (phase === "bubble" && host.ownerDocument.activeElement !== event.target) return;
			const controls = [...host.querySelectorAll<HTMLElement>(CONTROL)].filter(control =>
				control.getAttribute("tabindex") !== "-1" && !control.matches(":disabled") && controller.isElementEligible(control));
			const at = controls.indexOf(host.ownerDocument.activeElement as HTMLElement);
			const next = at < 0 ? (event.shiftKey ? controls.length - 1 : 0) : (at + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
			controls[next]?.focus();
		};
		host.addEventListener("keydown", onKeyDown, phase === "capture");
		return () => host.removeEventListener("keydown", onKeyDown, phase === "capture");
	});
}
