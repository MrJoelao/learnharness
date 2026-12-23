"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { BookOpenIcon, ChevronUpIcon, LayoutGridIcon, PuzzleIcon, WaypointsIcon } from "lucide-react";
import { useStickToBottomContext } from "use-stick-to-bottom";
import { arrangeTools, kbdEventForAction, type Phase3, type PluginActionContext, type PluginSurfaceTarget, type SessionReference, type SourceDocumentRef } from "@/src/core";
import { AnchoredPopover } from "./anchored-popover";
import { CoverageRingDetail, useSessionCoverage } from "./extraction-coverage";
import { useInteractionLayers } from "./interaction-layers";
import { CHIP_LABEL } from "./phase-divider";
import { ActionButton, ActionIcon, placedPluginActions, placedPluginTopBarItems, pluginActionDisabled, TopBarMount, topBarReader, type PlacedPluginAction } from "./plugin-chrome";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import type { RegisteredTopBarItem } from "./plugin-manager";
import { findSurfaceBoundary } from "./plugin-surface-targets";
import { usePlugins } from "./plugins";
import { NATIVE_PLAN_IDENTITY } from "./session-plan-opening";
import { FOCUS, SessionToolsEditor, TILE_BOX, TILE_SURFACE } from "./session-tools-edit";
import { readSessionToolsLayout, saveSessionToolsLayout, useSessionToolsLayout } from "./settings/session-tools-settings";
import { SourcesPanel, useSessionReferences, type ReferencesSync } from "./sources-panel";
import { Hint } from "@/components/ui/hint";

type SessionTool = { id: string; name: string } & (
	| { kind: "plan"; steps: number }
	| { kind: "sources"; count: number }
	| { kind: "action"; item: PlacedPluginAction }
	| { kind: "control"; item: RegisteredTopBarItem }
);

/** The capsule retracts while the learner scrolls down, away from the end. */
export function capsuleHidden({ direction, isAtBottom, pinned }: { direction: "up" | "down"; isAtBottom: boolean; pinned: boolean }): boolean {
	return direction === "down" && !isAtBottom && !pinned;
}

/** How many 32px icons fit beside All tools: 2px gaps, 3px padding, a 1px border and the divider. */
function capsuleRoom(width: number): number {
	return width > 0 ? Math.max(0, Math.floor((width - 40 - 7) / 34)) : Infinity;
}

function status(tool: SessionTool): string | undefined {
	if (tool.kind === "plan") return tool.steps ? `${tool.steps} step${tool.steps === 1 ? "" : "s"}` : "No plan yet";
	if (tool.kind === "sources") return tool.count ? `${tool.count} source${tool.count === 1 ? "" : "s"}` : "None yet";
}

function icon(tool: SessionTool) {
	if (tool.kind === "plan") return <WaypointsIcon />;
	if (tool.kind === "sources") return <BookOpenIcon />;
	if (tool.kind === "action") return <ActionIcon action={tool.item.action} pluginIcon={tool.item.pluginIcon} />;
	return <PuzzleIcon />;
}

function tilesAfter(tile: Element): Element[] {
	const tiles = [...tile.parentElement?.children ?? []];
	return tiles.slice(tiles.indexOf(tile) + 1);
}

/** Arrows, Home and End move between tiles; a custom control keeps its keys. */
function walkTiles(event: ReactKeyboardEvent<HTMLDivElement>) {
	if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
	const tiles = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-session-tile] > button")];
	const at = tiles.indexOf(event.target as HTMLButtonElement);
	if (at < 0) return;
	const enabled = (tile: HTMLButtonElement) => !tile.matches(":disabled");
	const step = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 } as Record<string, number>)[event.key];
	let next: HTMLButtonElement | undefined;
	if (event.key === "Home") next = tiles.find(enabled);
	else if (event.key === "End") next = tiles.findLast(enabled);
	else if (step) {
		for (let index = at + step; tiles[index] && !next; index += step) if (enabled(tiles[index]!)) next = tiles[index];
	} else return;
	event.preventDefault();
	event.stopPropagation();
	next?.focus();
}

