"use client";

/** Edit mode of the session tools panel: which tools show, where, in what order. */

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { MinusIcon } from "lucide-react";
import { arrangeTools, CAPSULE_SIZE, moveTool, type AvailableTool, type ToolLayout, type ToolSection } from "@/src/core";

/** On the raised panel the role's own tint is the panel's color. */
export const TILE_SURFACE = "lh-surface-subtle bg-accent/50 rounded-lg";
export const FOCUS = "focus-visible:ring-1 focus-visible:ring-ring";
export const TILE_BOX = `${TILE_SURFACE} ${FOCUS} flex h-full min-h-[82px] w-full min-w-0 flex-col items-start justify-between p-[11px] text-left text-[13.5px] font-semibold leading-tight text-foreground transition-colors`;

export interface EditableTool extends AvailableTool { name: string; status?: string; icon: ReactNode }
type Place = { section: ToolSection; before?: string };

const LABEL: Record<ToolSection, string> = { capsule: "Always visible", panel: "In the panel", hidden: "Not shown" };
const DRAG_THRESHOLD = 4;
/** Within this distance of the panel's top or bottom, a drag scrolls it. */
const SCROLL_EDGE = 40;

const same = (a: ToolLayout, b: ToolLayout) => JSON.stringify(a) === JSON.stringify(b);

/** Where an arrow takes a tool. The two groups read as one grid of three columns. */
function arrowPlace(key: string, shown: ToolLayout, id: string): Place | undefined {
	const delta = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 } as Record<string, number>)[key];
	if (!delta) return;
	const place = (section: ToolSection, index: number): Place => ({ section, before: shown[section].filter(other => other !== id)[index] });
	const section = shown.capsule.includes(id) ? "capsule" : "panel";
	const at = shown[section].indexOf(id);
	const next = at + delta;
	if (section === "capsule" && next >= shown.capsule.length) return place("panel", delta === 3 ? at : 0);
	if (section === "panel" && next < 0) return place("capsule", delta === -3 ? at : CAPSULE_SIZE - 1);
	return next < 0 ? undefined : place(section, next);
}

