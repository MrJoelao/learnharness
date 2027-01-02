"use client";

import {
	useEffect,
	useMemo,
	useRef,
	useState,
	type KeyboardEvent as ReactKeyboardEvent,
	type PointerEvent as ReactPointerEvent,
	type ReactNode,
} from "react";
import { XIcon } from "lucide-react";
import type { PluginDashboardCardSize } from "@/src/core";
import {
	CARD_SIZE_CLASS,
	CARD_SIZE_COLS,
	buildDefaultDashboardLayout,
	readSavedDashboardLayout,
	reconcileDashboardLayout,
	reorderDashboardCard,
	resizeDashboardCard,
	saveDashboardLayout,
	setDashboardCardHidden,
	snapColsToAllowedSize,
	type DashboardCardDescriptor,
	type DashboardLayoutState,
	type DashboardStorageKey,
	type DashboardWidgetCategory,
} from "@/components/dashboard-layout";
import { cn } from "@/lib/utils";

const GRID_COLUMNS = 12;
const GRID_GAP_PX = 14;

const CATEGORY_LABEL: Record<DashboardWidgetCategory, string> = {
	collections: "Collections",
	study: "Study",
	shortcuts: "Shortcuts",
	plugins: "Plugins",
};

const CATEGORY_ORDER: readonly DashboardWidgetCategory[] = ["study", "collections", "shortcuts", "plugins"];

export function EditableCardTitle({
	id,
	value,
	defaultTitle,
	editing,
	className,
	onRename,
}: {
	id: string;
	value: string;
	defaultTitle: string;
	editing: boolean;
	className?: string;
	onRename: (next: string) => void;
}) {
	const [draft, setDraft] = useState(value);
	const [focused, setFocused] = useState(false);

	useEffect(() => {
		if (!focused) setDraft(value);
	}, [value, focused, editing]);

	if (!editing) {
		return <span className={className}>{value}</span>;
	}
	return (
		<input
			type="text"
			data-no-card-drag="true"
			data-testid={`card-title-input-${id}`}
			aria-label={`Rename ${defaultTitle} card`}
			value={draft}
			placeholder={defaultTitle}
			onPointerDown={(event) => event.stopPropagation()}
			onClick={(event) => event.stopPropagation()}
			onFocus={() => setFocused(true)}
			onBlur={() => {
				setFocused(false);
				const cleaned = draft.trim();
				if (!cleaned) {
					setDraft(defaultTitle);
					onRename("");
				} else if (cleaned !== value) {
					onRename(cleaned);
				}
			}}
			onChange={(event) => {
				const next = event.target.value;
				setDraft(next);
				if (next.trim()) onRename(next);
			}}
			className={cn(
				"min-w-[80px] max-w-[240px] rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-foreground transition-colors hover:border-border focus:border-foreground/50 focus:bg-background focus:outline-none",
				className,
			)}
		/>
	);
}