const ICON = "size-[17px] shrink-0";
const CAPSULE_BUTTON = `${FOCUS} flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground disabled:pointer-events-none disabled:opacity-40`;
const TILE = `${TILE_BOX} cursor-pointer hover:bg-accent disabled:pointer-events-none disabled:opacity-40`;
const HEADER_BUTTON = `${FOCUS} flex h-[30px] min-w-[30px] cursor-pointer items-center justify-center rounded-md px-2 text-foreground transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-40`;

/** Coverage is read only while the panel shows it. */
function CoverageStatus({ chatId, refreshKey }: { chatId: string; refreshKey: number }) {
	const { graph, coverage } = useSessionCoverage(chatId, refreshKey);
	const [expanded, setExpanded] = useState(false);
	const total = coverage ? coverage.coveredTokens + coverage.uncoveredTokens : 0;
	if (!graph?.enabled || !coverage || total <= 0) return null;
	return (
		<>
			<span aria-hidden="true">·</span>
			<button type="button" data-testid="session-tools-mapped" aria-expanded={expanded} onClick={() => setExpanded(value => !value)} className={HEADER_BUTTON}>
				{Math.round(coverage.coveredTokens / total * 100)}% mapped
			</button>
			{expanded && (
				<div data-testid="session-tools-coverage" className={`order-last basis-full ${TILE_SURFACE} p-3 text-xs`}>
					<CoverageRingDetail coverage={coverage} chunkTokens={graph.chunkTokens} />
				</div>
			)}
		</>
	);
}

export interface SessionToolsProps {
	chatId: string;
	kind: "teach" | "practice";
	surfaceTarget: PluginSurfaceTarget | undefined;
	phase: Phase3;
	/** Nothing has run yet: no coverage and no phase to report. */
	dormant: boolean;
	isArchived: boolean;
	coverageTick: number;
	/** Plan nodes; 0 = no plan yet. */
	planSteps: number;
	openPlan: () => void;
	sourceDocuments?: readonly SourceDocumentRef[];
	initialReferences: SessionReference[];
	referencesSync: ReferencesSync;
	readContext: () => Extract<PluginActionContext, { placement: "top-bar"; surface: "session" }> | undefined;
	captureContext: () => PluginActionContext | undefined;
	refreshRef: RefObject<(() => void) | null>;
}

/** The session's tools: a floating capsule and the panel it opens. Render it inside `Conversation`. */
export function SessionTools(props: SessionToolsProps) {
	return <Tools key={props.chatId} {...props} />;
}