/** Render it inside the panel's popover. `cancelDragRef` stops a drag in progress and says whether there was one. */
export function SessionToolsEditor({ tools, layout, onMove, cancelDragRef }: {
	tools: readonly EditableTool[];
	layout: ToolLayout;
	onMove: (layout: ToolLayout) => void;
	cancelDragRef: RefObject<(() => boolean) | null>;
}) {
	const [drag, setDrag] = useState<{ id: string; to?: Place } | null>(null);
	const [announcement, setAnnouncement] = useState("");
	const areaRef = useRef<HTMLDivElement>(null);
	/** The tool that last had focus: moving its tile between groups drops the focus. */
	const held = useRef<string | undefined>(undefined);
	const reveal = useRef(false);
	const labelId = useId();

	const settled = arrangeTools(tools, layout);
	const shown = drag?.to ? arrangeTools(tools, moveTool(layout, tools, drag.id, drag.to)) : settled;
	const byId = new Map(tools.map(tool => [tool.id, tool]));

	const move = (id: string, to: Place) => {
		const next = moveTool(layout, tools, id, to);
		const after = arrangeTools(tools, next);
		// Compare what shows: `next` may only have filed never-seen tools.
		if (same(after, settled)) return;
		onMove(next);
		const section = (Object.keys(LABEL) as ToolSection[]).find(name => after[name].includes(id))!;
		setAnnouncement(`${byId.get(id)?.name}, position ${after[section].indexOf(id) + 1} of ${after[section].length}, ${LABEL[section]}`);
	};
	const latest = useRef({ move, settled });
	useLayoutEffect(() => { latest.current = { move, settled }; });

	useEffect(() => {
		// The panel itself outlives every tile, so it can hold the pointer.
		const root = areaRef.current?.closest<HTMLElement>("[data-lh-popover]");
		if (!root) return;
		let press: { id: string; pointerId: number; x: number; y: number } | null = null;
		let active: { id: string; to?: Place } | null = null;
		let point = { x: 0, y: 0 };
		let scrolling: ReturnType<typeof setInterval> | undefined;

		const aim = () => {
			const { x, y } = point;
			const target = root.ownerDocument.elementFromPoint(x, y);
			const group = target?.closest<HTMLElement>("[data-tool-section]");
			if (!active || !group || !root.contains(group)) return;
			const { id } = active;
			const section: ToolSection = group.dataset.toolSection === "capsule" ? "capsule" : "panel";
			const slots = [...group.querySelectorAll<HTMLElement>("[data-edit-tool]")];
			const slot = target!.closest<HTMLElement>("[data-edit-tool]");
			if (slot?.dataset.editTool === id) return;
			if (!slot) {
				// Only the space after the last tile means the end, not the gaps between tiles.
				const last = slots.at(-1)?.getBoundingClientRect();
				if (last && (y < last.top || (y <= last.bottom && x <= last.right))) return;
			}
			const others = latest.current.settled[section].filter(other => other !== id);
			active = { id, to: { section, before: slot ? others[slots.indexOf(slot)] : undefined } };
			setDrag(active);
		};
		const finish = (save: boolean) => {
			const done = active;
			press = active = null;
			clearInterval(scrolling);
			if (!done) return false;
			if (save && done.to) latest.current.move(done.id, done.to);
			setDrag(null);
			return true;
		};
		const down = (event: PointerEvent) => {
			const target = event.target as Element;
			const tile = target.closest<HTMLElement>("[data-edit-tool]");
			// A button keeps its click.
			if (active || !event.isPrimary || event.button !== 0 || !tile || target.closest("button")) return;
			press = { id: tile.dataset.editTool!, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
		};
		const moved = (event: PointerEvent) => {
			if (event.pointerId !== press?.pointerId) return;
			// Released outside the panel before the drag began.
			if (!event.buttons) { finish(false); return; }
			point = { x: event.clientX, y: event.clientY };
			if (!active) {
				if (Math.hypot(point.x - press.x, point.y - press.y) < DRAG_THRESHOLD) return;
				active = { id: press.id };
				setDrag(active);
				root.setPointerCapture(event.pointerId);
				scrolling = setInterval(() => {
					const { top, bottom } = root.getBoundingClientRect();
					const step = point.y < top + SCROLL_EDGE ? -8 : point.y > bottom - SCROLL_EDGE ? 8 : 0;
					if (!step) return;
					root.scrollTop += step;
					aim();
				}, 16);
			}
			aim();
		};
		const up = (event: PointerEvent) => { if (event.pointerId === press?.pointerId) finish(true); };
		const cancel = (event: PointerEvent) => { if (event.pointerId === press?.pointerId) finish(false); };
		// Touch captures on the tile first, so handing over to the root bubbles a loss from the tile.
		// Capture is also lost after every normal release, when nothing is dragged any more.
		const lost = (event: PointerEvent) => { if (event.target === root) cancel(event); };
		// Before the root holds the pointer, a release can land outside it.
		const doc = root.ownerDocument;

		root.addEventListener("pointerdown", down);
		root.addEventListener("pointermove", moved);
		doc.addEventListener("pointerup", up);
		doc.addEventListener("pointercancel", cancel);
		root.addEventListener("lostpointercapture", lost);
		cancelDragRef.current = () => finish(false);
		return () => {
			clearInterval(scrolling);
			cancelDragRef.current = null;
			root.removeEventListener("pointerdown", down);
			root.removeEventListener("pointermove", moved);
			doc.removeEventListener("pointerup", up);
			doc.removeEventListener("pointercancel", cancel);
			root.removeEventListener("lostpointercapture", lost);
		};
	}, [cancelDragRef]);

	const order = JSON.stringify(shown);
	useLayoutEffect(() => {
		const area = areaRef.current;
		const tile = [...area?.querySelectorAll<HTMLElement>("[data-edit-tool]") ?? []].find(element => element.dataset.editTool === held.current);
		if (!area || !tile) return;
		const focused = area.ownerDocument.activeElement;
		if (!focused?.isConnected || focused === area.ownerDocument.body) tile.focus({ preventScroll: true });
		if (reveal.current) tile.scrollIntoView({ block: "nearest" });
		reveal.current = false;
	}, [order]);

	const onArrow = (event: ReactKeyboardEvent<HTMLElement>, id: string) => {
		if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !event.key.startsWith("Arrow")) return;
		event.preventDefault();
		event.stopPropagation();
		const to = drag ? undefined : arrowPlace(event.key, settled, id);
		if (!to) return;
		reveal.current = true;
		move(id, to);
	};
	const press = (event: { detail: number }, id: string, section: ToolSection) => {
		reveal.current = event.detail === 0;
		move(id, { section });
	};

	const face = (tool: EditableTool, line?: string) => <>
		<span aria-hidden="true" className="[&>*]:size-[17px]">{tool.icon}</span>
		<span className="block w-full min-w-0">
			<span className={line ? "block truncate" : "line-clamp-2 wrap-anywhere"}>{tool.name}</span>
			{line && <span className="block truncate text-xs font-normal text-muted-foreground">{line}</span>}
		</span>
	</>;

	const group = (section: ToolSection) => <div key={section} role="group" aria-labelledby={`${labelId}-${section}`} data-tool-section={section === "hidden" ? undefined : section}>
		<p id={`${labelId}-${section}`} className="mx-1 mb-[7px] text-xs text-muted-foreground">{LABEL[section]}</p>
		<div className="grid min-h-[82px] grid-cols-3 gap-2 empty:rounded-lg empty:border empty:border-dashed empty:border-border">
			{shown[section].flatMap(id => byId.get(id) ?? []).map(tool => section === "hidden"
				? <button key={tool.id} type="button" data-edit-tool={tool.id} onClick={event => press(event, tool.id, "panel")}
					className={`${TILE_BOX} cursor-pointer hover:bg-accent`}>
					{face(tool, "Click to add")}
				</button>
				: <div key={tool.id} role="group" aria-roledescription="movable tool" aria-label={tool.name} aria-describedby={`${labelId}-hint`} tabIndex={0}
					data-edit-tool={tool.id} data-dragging={drag?.id === tool.id || undefined} onKeyDown={event => onArrow(event, tool.id)}
					className={`${TILE_BOX} relative cursor-grab touch-none select-none data-dragging:cursor-grabbing data-dragging:border-2 data-dragging:border-dashed data-dragging:border-muted-foreground data-dragging:p-[9px] data-dragging:opacity-45`}>
					{face(tool, tool.status)}
					<button type="button" aria-label={`Hide ${tool.name}`} onClick={event => press(event, tool.id, "hidden")}
						className={`${FOCUS} absolute right-[5px] top-[5px] flex size-6 cursor-pointer items-center justify-center rounded-md bg-accent text-foreground transition-colors hover:bg-background`}>
						<MinusIcon className="size-3.5" aria-hidden="true" />
					</button>
				</div>)}
		</div>
	</div>;

	return (
		<div ref={areaRef} data-testid="session-tools-edit" className="flex flex-col gap-3"
			onFocus={event => { held.current = event.target.closest<HTMLElement>("[data-edit-tool]")?.dataset.editTool; }}>
			<span id={`${labelId}-hint`} className="sr-only">Arrow keys move it.</span>
			<span aria-live="polite" className="sr-only">{announcement}</span>
			{group("capsule")}
			{group("panel")}
			{shown.hidden.length > 0 && group("hidden")}
		</div>
	);
}