export function DashboardCardShell({
	id,
	title,
	size,
	allowedSizes,
	editing,
	resizing,
	dragging,
	dropTarget,
	onStartResize,
	onStepResize,
	onStartDrag,
	onHide,
	onMove,
	children,
}: {
	id: string;
	title: string;
	size: PluginDashboardCardSize;
	allowedSizes: readonly PluginDashboardCardSize[];
	editing: boolean;
	resizing: boolean;
	dragging: boolean;
	dropTarget: boolean;
	onStartResize: (event: ReactPointerEvent<HTMLButtonElement>) => void;
	onStepResize: (delta: -1 | 1) => void;
	onStartDrag: (event: ReactPointerEvent<HTMLDivElement>) => void;
	onHide: () => void;
	onMove: (delta: -1 | 1) => void;
	children: ReactNode;
}) {
	const canResize = allowedSizes.length > 1;

	function onHandleKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
		if (event.key === "ArrowLeft") {
			event.preventDefault();
			onStepResize(-1);
		} else if (event.key === "ArrowRight") {
			event.preventDefault();
			onStepResize(1);
		}
	}

	function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
		if (!editing) return;
		const target = event.target as HTMLElement | null;
		if (target?.closest("[data-no-card-drag]")) return;
		onStartDrag(event);
	}

	return (
		<div
			data-dashboard-card={id}
			data-card-size={size}
			onPointerDown={handlePointerDown}
			className={cn(
				"relative min-w-0 transition-[transform,opacity] duration-150",
				CARD_SIZE_CLASS[size],
				editing && "cursor-grab select-none rounded-xl ring-1 ring-border hover:ring-foreground/35",
				dragging && "cursor-grabbing opacity-55 ring-2 ring-foreground/50",
				dropTarget && "ring-2 ring-foreground/70",
				resizing && "z-20 ring-2 ring-foreground/60",
			)}
		>
			<div>{children}</div>

			{editing && (
				<>
					<button
						type="button"
						data-no-card-drag="true"
						data-testid={`card-hide-${id}`}
						aria-label={`Hide ${title}`}
						title={`Hide ${title}`}
						onPointerDown={(event) => event.stopPropagation()}
						onClick={onHide}
						className="lh-surface-raised absolute -right-2 -top-2 z-30 inline-flex size-6 cursor-pointer items-center justify-center rounded-full border border-border text-muted-foreground shadow-sm transition-colors hover:border-foreground/40 hover:text-foreground"
					>
						<XIcon className="size-3.5" aria-hidden="true" />
					</button>

					<div className="lh-surface-raised absolute -top-3 left-3 z-30 flex items-center overflow-hidden rounded-md border border-border shadow-sm">
						<button type="button" data-no-card-drag="true" aria-label={`Move ${title} earlier`} onPointerDown={(event) => event.stopPropagation()} onClick={() => onMove(-1)} className="cursor-pointer px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">←</button>
						<span className="h-3 w-px bg-border" aria-hidden="true" />
						<button type="button" data-no-card-drag="true" aria-label={`Move ${title} later`} onPointerDown={(event) => event.stopPropagation()} onClick={() => onMove(1)} className="cursor-pointer px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">→</button>
					</div>

					{canResize && (
						<button
							type="button"
							data-no-card-drag="true"
							data-testid={`card-resize-handle-${id}`}
							aria-label={`Drag to resize ${title} (${CARD_SIZE_COLS[size]} of ${GRID_COLUMNS} columns)`}
							title="Drag horizontally to resize"
							onPointerDown={onStartResize}
							onKeyDown={onHandleKeyDown}
							className="group absolute -right-2.5 top-1/2 z-30 flex h-12 w-5 -translate-y-1/2 cursor-ew-resize items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
						>
							<span
								className={cn(
									"h-8 w-1.5 rounded-full border border-border bg-background transition-all group-hover:h-10 group-hover:bg-foreground",
									resizing && "h-10 bg-foreground",
								)}
							/>
						</button>
					)}

					{resizing && (
						<div className="pointer-events-none absolute bottom-2 right-3 z-30 rounded-md border border-border bg-background px-2 py-0.5 font-mono text-[11px] tabular-nums text-foreground shadow-sm">
							{CARD_SIZE_COLS[size]} / {GRID_COLUMNS}
						</div>
					)}
				</>
			)}
		</div>
	);
}

export interface CatalogDragState {
	id: string;
	x: number;
	y: number;
	width: number;
	offsetX: number;
	offsetY: number;
}