function Tools({ chatId, kind, surfaceTarget, phase, dormant, isArchived, coverageTick, planSteps, openPlan,
	sourceDocuments = [], initialReferences, referencesSync, readContext, captureContext, refreshRef }: SessionToolsProps) {
	const controller = useInteractionLayers();
	const { snapshot } = usePlugins();
	const shelf = useSessionReferences(chatId, initialReferences, { sync: referencesSync, disabled: isArchived });
	const layout = useSessionToolsLayout();
	const [panel, setPanel] = useState<"closed" | "open" | "edit">("closed");
	const open = panel !== "closed";
	const [sourcesOpen, setSourcesOpen] = useState(false);
	const [direction, setDirection] = useState<"up" | "down">("up");
	const [room, setRoom] = useState(Infinity);
	const [covered, setCovered] = useState(false);
	const slotRef = useRef<HTMLDivElement>(null);
	const capsuleRef = useRef<HTMLDivElement>(null);
	const allToolsRef = useRef<HTMLButtonElement>(null);
	const gridRef = useRef<HTMLDivElement>(null);
	/** The focused tile and those after it, as of the last render. */
	const heldRef = useRef<{ tile: Element; after: Element[] } | null>(null);
	const cancelDragRef = useRef<(() => boolean) | null>(null);
	const { scrollRef, contentRef, isAtBottom, state } = useStickToBottomContext();

	// Draft edits redraw the tools only, never the session that owns them.
	const [, refresh] = useState(0);
	useLayoutEffect(() => {
		const notify = () => refresh(value => value + 1);
		refreshRef.current = notify;
		return () => { if (refreshRef.current === notify) refreshRef.current = null; };
	}, [refreshRef]);

	const close = useCallback(() => { setPanel("closed"); setSourcesOpen(false); }, []);
	const openPanel = () => { void readSessionToolsLayout(); setSourcesOpen(false); setDirection("up"); setPanel("open"); };
	const closePanel = () => { setPanel("closed"); allToolsRef.current?.focus(); };
	const openSources = () => { shelf.setError(""); setPanel("closed"); setSourcesOpen(true); };
	const closeSources = useCallback((reason: "escape" | "outside") => {
		setSourcesOpen(false);
		if (reason === "escape") allToolsRef.current?.focus();
	}, []);

	const openPlanTool = (keyboard: boolean) => {
		close();
		const boundary = findSurfaceBoundary(surfaceTarget);
		const rightPanel = boundary?.rightPanel;
		const pinned = rightPanel?.getSnapshot().entries.find(entry => entry.identity?.[0] === NATIVE_PLAN_IDENTITY[0]);
		if (rightPanel && pinned) {
			rightPanel.select(pinned.id, true);
			rightPanel.show();
			document.getElementById(`${rightPanel.region.id}-tab-${pinned.id}`)?.focus();
			return;
		}
		// Plan records the focused element as its return point.
		allToolsRef.current?.focus();
		openPlan();
		if (keyboard) requestAnimationFrame(() => boundary?.frame.querySelector<HTMLElement>('[data-testid="plan-popup-close"]')?.focus());
	};

	// A surface covering the chat, or leaving the page, closes both popups.
	useEffect(() => {
		close();
		return controller.subscribe(() => {
			const stack = findSurfaceBoundary(surfaceTarget)?.stack;
			if (stack && controller.getSnapshot().some(layer => layer.kind === "view" && stack.contains(layer.rootRef.current))) close();
		});
	}, [controller, surfaceTarget, close]);

	const toggle = useRef<(event: Event) => void>(() => {});
	toggle.current = event => {
		if (open) closePanel();
		else if (isInteractionScopeEligible(capsuleRef.current, controller)) openPanel();
		else return;
		event.preventDefault();
	};
	useEffect(() => {
		const onToggle = (event: Event) => toggle.current(event);
		window.addEventListener(kbdEventForAction("toggle-tools"), onToggle);
		return () => window.removeEventListener(kbdEventForAction("toggle-tools"), onToggle);
	}, []);

	useEffect(() => {
		const scroller = scrollRef.current;
		if (!scroller) return;
		let { scrollTop, scrollHeight, clientHeight } = scroller;
		// A reflow need not scroll: without this, undoing it looks like the learner moving.
		const observer = typeof ResizeObserver === "undefined" ? undefined
			: new ResizeObserver(() => { ({ scrollTop, scrollHeight, clientHeight } = scroller); });
		observer?.observe(scroller);
		if (contentRef.current) observer?.observe(contentRef.current);
		const onScroll = () => {
			// A resize or a streaming reply moves the position without the learner.
			const moved = scroller.scrollHeight === scrollHeight && scroller.clientHeight === clientHeight ? scroller.scrollTop - scrollTop : 0;
			({ scrollTop, scrollHeight, clientHeight } = scroller);
			// Nor does the transcript following its own end.
			if (!moved || (moved > 0 && state.isAtBottom)) return;
			setDirection(moved > 0 ? "down" : "up");
			const focused = scroller.ownerDocument.activeElement as HTMLElement | null;
			if (moved > 0 && focused && capsuleRef.current?.contains(focused)) focused.blur();
		};
		scroller.addEventListener("scroll", onScroll, { passive: true });
		return () => { observer?.disconnect(); scroller.removeEventListener("scroll", onScroll); };
	}, [scrollRef, contentRef, state]);

	useLayoutEffect(() => {
		const slot = slotRef.current;
		if (!slot) return;
		const measure = () => setRoom(capsuleRoom(slot.clientWidth));
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(slot);
		return () => observer.disconnect();
	}, []);

	// A layout read while the panel is open can remove the focused tile: keep the focus in the panel.
	useLayoutEffect(() => {
		const held = heldRef.current, grid = gridRef.current;
		if (!held) return;
		if (held.tile.isConnected) {
			held.after = tilesAfter(held.tile);
			return;
		}
		heldRef.current = null;
		const focused = document.activeElement;
		if (!grid || (focused?.isConnected && focused !== document.body)) return;
		const next = held.after.filter(tile => tile.isConnected && tile.matches("[data-session-tile]"))
			.map(tile => tile.querySelector<HTMLElement>("button:not(:disabled)")).find(button => button);
		// The header comes first in the panel.
		(next ?? grid.closest("[data-lh-popover]")?.querySelector<HTMLElement>("button:not(:disabled)"))?.focus();
	});

	// Each render needs a new context: its lazy view getter caches a snapshot.
	const context = readContext();
	const page = findSurfaceBoundary(surfaceTarget);
	const actions = context ? placedPluginActions(snapshot.plugins, context) : [];
	const controls = context && page ? placedPluginTopBarItems(snapshot.plugins, context) : [];
	const tools: SessionTool[] = [
		...(kind === "practice" ? [] : [{ id: "core:plan", name: "Plan", kind: "plan" as const, steps: planSteps }]),
		{ id: "core:sources", name: "Sources", kind: "sources" as const, count: sourceDocuments.length + shelf.references.length },
		...actions.map(item => ({ id: `action:${item.key}`, name: item.action.name, kind: "action" as const, item })),
		...controls.map(item => ({ id: `control:${item.key}`, name: item.label, kind: "control" as const, item })),
	];
	const available = tools.map(tool => ({ ...tool, capsule: tool.kind !== "control" }));
	const arranged = arrangeTools(available, layout.desired);
	const byId = new Map(tools.map(tool => [tool.id, tool]));
	const placed = (ids: readonly string[]) => ids.flatMap(id => byId.get(id) ?? []);
	// Until the saved layout is known, no icon: they would jump.
	const capsule = layout.status === "loading" ? [] : placed(arranged.capsule).slice(0, room);
	const hidden = capsuleHidden({ direction, isAtBottom, pinned: open || sourcesOpen });
	const disabled = (tool: SessionTool) => tool.kind === "plan" ? !tool.steps : tool.kind === "sources" && isArchived;

	/** `tile` is the panel's button; otherwise the capsule's icon. */
	const button = (tool: SessionTool, tile: boolean) => {
		if (tool.kind === "control") return null;
		if (tool.kind === "action") return context && <ActionButton item={tool.item} context={context} captureContext={captureContext}
			iconOnly={!tile} className={tile ? `${TILE} [&>:first-child]:size-[17px] [&>span:last-child]:line-clamp-2 [&>span:last-child]:max-w-full [&>span:last-child]:whitespace-normal [&>span:last-child]:wrap-anywhere` : `${CAPSULE_BUTTON} [&>:first-child]:size-[17px]`}
			onAdmit={tile ? closePanel : close} />;
		const Icon = tool.kind === "plan" ? WaypointsIcon : BookOpenIcon;
		const line = status(tool);
		const element = <button type="button" data-testid={`session-tool${tile ? "-tile" : ""}-${tool.kind}`}
			aria-label={tile ? undefined : tool.name} disabled={disabled(tool)} className={tile ? TILE : CAPSULE_BUTTON}
			onClick={event => {
				if (tool.kind === "plan") openPlanTool(event.detail === 0);
				else if (!tile && sourcesOpen) setSourcesOpen(false);
				else openSources();
			}}>
			<Icon className={ICON} aria-hidden="true" />
			{tile && <span className="block w-full min-w-0">
				<span className="block truncate">{tool.name}</span>
				<span className="block truncate text-xs font-normal text-muted-foreground">{line}</span>
			</span>}
		</button>;
		return tile ? element : <Hint label={tool.name} side="bottom">{element}</Hint>;
	};

	return (
		<>
			<div ref={slotRef} data-session-tools-slot="" className="lh-wco-floating pointer-events-none absolute top-2 z-10 flex w-full justify-end">
				<div ref={capsuleRef} data-testid="session-tools" data-hidden={hidden || undefined} onFocus={() => setDirection("up")}
					className={`lh-no-drag flex gap-0.5 rounded-lg border border-border p-[3px] lh-surface-floating transition-[opacity,translate] motion-reduce:transition-none ${hidden ? "-translate-y-2 opacity-0" : "pointer-events-auto"} ${open && covered ? "opacity-0" : ""}`}>
					{capsule.map(tool => <span key={tool.id} className="contents">{button(tool, false)}</span>)}
					{capsule.length > 0 && <span aria-hidden="true" className="mx-0.5 my-1.5 w-px bg-border" />}
					<Hint label="All tools" action="toggle-tools" side="bottom">
						<button ref={allToolsRef} type="button" data-testid="session-tools-all" aria-label="All tools" aria-haspopup="dialog" aria-expanded={open}
							onClick={() => { if (open) setPanel("closed"); else openPanel(); }} className={CAPSULE_BUTTON}>
							<LayoutGridIcon className={ICON} aria-hidden="true" />
						</button>
					</Hint>
				</div>
			</div>
			{open && (
				<AnchoredPopover anchorRef={capsuleRef} opener={allToolsRef.current} title="Session tools" testid="session-tools-panel"
					// Over the capsule, unless window controls or the panel button own the corner.
					getAnchorRect={() => {
						const slot = slotRef.current, box = capsuleRef.current?.getBoundingClientRect();
						if (!slot?.parentElement || !box) return null;
						const reserved = slot.parentElement.getBoundingClientRect().right - slot.getBoundingClientRect().right > 9;
						// Its corner would show around the panel; focus still returns to it.
						setCovered(!reserved);
						return { left: box.left, right: box.right, top: box.top, bottom: reserved ? box.bottom + 4 : box.top };
					}}
					gap={0} align="right" followAnchor returnFocus tabLoop="capture" initialFocusSelector="[data-session-tile] > button"
					onClose={reason => {
						if (reason === "escape" && cancelDragRef.current?.()) return "handled-without-close";
						setPanel("closed");
						return "closed";
					}}
					className="w-[22.5rem] rounded-xl border border-border lh-surface-raised p-3 has-data-dragging:cursor-grabbing animate-[session-tools-drop_var(--lh-duration-180)_ease-out] motion-reduce:animate-none">
					<div className="mb-2.5 ml-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
						{panel === "edit" ? <span>Drag to rearrange</span> : <>
							{!dormant && <span data-testid="session-tools-phase">{kind === "practice" ? "Practice" : CHIP_LABEL[phase]}</span>}
							{!dormant && kind !== "practice" && <CoverageStatus chatId={chatId} refreshKey={coverageTick} />}
						</>}
						<span className="flex-1" aria-hidden="true" />
						{/* One button, so it keeps the focus; without a confirmed layout a save could erase the real one. */}
						<button type="button" disabled={layout.status !== "ready"} onClick={() => setPanel(panel === "edit" ? "open" : "edit")} className={HEADER_BUTTON}>
							{panel === "edit" ? "Done" : "Edit"}
						</button>
						{panel === "open" && <button type="button" aria-label="Close" onClick={closePanel} className={HEADER_BUTTON}>
							<ChevronUpIcon className="size-4" aria-hidden="true" />
						</button>}
					</div>
					{layout.saveFailed && <p role="alert" className="mx-1 mb-2.5 text-xs text-destructive">Couldn&apos;t save the layout. Try again.</p>}
					{panel === "edit" ? <SessionToolsEditor tools={available.map(tool => ({ ...tool, status: status(tool), icon: icon(tool) }))}
						layout={layout.desired} onMove={saveSessionToolsLayout} cancelDragRef={cancelDragRef} />
					: <div ref={gridRef} className="grid grid-cols-3 gap-2" onKeyDown={walkTiles}
						onFocus={event => {
							const tile = event.target.closest("[data-session-tile], [data-session-control]");
							heldRef.current = tile && { tile, after: tilesAfter(tile) };
						}}
						// React reports no blur for a tile it removes, only when the focus really moves on.
						onBlur={() => { heldRef.current = null; }}>
						{placed([...arranged.capsule, ...arranged.panel]).map(tool => tool.kind === "control"
							? page && <div key={tool.id} data-session-control="" className={`col-span-2 flex min-w-0 flex-col justify-between gap-1.5 ${TILE_SURFACE} p-[11px]`}>
								<span className="truncate text-xs text-muted-foreground">{tool.name}</span>
								<TopBarMount item={tool.item} page={page} readContext={topBarReader(page, context, captureContext)} />
							</div>
							: <div key={tool.id} data-session-tile={tool.id} className="min-w-0">{button(tool, true)}</div>)}
					</div>}
				</AnchoredPopover>
			)}
			{sourcesOpen && <SourcesPanel anchorRef={capsuleRef} onClose={closeSources} shelf={shelf} sourceDocuments={sourceDocuments} />}
		</>
	);
}