export function useWidgetBoardState({
	storageKey,
	availableDescriptors,
}: {
	storageKey?: DashboardStorageKey;
	availableDescriptors: readonly DashboardCardDescriptor[];
}) {
	const [savedLayout, setSavedLayout] = useState<DashboardLayoutState | null>(null);
	const [editing, setEditing] = useState(false);
	const [widgetCatalogOpen, setWidgetCatalogOpen] = useState(false);
	const [resizingId, setResizingId] = useState<string | null>(null);
	const [snapLineX, setSnapLineX] = useState<number | null>(null);
	const [draggingId, setDraggingId] = useState<string | null>(null);
	const [dropTargetId, setDropTargetId] = useState<string | null>(null);
	const [catalogDrag, setCatalogDrag] = useState<CatalogDragState | null>(null);
	const [boardDropActive, setBoardDropActive] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);
	const gridRef = useRef<HTMLDivElement>(null);
	const catalogGhostRef = useRef<HTMLDivElement>(null);
	const persistTimerRef = useRef<number | null>(null);
	const pendingPersistRef = useRef<DashboardLayoutState | null>(null);

	useEffect(() => {
		const flush = () => {
			if (persistTimerRef.current !== null) {
				window.clearTimeout(persistTimerRef.current);
				persistTimerRef.current = null;
			}
			const pending = pendingPersistRef.current;
			if (!pending) return;
			pendingPersistRef.current = null;
			saveDashboardLayout(pending, storageKey, (message) => setSaveError(message));
		};
		window.addEventListener("pagehide", flush);
		return () => {
			window.removeEventListener("pagehide", flush);
			flush();
		};
	}, [storageKey]);

	useEffect(() => {
		setSavedLayout(readSavedDashboardLayout(storageKey));
	}, [storageKey]);

	useEffect(() => {
		if (!editing || widgetCatalogOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape" && !event.defaultPrevented) {
				setEditing(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [editing, widgetCatalogOpen]);

	const layout = useMemo(
		() => reconcileDashboardLayout(savedLayout, availableDescriptors),
		[savedLayout, availableDescriptors],
	);

	const layoutRef = useRef(layout);
	layoutRef.current = layout;

	const descriptorById = useMemo(
		() => new Map(availableDescriptors.map((item) => [item.id, item])),
		[availableDescriptors],
	);

	function commitLayout(next: DashboardLayoutState, options?: { deferPersist?: boolean }) {
		const base = layoutRef.current;
		const latest = pendingPersistRef.current ?? readSavedDashboardLayout(storageKey) ?? base;
		const merged = { ...latest };
		for (const key of ["title", "cover", "views", "cards"] as const) {
			if (base[key] !== next[key] && JSON.stringify(base[key]) !== JSON.stringify(next[key])) {
				Object.assign(merged, { [key]: next[key] });
			}
		}
		if (base.notes !== next.notes) {
			const notes = { ...latest.notes };
			for (const id of new Set([...Object.keys(base.notes ?? {}), ...Object.keys(next.notes ?? {})])) {
				if (base.notes?.[id] !== next.notes?.[id]) {
					if (next.notes?.[id] === undefined) delete notes[id];
					else notes[id] = next.notes[id];
				}
			}
			merged.notes = notes;
		}
		layoutRef.current = merged;
		setSavedLayout(merged);
		setSaveError(null);
		if (options?.deferPersist) {
			pendingPersistRef.current = merged;
			if (persistTimerRef.current !== null) {
				window.clearTimeout(persistTimerRef.current);
			}
			persistTimerRef.current = window.setTimeout(() => {
				persistTimerRef.current = null;
				const toWrite = pendingPersistRef.current;
				pendingPersistRef.current = null;
				if (toWrite) {
					saveDashboardLayout(toWrite, storageKey, (message) => setSaveError(message));
				}
			}, 300);
			return;
		}
		if (persistTimerRef.current !== null) {
			window.clearTimeout(persistTimerRef.current);
			persistTimerRef.current = null;
		}
		pendingPersistRef.current = null;
		saveDashboardLayout(merged, storageKey, (message) => setSaveError(message));
	}

	function resetLayout() {
		const current = readSavedDashboardLayout(storageKey) ?? layoutRef.current;
		const next = {
			...buildDefaultDashboardLayout(availableDescriptors),
			...(current.title ? { title: current.title } : {}),
			...(current.views ? { views: current.views } : {}),
			...(current.notes ? { notes: current.notes } : {}),
			...(current.cover ? { cover: current.cover } : {}),
		};
		commitLayout(next);
	}

	function startResize(id: string, allowedSizes: readonly PluginDashboardCardSize[], event: ReactPointerEvent<HTMLButtonElement>) {
		if (!event.isPrimary || event.button !== 0) return;
		event.preventDefault();
		event.stopPropagation();
		const grid = gridRef.current;
		const cardEl = event.currentTarget.closest<HTMLElement>("[data-dashboard-card]");
		if (!grid || !cardEl) return;

		const gridRect = grid.getBoundingClientRect();
		const cardLeft = cardEl.getBoundingClientRect().left;
		const colWidth = (gridRect.width - GRID_GAP_PX * (GRID_COLUMNS - 1)) / GRID_COLUMNS;
		if (colWidth <= 0) return;

		const snapXFor = (size: PluginDashboardCardSize) => {
			const cols = CARD_SIZE_COLS[size];
			return Math.min(gridRect.width, Math.max(0, (cardLeft - gridRect.left) + cols * colWidth + (cols - 1) * GRID_GAP_PX));
		};

		const initialEntry = layoutRef.current.cards.find((c) => c.id === id);
		dragCleanupRef.current?.();
		setResizingId(id);
		setSnapLineX(initialEntry ? snapXFor(initialEntry.size) : null);
		const onMove = (moveEvent: PointerEvent) => {
			const desiredWidth = Math.max(colWidth, moveEvent.clientX - cardLeft);
			const rawCols = Math.max(1, Math.min(GRID_COLUMNS, Math.round((desiredWidth + GRID_GAP_PX) / (colWidth + GRID_GAP_PX))));
			const snapped = snapColsToAllowedSize(rawCols, allowedSizes);
			setSnapLineX(snapXFor(snapped));
			const currentEntry = layoutRef.current.cards.find((c) => c.id === id);
			if (currentEntry && currentEntry.size !== snapped) {
				commitLayout(resizeDashboardCard(layoutRef.current, id, snapped));
			}
		};
		const cleanup = () => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onUp);
			if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
		};
		const onUp = () => {
			setResizingId(null);
			setSnapLineX(null);
			cleanup();
		};
		dragCleanupRef.current = cleanup;
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onUp);
	}

	function stepResize(id: string, allowedSizes: readonly PluginDashboardCardSize[], delta: -1 | 1) {
		const currentEntry = layoutRef.current.cards.find((c) => c.id === id);
		if (!currentEntry) return;
		const idx = allowedSizes.indexOf(currentEntry.size);
		const nextIdx = Math.max(0, Math.min(allowedSizes.length - 1, idx + delta));
		const nextSize = allowedSizes[nextIdx];
		if (nextSize && nextSize !== currentEntry.size) {
			commitLayout(resizeDashboardCard(layoutRef.current, id, nextSize));
		}
	}

	const dragCleanupRef = useRef<(() => void) | null>(null);

	useEffect(() => {
		return () => {
			dragCleanupRef.current?.();
			dragCleanupRef.current = null;
		};
	}, []);

	function startDrag(id: string, event: ReactPointerEvent<HTMLDivElement>) {
		if (!event.isPrimary || event.button !== 0) return;
		dragCleanupRef.current?.();
		const startX = event.clientX;
		const startY = event.clientY;
		let active = false;
		let currentTarget: string | null = null;
		let rafId: number | null = null;
		let latestX = startX;
		let latestY = startY;

		const flushMove = () => {
			rafId = null;
			const under = document.elementFromPoint(latestX, latestY);
			const targetCard = under?.closest<HTMLElement>("[data-dashboard-card]");
			const targetId = targetCard?.dataset.dashboardCard ?? null;
			const nextTarget = targetId && targetId !== id ? targetId : null;
			if (nextTarget !== currentTarget) {
				currentTarget = nextTarget;
				setDropTargetId(currentTarget);
			}
		};

		const onMove = (moveEvent: PointerEvent) => {
			latestX = moveEvent.clientX;
			latestY = moveEvent.clientY;
			if (!active) {
				if (Math.hypot(latestX - startX, latestY - startY) < 6) return;
				active = true;
				setDraggingId(id);
			}
			if (rafId === null) {
				rafId = window.requestAnimationFrame(flushMove);
			}
		};

		const cleanup = () => {
			if (rafId !== null) {
				window.cancelAnimationFrame(rafId);
				rafId = null;
			}
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onUp);
			if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
		};

		const onUp = () => {
			if (active && currentTarget) {
				commitLayout(reorderDashboardCard(layoutRef.current, id, currentTarget));
			}
			setDraggingId(null);
			setDropTargetId(null);
			cleanup();
		};

		dragCleanupRef.current = cleanup;
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onUp);
	}

	function startCatalogDrag(id: string, event: ReactPointerEvent<HTMLDivElement>) {
		if (!event.isPrimary || event.button !== 0) return;
		event.preventDefault();
		dragCleanupRef.current?.();
		const rect = event.currentTarget.getBoundingClientRect();
		const startX = event.clientX;
		const startY = event.clientY;
		const offsetX = startX - rect.left;
		const offsetY = startY - rect.top;
		let active = false;
		let currentTarget: string | null = null;
		let overBoard = false;
		let rafId: number | null = null;
		let latestX = startX;
		let latestY = startY;

		const flushMove = () => {
			rafId = null;
			const ghost = catalogGhostRef.current;
			if (ghost) {
				ghost.style.transform = `translate3d(${latestX - offsetX}px, ${latestY - offsetY}px, 0)`;
			}
			const under = document.elementFromPoint(latestX, latestY);
			const targetCard = under?.closest<HTMLElement>("[data-dashboard-card]");
			const targetId = targetCard?.dataset.dashboardCard ?? null;
			const inDropzone = Boolean(under?.closest("[data-widget-board-dropzone]"));
			const nextOver = Boolean(targetId || inDropzone);
			const nextTarget = targetId && targetId !== id ? targetId : null;
			if (nextTarget !== currentTarget) {
				currentTarget = nextTarget;
				setDropTargetId(currentTarget);
			}
			if (nextOver !== overBoard) {
				overBoard = nextOver;
				setBoardDropActive(overBoard);
			}
		};

		const onMove = (moveEvent: PointerEvent) => {
			latestX = moveEvent.clientX;
			latestY = moveEvent.clientY;
			if (!active) {
				if (Math.hypot(latestX - startX, latestY - startY) < 5) return;
				active = true;
				setCatalogDrag({
					id,
					x: latestX,
					y: latestY,
					width: rect.width,
					offsetX,
					offsetY,
				});
			}
			if (rafId === null) {
				rafId = window.requestAnimationFrame(flushMove);
			}
		};

		const cleanup = () => {
			if (rafId !== null) {
				window.cancelAnimationFrame(rafId);
				rafId = null;
			}
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onUp);
			if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
		};

		const onUp = () => {
			if (active && overBoard) {
				let next = setDashboardCardHidden(layoutRef.current, id, false);
				if (currentTarget) {
					next = reorderDashboardCard(next, id, currentTarget);
				}
				commitLayout(next);
			}
			setCatalogDrag(null);
			setDropTargetId(null);
			setBoardDropActive(false);
			cleanup();
		};

		dragCleanupRef.current = cleanup;
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onUp);
	}

	const visibleCards = useMemo(
		() => layout.cards.filter((entry) => !entry.hidden),
		[layout.cards],
	);

	const visibleIdSet = useMemo(
		() => new Set(visibleCards.map((entry) => entry.id)),
		[visibleCards],
	);

	return {
		layout,
		layoutRef,
		descriptorById,
		visibleCards,
		visibleIdSet,
		editing,
		setEditing,
		widgetCatalogOpen,
		setWidgetCatalogOpen,
		resizingId,
		snapLineX,
		draggingId,
		dropTargetId,
		catalogDrag,
		boardDropActive,
		saveError,
		gridRef,
		catalogGhostRef,
		commitLayout,
		resetLayout,
		startResize,
		stepResize,
		startDrag,
		startCatalogDrag,
	};
}

export function WidgetBoardGrid({
	board,
	renderCard,
	gapClassName = "gap-3.5",
}: {
	board: ReturnType<typeof useWidgetBoardState>;
	renderCard: (id: string, size: PluginDashboardCardSize, customTitle: string | undefined, defaultTitle: string) => ReactNode;
	gapClassName?: string;
}) {
	return (
		<div
			data-widget-board-dropzone="true"
			className={cn(
				"relative min-h-[240px] rounded-xl transition-shadow",
				board.boardDropActive && !board.dropTargetId && "ring-1 ring-foreground/30",
			)}
		>
			{board.snapLineX !== null && (
				<div
					aria-hidden="true"
					data-testid="dashboard-snap-line"
					style={{ left: `${board.snapLineX}px` }}
					className="pointer-events-none absolute inset-y-0 z-30 w-px bg-foreground/40 transition-[left] duration-100"
				/>
			)}

			<div ref={board.gridRef} className={cn("relative z-10 grid grid-flow-dense grid-cols-12 items-start", gapClassName)}>
				{board.visibleCards.map((entry) => {
					const desc = board.descriptorById.get(entry.id);
					if (!desc) return null;
					const effectiveTitle = entry.customTitle ?? desc.title;
					return (
						<DashboardCardShell
							key={entry.id}
							id={entry.id}
							title={effectiveTitle}
							size={entry.size}
							allowedSizes={desc.allowedSizes}
							editing={board.editing}
							resizing={board.resizingId === entry.id}
							dragging={board.draggingId === entry.id}
							dropTarget={board.dropTargetId === entry.id}
							onStartResize={(event) => board.startResize(entry.id, desc.allowedSizes, event)}
							onStepResize={(delta) => board.stepResize(entry.id, desc.allowedSizes, delta)}
							onStartDrag={(event) => board.startDrag(entry.id, event)}
							onMove={(delta) => {
								const index = board.visibleCards.findIndex((card) => card.id === entry.id);
								const target = board.visibleCards[index + delta];
								if (target) board.commitLayout(reorderDashboardCard(board.layoutRef.current, entry.id, target.id));
							}}
							onHide={() => board.commitLayout(setDashboardCardHidden(board.layoutRef.current, entry.id, true))}
						>
							{renderCard(entry.id, entry.size, entry.customTitle, desc.title)}
						</DashboardCardShell>
					);
				})}
			</div>
		</div>
	);
}

export function WidgetCatalogDrawer({
	open,
	onClose,
	board,
	availableDescriptors,
	renderPreview,
}: {
	open: boolean;
	onClose: () => void;
	board: ReturnType<typeof useWidgetBoardState>;
	availableDescriptors: readonly DashboardCardDescriptor[];
	renderPreview: (desc: DashboardCardDescriptor, previewSize: PluginDashboardCardSize) => ReactNode;
}) {
	const [activeCategory, setActiveCategory] = useState<DashboardWidgetCategory | "all">("all");

	const availableCategories = useMemo(
		() => CATEGORY_ORDER.filter((cat) => availableDescriptors.some((d) => d.category === cat)),
		[availableDescriptors],
	);

	const filteredItems = useMemo(() => {
		if (activeCategory === "all") return availableDescriptors;
		return availableDescriptors.filter((desc) => desc.category === activeCategory);
	}, [availableDescriptors, activeCategory]);

	useEffect(() => {
		if (!open) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				onClose();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [open, onClose]);

	if (!open) return null;

	const draggedDesc = board.catalogDrag
		? availableDescriptors.find((d) => d.id === board.catalogDrag?.id) ?? null
		: null;

	return (
		<>
			<aside
				aria-label="Add widget"
				data-testid="widget-catalog-dialog"
				className="lh-surface-floating fixed inset-y-0 right-0 z-40 flex min-h-0 w-[340px] max-w-[85vw] shrink-0 flex-col border-l border-border bg-background xl:static xl:z-auto xl:w-[356px] xl:shadow-none"
			>
				<div className="flex items-center justify-between border-b border-border px-5 py-3">
					<div>
						<h2 className="font-ui text-sm font-semibold text-foreground">Widgets</h2>
						<p className="text-[11px] text-muted-foreground">Drag onto the board to place</p>
					</div>
					<button
						type="button"
						aria-label="Close widget drawer"
						onClick={onClose}
						className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
					>
						<XIcon className="size-4" aria-hidden="true" />
					</button>
				</div>

				{availableCategories.length > 1 && (
					<div className="flex flex-wrap items-center gap-1 border-b border-border px-4 py-2">
						<button
							type="button"
							onClick={() => setActiveCategory("all")}
							className={cn(
								"cursor-pointer rounded-md px-2 py-1 text-xs transition-colors",
								activeCategory === "all"
									? "bg-accent font-medium text-foreground"
									: "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
							)}
						>
							All
						</button>
						{availableCategories.map((cat) => (
							<button
								key={cat}
								type="button"
								onClick={() => setActiveCategory(cat)}
								className={cn(
									"cursor-pointer rounded-md px-2 py-1 text-xs transition-colors",
									activeCategory === cat
										? "bg-accent font-medium text-foreground"
										: "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
								)}
							>
								{CATEGORY_LABEL[cat]}
							</button>
						))}
					</div>
				)}

				<div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
					{filteredItems.map((desc) => {
						const isVisible = board.visibleIdSet.has(desc.id);
						const isDraggingThis = board.catalogDrag?.id === desc.id;
						const smallestSize = desc.allowedSizes[0] ?? "compact";
						return (
							<div
								key={desc.id}
								onPointerDown={(event) => board.startCatalogDrag(desc.id, event)}
								className={cn(
									"lh-widget-preview-shadow min-w-0 cursor-grab select-none rounded-xl text-left active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
									isVisible && !isDraggingThis && "opacity-50 hover:opacity-80",
									isDraggingThis && "opacity-30",
								)}
							>
								<button type="button" data-testid={`widget-catalog-toggle-${desc.id}`} onPointerDown={(event) => event.stopPropagation()} onClick={() => board.commitLayout(setDashboardCardHidden(board.layoutRef.current, desc.id, isVisible))} className="w-full px-3 py-2 text-left text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
									{isVisible ? "Hide" : "Add"} {desc.title}
								</button>
								<div aria-hidden="true" inert className="pointer-events-none select-none">
									{renderPreview(desc, smallestSize)}
								</div>
							</div>
						);
					})}
				</div>
			</aside>

			{board.catalogDrag && draggedDesc && (
				<div
					ref={board.catalogGhostRef}
					aria-hidden="true"
					style={{
						left: 0,
						top: 0,
						transform: `translate3d(${board.catalogDrag.x - board.catalogDrag.offsetX}px, ${board.catalogDrag.y - board.catalogDrag.offsetY}px, 0)`,
						width: `${board.catalogDrag.width}px`,
					}}
					className="lh-widget-drag-shadow pointer-events-none fixed z-50 rounded-xl bg-background will-change-transform"
				>
					<div inert className="pointer-events-none select-none">
						{renderPreview(draggedDesc, draggedDesc.allowedSizes[0] ?? "compact")}
					</div>
				</div>
			)}
		</>
	);
}
