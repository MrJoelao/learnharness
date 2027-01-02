"use client";

import Link from "next/link";
import {
	useEffect,
	useMemo,
	useRef,
	useState,
	type PointerEvent as ReactPointerEvent,
	type ReactNode,
} from "react";
import {
	ArrowLeftIcon,
	ArrowRightIcon,
	ArrowUpDownIcon,
	CheckIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	EyeIcon,
	LayersIcon,
	LayoutGridIcon,
	ListFilterIcon,
	RotateCcwIcon,
	SearchIcon,
	SlidersHorizontalIcon,
	Table2Icon,
	XIcon,
} from "lucide-react";
import type { PluginDashboardCardSize } from "@/src/core";
import type { CollectionLayoutMode, CollectionViewConfig } from "@/components/dashboard-layout";
import { cn } from "@/lib/utils";

export interface CollectionFieldDef<T> {
	id: string;
	label: string;
	icon?: ReactNode;
	required?: boolean;
	defaultVisible: boolean;
	minWidth?: number;
	defaultWidth?: number;
	align?: "left" | "right";
	truncate?: boolean;
	renderCell: (item: T) => ReactNode;
	renderCardMeta?: (item: T) => ReactNode;
	sortValue?: (item: T) => string | number;
	facetValue?: (item: T) => { value: string; label: string } | null;
	searchText?: (item: T) => string;
}

type OpenMenu = null | "filter" | "sort" | "settings";
type SettingsSubpanel = "main" | "layout" | "properties" | "group";

function galleryGridClass(size: PluginDashboardCardSize): string {
	if (size === "compact") return "grid-cols-1";
	if (size === "medium") return "grid-cols-1 sm:grid-cols-2";
	if (size === "full") return "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4";
	return "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3";
}

export function CollectionView<T>({
	viewId,
	headingId,
	title,
	icon,
	items,
	getId,
	fields,
	defaultLayout,
	cardSize,
	config,
	editing,
	onChangeConfig,
	renderGalleryPreview,
	renderGalleryTitle,
	onItemClick,
	getItemHref,
	emptyMessage,
	emptyAction,
	maxRows,
}: {
	viewId: string;
	headingId: string;
	title: ReactNode;
	icon?: ReactNode;
	items: readonly T[];
	getId: (item: T) => string;
	fields: readonly CollectionFieldDef<T>[];
	defaultLayout: CollectionLayoutMode;
	cardSize: PluginDashboardCardSize;
	config: CollectionViewConfig | undefined;
	editing: boolean;
	onChangeConfig: (next: CollectionViewConfig | undefined) => void;
	renderGalleryPreview: (item: T) => ReactNode;
	renderGalleryTitle: (item: T) => ReactNode;
	onItemClick?: (item: T) => void;
	getItemHref?: (item: T) => string;
	emptyMessage: string;
	emptyAction?: ReactNode;
	maxRows?: number;
}) {
	const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
	const [settingsPanel, setSettingsPanel] = useState<SettingsSubpanel>("main");
	const [searchOpen, setSearchOpen] = useState(false);
	const [searchQuery, setSearchQuery] = useState("");
	const [resizingFieldId, setResizingFieldId] = useState<string | null>(null);
	const toolbarRef = useRef<HTMLDivElement>(null);
	const searchInputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (!openMenu) return;
		const onPointerDown = (event: PointerEvent) => {
			if (!toolbarRef.current?.contains(event.target as Node)) {
				setOpenMenu(null);
			}
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") setOpenMenu(null);
		};
		window.addEventListener("pointerdown", onPointerDown);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("pointerdown", onPointerDown);
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [openMenu]);

	useEffect(() => {
		if (searchOpen) searchInputRef.current?.focus();
	}, [searchOpen]);

	const layoutMode: CollectionLayoutMode = config?.layout ?? defaultLayout;

	const defaultVisibleIds = useMemo(
		() => fields.filter((f) => f.defaultVisible).map((f) => f.id),
		[fields],
	);

	const fieldById = useMemo(() => new Map(fields.map((f) => [f.id, f])), [fields]);

	const visibleFieldIds = useMemo(() => {
		const raw = config?.visibleFields;
		const base = raw && raw.length > 0 ? raw.filter((id) => fieldById.has(id)) : defaultVisibleIds;
		const requiredIds = fields.filter((f) => f.required).map((f) => f.id);
		const next = [...base];
		for (const req of requiredIds) {
			if (!next.includes(req)) next.unshift(req);
		}
		return next;
	}, [config?.visibleFields, defaultVisibleIds, fieldById, fields]);

	const visibleFields = useMemo(
		() => visibleFieldIds.map((id) => fieldById.get(id)).filter((f): f is CollectionFieldDef<T> => Boolean(f)),
		[visibleFieldIds, fieldById],
	);

	const sortableFields = useMemo(() => fields.filter((f) => Boolean(f.sortValue)), [fields]);
	const facetFields = useMemo(() => fields.filter((f) => Boolean(f.facetValue)), [fields]);

	// Compute distinct facet options per facet field
	const facetOptionsByField = useMemo(() => {
		const map = new Map<string, { value: string; label: string; count: number }[]>();
		for (const field of facetFields) {
			const counts = new Map<string, { value: string; label: string; count: number }>();
			for (const item of items) {
				const facet = field.facetValue?.(item);
				if (!facet) continue;
				const prev = counts.get(facet.value);
				if (prev) prev.count += 1;
				else counts.set(facet.value, { value: facet.value, label: facet.label, count: 1 });
			}
			map.set(field.id, Array.from(counts.values()).sort((a, b) => a.label.localeCompare(b.label)));
		}
		return map;
	}, [facetFields, items]);

	const [draftWidths, setDraftWidths] = useState<Record<string, number> | null>(null);
	const resizeCleanupRef = useRef<(() => void) | null>(null);

	useEffect(() => {
		return () => {
			resizeCleanupRef.current?.();
			resizeCleanupRef.current = null;
		};
	}, []);

	const activeFilter = config?.filter ?? null;
	const activeSort = config?.sort ?? null;
	const activeGroupBy = config?.groupBy ?? null;
	const customWidths = draftWidths ?? config?.widths ?? {};
	const hasCustomWidths = Object.keys(customWidths).length > 0;

	function updateConfig(patch: Partial<CollectionViewConfig>) {
		const next: CollectionViewConfig = {
			...(config ?? {}),
			...patch,
		};
		if (next.filter === null) delete next.filter;
		if (next.sort === null) delete next.sort;
		if (next.groupBy === null) delete next.groupBy;
		if (next.layout === defaultLayout) delete next.layout;
		onChangeConfig(Object.keys(next).length > 0 ? next : undefined);
	}

	function toggleField(fieldId: string) {
		const def = fieldById.get(fieldId);
		if (!def || def.required) return;
		const exists = visibleFieldIds.includes(fieldId);
		const next = exists
			? visibleFieldIds.filter((id) => id !== fieldId)
			: [...visibleFieldIds, fieldId];
		updateConfig({ visibleFields: next });
	}

	function moveField(fieldId: string, delta: -1 | 1) {
		const idx = visibleFieldIds.indexOf(fieldId);
		const target = idx + delta;
		if (idx < 0 || target < 0 || target >= visibleFieldIds.length) return;
		const next = [...visibleFieldIds];
		const [moved] = next.splice(idx, 1);
		next.splice(target, 0, moved!);
		updateConfig({ visibleFields: next });
	}

	function startColumnResize(fieldId: string, event: ReactPointerEvent<HTMLButtonElement>) {
		if (!event.isPrimary || event.button !== 0) return;
		event.preventDefault();
		event.stopPropagation();
		const th = event.currentTarget.closest("th");
		if (!th) return;
		resizeCleanupRef.current?.();
		const def = fieldById.get(fieldId);
		const minW = def?.minWidth ?? 80;
		const startX = event.clientX;
		const startW = th.getBoundingClientRect().width;
		const baseWidths = config?.widths ?? {};
		let latestWidths: Record<string, number> | null = null;
		let rafId: number | null = null;
		let latestClientX = startX;
		setResizingFieldId(fieldId);

		const flushWidth = () => {
			rafId = null;
			const clamped = Math.max(minW, Math.min(560, Math.round(startW + (latestClientX - startX))));
			latestWidths = { ...baseWidths, [fieldId]: clamped };
			setDraftWidths(latestWidths);
		};

		const onMove = (moveEvent: PointerEvent) => {
			latestClientX = moveEvent.clientX;
			if (rafId === null) {
				rafId = window.requestAnimationFrame(flushWidth);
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
			if (resizeCleanupRef.current === cleanup) resizeCleanupRef.current = null;
		};
		const onUp = () => {
			cleanup();
			setResizingFieldId(null);
			setDraftWidths(null);
			if (latestWidths) {
				updateConfig({ widths: latestWidths });
			}
		};
		resizeCleanupRef.current = cleanup;
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onUp);
	}

	// Filter + Search + Sort pipeline
	const processedItems = useMemo(() => {
		const q = searchQuery.trim().toLowerCase();
		let list = [...items];

		if (activeFilter) {
			const field = fieldById.get(activeFilter.fieldId);
			if (field?.facetValue) {
				list = list.filter((item) => field.facetValue?.(item)?.value === activeFilter.value);
			}
		}

		if (q) {
			list = list.filter((item) =>
				fields.some((f) => (f.searchText?.(item) ?? "").toLowerCase().includes(q)),
			);
		}

		if (activeSort) {
			const field = fieldById.get(activeSort.fieldId);
			if (field?.sortValue) {
				const dir = activeSort.dir === "asc" ? 1 : -1;
				list.sort((a, b) => {
					const av = field.sortValue!(a);
					const bv = field.sortValue!(b);
					if (typeof av === "number" && typeof bv === "number") return (av - bv) * dir;
					return String(av).localeCompare(String(bv)) * dir;
				});
			}
		}

		return maxRows && !q && !activeFilter ? list.slice(0, maxRows) : list;
	}, [items, activeFilter, activeSort, searchQuery, fieldById, fields, maxRows]);

	// Group pipeline
	const groups = useMemo(() => {
		if (!activeGroupBy) return [{ key: "__all__", label: null as string | null, items: processedItems }];
		const field = fieldById.get(activeGroupBy);
		if (!field?.facetValue) return [{ key: "__all__", label: null as string | null, items: processedItems }];
		const map = new Map<string, { key: string; label: string; items: T[] }>();
		for (const item of processedItems) {
			const facet = field.facetValue(item);
			const key = facet?.value ?? "__none__";
			const label = facet?.label ?? "Other";
			const existing = map.get(key);
			if (existing) existing.items.push(item);
			else map.set(key, { key, label, items: [item] });
		}
		return Array.from(map.values());
	}, [activeGroupBy, fieldById, processedItems]);

	const activeFilterLabel = useMemo(() => {
		if (!activeFilter) return null;
		const field = fieldById.get(activeFilter.fieldId);
		const opt = facetOptionsByField.get(activeFilter.fieldId)?.find((o) => o.value === activeFilter.value);
		return `${field?.label ?? activeFilter.fieldId}: ${opt?.label ?? activeFilter.value}`;
	}, [activeFilter, fieldById, facetOptionsByField]);

	const activeSortLabel = useMemo(() => {
		if (!activeSort) return null;
		const field = fieldById.get(activeSort.fieldId);
		return `${field?.label ?? activeSort.fieldId} (${activeSort.dir === "asc" ? "↑" : "↓"})`;
	}, [activeSort, fieldById]);

	const activeGroupLabel = useMemo(() => {
		if (!activeGroupBy) return null;
		return fieldById.get(activeGroupBy)?.label ?? activeGroupBy;
	}, [activeGroupBy, fieldById]);

	const fixedTableLayout = hasCustomWidths || editing;
	const nonPrimaryFields = visibleFields.filter((f) => !f.required);
	const orderedPropertyFields = useMemo(() => {
		const hiddenFields = fields.filter((f) => !visibleFieldIds.includes(f.id));
		return [...visibleFields, ...hiddenFields];
	}, [fields, visibleFieldIds, visibleFields]);

	function renderTableRows(groupItems: readonly T[]) {
		return groupItems.map((item) => (
			<tr key={getId(item)} className="transition-colors hover:bg-accent/40">
				{visibleFields.map((field, idx) => {
					const isFirst = idx === 0;
					const isLast = idx === visibleFields.length - 1;
					const pad = cn(isFirst ? "pl-5 pr-3" : isLast ? "pl-3 pr-5" : "px-3", "py-2.5");
					const hasExplicitWidth = Boolean(customWidths[field.id]);
					const cellTruncate = fixedTableLayout
						? (hasExplicitWidth || field.required || field.truncate ? "max-w-0 truncate" : "whitespace-nowrap")
						: field.required
							? "max-w-[240px] truncate"
							: field.truncate
								? "max-w-[150px] truncate"
								: "whitespace-nowrap";
					return (
						<td
							key={field.id}
							className={cn(
								pad,
								cellTruncate,
								field.align === "right" && "text-right",
							)}
						>
							{field.renderCell(item)}
						</td>
					);
				})}
			</tr>
		));
	}

	function renderGalleryCard(item: T) {
		const id = getId(item);
		const href = getItemHref?.(item);
		const content = (
			<>
				{renderGalleryPreview(item)}
				<div className="flex flex-1 flex-col justify-between gap-2 p-3">
					<div className="min-w-0">{renderGalleryTitle(item)}</div>
					{nonPrimaryFields.length > 0 && (
						<div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-xs">
							{nonPrimaryFields.map((field) => (
								<div key={field.id} className="min-w-0 truncate">
									{(field.renderCardMeta ?? field.renderCell)(item)}
								</div>
							))}
						</div>
					)}
				</div>
			</>
		);

		const cardClass =
			"group flex cursor-pointer flex-col overflow-hidden rounded-lg border border-border bg-background text-left transition-colors hover:border-foreground/30 hover:bg-accent/30";

		if (href && !onItemClick) {
			return (
				<Link
					key={id}
					href={href}
					data-testid={`collection-card-${viewId}-${id}`}
					onClick={(event) => {
						if (editing) event.preventDefault();
					}}
					className={cardClass}
				>
					{content}
				</Link>
			);
		}

		return (
			<button
				key={id}
				type="button"
				data-testid={`collection-card-${viewId}-${id}`}
				onClick={() => {
					if (!editing) onItemClick?.(item);
				}}
				className={cardClass}
			>
				{content}
			</button>
		);
	}

	return (
		<section
			aria-labelledby={headingId}
			data-testid={`collection-view-${viewId}`}
			data-collection-layout={layoutMode}
			className="lh-surface-subtle rounded-xl border border-border"
		>
			{/* Header + always-accessible Notion-style icon toolbar */}
			<div className={cn("flex flex-wrap items-center justify-between gap-2 px-5", layoutMode === "table" ? "pb-1.5 pt-3.5" : "py-3")}>
				<h2 id={headingId} className="flex items-center gap-2 font-ui text-[15px] font-semibold tracking-[-0.01em] text-foreground">
					{icon}
					{title}
				</h2>

				<div ref={toolbarRef} data-no-card-drag="true" className="relative flex items-center gap-0.5">
					{/* Inline search input or lens icon */}
					{searchOpen ? (
						<div className="mr-1 flex items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5">
							<SearchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
							<input
								ref={searchInputRef}
								type="text"
								data-testid={`collection-search-input-${viewId}`}
								value={searchQuery}
								onChange={(event) => setSearchQuery(event.target.value)}
								onKeyDown={(event) => {
									if (event.key === "Escape") {
										setSearchQuery("");
										setSearchOpen(false);
									}
								}}
								placeholder="Search…"
								className="h-6 w-28 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none sm:w-36"
							/>
							<button
								type="button"
								aria-label="Clear search"
								onClick={() => {
									setSearchQuery("");
									setSearchOpen(false);
								}}
								className="cursor-pointer text-muted-foreground hover:text-foreground"
							>
								<XIcon className="size-3" aria-hidden="true" />
							</button>
						</div>
					) : null}

					{/* 1. Filter */}
					{facetFields.length > 0 && (
						<button
							type="button"
							data-testid={`collection-filter-btn-${viewId}`}
							aria-label="Filter"
							title="Filter"
							onPointerDown={(event) => event.stopPropagation()}
							onClick={() => setOpenMenu((m) => (m === "filter" ? null : "filter"))}
							className={cn(
								"relative inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
								(openMenu === "filter" || activeFilter) && "bg-accent text-foreground",
							)}
						>
							<ListFilterIcon className="size-3.5" aria-hidden="true" />
							{activeFilter && <span className="absolute right-1 top-1 size-1.5 rounded-full bg-foreground" />}
						</button>
					)}

					{/* 2. Sort */}
					{sortableFields.length > 0 && (
						<button
							type="button"
							data-testid={`collection-sort-btn-${viewId}`}
							aria-label="Sort"
							title="Sort"
							onPointerDown={(event) => event.stopPropagation()}
							onClick={() => setOpenMenu((m) => (m === "sort" ? null : "sort"))}
							className={cn(
								"relative inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
								(openMenu === "sort" || activeSort) && "bg-accent text-foreground",
							)}
						>
							<ArrowUpDownIcon className="size-3.5" aria-hidden="true" />
							{activeSort && <span className="absolute right-1 top-1 size-1.5 rounded-full bg-foreground" />}
						</button>
					)}

					{/* 3. Search */}
					<button
						type="button"
						data-testid={`collection-search-btn-${viewId}`}
						aria-label="Search"
						title="Search"
						onPointerDown={(event) => event.stopPropagation()}
						onClick={() => {
							setOpenMenu(null);
							setSearchOpen((open) => !open);
						}}
						className={cn(
							"inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
							(searchOpen || searchQuery) && "bg-accent text-foreground",
						)}
					>
						<SearchIcon className="size-3.5" aria-hidden="true" />
					</button>

					{/* 4. View settings */}
					<button
						type="button"
						data-testid={`collection-settings-btn-${viewId}`}
						aria-label="View settings"
						title="View settings"
						onPointerDown={(event) => event.stopPropagation()}
						onClick={() => {
							setSettingsPanel("main");
							setOpenMenu((m) => (m === "settings" ? null : "settings"));
						}}
						className={cn(
							"inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
							openMenu === "settings" && "bg-accent text-foreground",
						)}
					>
						<SlidersHorizontalIcon className="size-3.5" aria-hidden="true" />
					</button>

					{/* Filter popover */}
					{openMenu === "filter" && (
						<div
							data-testid={`collection-filter-popover-${viewId}`}
							className="lh-surface-raised absolute right-0 top-full z-40 mt-1.5 w-60 rounded-xl border border-border p-2.5 shadow-lg"
						>
							<div className="mb-2 flex items-center justify-between px-1">
								<span className="text-xs font-medium text-muted-foreground">Filter</span>
								{activeFilter && (
									<button
										type="button"
										onClick={() => updateConfig({ filter: null })}
										className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground"
									>
										Clear
									</button>
								)}
							</div>
							<div className="max-h-64 space-y-2.5 overflow-y-auto">
								{facetFields.map((field) => {
									const opts = facetOptionsByField.get(field.id) ?? [];
									if (opts.length === 0) return null;
									return (
										<div key={field.id}>
											<p className="mb-1 px-1 text-[11px] font-medium text-muted-foreground">{field.label}</p>
											<div className="space-y-0.5">
												{opts.map((opt) => {
													const selected = activeFilter?.fieldId === field.id && activeFilter.value === opt.value;
													return (
														<button
															key={opt.value}
															type="button"
															onClick={() => {
																updateConfig({
																	filter: selected ? null : { fieldId: field.id, value: opt.value },
																});
																setOpenMenu(null);
															}}
															className={cn(
																"flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-accent",
																selected ? "bg-accent font-medium text-foreground" : "text-foreground",
															)}
														>
															<span className="truncate">{opt.label}</span>
															<span className="font-mono text-[11px] tabular-nums text-muted-foreground">{opt.count}</span>
														</button>
													);
												})}
											</div>
										</div>
									);
								})}
							</div>
						</div>
					)}

					{/* Sort popover */}
					{openMenu === "sort" && (
						<div
							data-testid={`collection-sort-popover-${viewId}`}
							className="lh-surface-raised absolute right-0 top-full z-40 mt-1.5 w-56 rounded-xl border border-border p-2 shadow-lg"
						>
							<div className="mb-1.5 flex items-center justify-between px-2 py-0.5">
								<span className="text-xs font-medium text-muted-foreground">Sort by</span>
								{activeSort && (
									<button
										type="button"
										onClick={() => updateConfig({ sort: null })}
										className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground"
									>
										Clear
									</button>
								)}
							</div>
							<div className="space-y-0.5">
								{sortableFields.map((field) => {
									const isSelected = activeSort?.fieldId === field.id;
									return (
										<button
											key={field.id}
											type="button"
											onClick={() => {
												if (isSelected) {
													updateConfig({
														sort: { fieldId: field.id, dir: activeSort.dir === "asc" ? "desc" : "asc" },
													});
												} else {
													updateConfig({ sort: { fieldId: field.id, dir: "asc" } });
												}
											}}
											className={cn(
												"flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent",
												isSelected ? "bg-accent font-medium text-foreground" : "text-foreground",
											)}
										>
											<span>{field.label}</span>
											{isSelected && (
												<span className="font-mono text-[11px] text-muted-foreground">
													{activeSort.dir === "asc" ? "Asc ↑" : "Desc ↓"}
												</span>
											)}
										</button>
									);
								})}
							</div>
						</div>
					)}

					{/* Notion-style View settings popover */}
					{openMenu === "settings" && (
						<div
							data-testid={`collection-settings-popover-${viewId}`}
							className="lh-surface-raised absolute right-0 top-full z-40 mt-1.5 w-64 rounded-xl border border-border p-2 shadow-lg"
						>
							<div className="mb-1.5 flex items-center justify-between px-2 py-1">
								{settingsPanel === "main" ? (
									<span className="text-xs font-medium text-muted-foreground">View settings</span>
								) : (
									<button
										type="button"
										onClick={() => setSettingsPanel("main")}
										className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
									>
										<ChevronLeftIcon className="size-3.5" aria-hidden="true" />
										<span>
											{settingsPanel === "layout"
												? "Layout"
												: settingsPanel === "properties"
													? "Property visibility"
													: "Group by"}
										</span>
									</button>
								)}
								<button
									type="button"
									aria-label="Close view settings"
									onClick={() => setOpenMenu(null)}
									className="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
								>
									<XIcon className="size-3.5" aria-hidden="true" />
								</button>
							</div>

							{settingsPanel === "main" && (
								<div className="space-y-0.5">
									<button
										type="button"
										data-testid={`settings-layout-${viewId}`}
										onClick={() => setSettingsPanel("layout")}
										className="flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-xs text-foreground transition-colors hover:bg-accent"
									>
										<span className="inline-flex items-center gap-2">
											{layoutMode === "table" ? (
												<Table2Icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
											) : (
												<LayoutGridIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
											)}
											<span>Layout</span>
										</span>
										<span className="inline-flex items-center gap-1 text-muted-foreground">
											<span className="capitalize">{layoutMode}</span>
											<ChevronRightIcon className="size-3.5" aria-hidden="true" />
										</span>
									</button>

									<button
										type="button"
										data-testid={`settings-properties-${viewId}`}
										onClick={() => setSettingsPanel("properties")}
										className="flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-xs text-foreground transition-colors hover:bg-accent"
									>
										<span className="inline-flex items-center gap-2">
											<EyeIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
											<span>Property visibility</span>
										</span>
										<span className="inline-flex items-center gap-1 font-mono text-muted-foreground">
											<span>{visibleFieldIds.length}</span>
											<ChevronRightIcon className="size-3.5" aria-hidden="true" />
										</span>
									</button>

									{facetFields.length > 0 && (
										<button
											type="button"
											onClick={() => setOpenMenu("filter")}
											className="flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-xs text-foreground transition-colors hover:bg-accent"
										>
											<span className="inline-flex items-center gap-2">
												<ListFilterIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
												<span>Filter</span>
											</span>
											<span className="inline-flex max-w-[110px] items-center gap-1 text-muted-foreground">
												<span className="truncate">{activeFilterLabel ?? "None"}</span>
												<ChevronRightIcon className="size-3.5 shrink-0" aria-hidden="true" />
											</span>
										</button>
									)}

									{sortableFields.length > 0 && (
										<button
											type="button"
											onClick={() => setOpenMenu("sort")}
											className="flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-xs text-foreground transition-colors hover:bg-accent"
										>
											<span className="inline-flex items-center gap-2">
												<ArrowUpDownIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
												<span>Sort</span>
											</span>
											<span className="inline-flex max-w-[110px] items-center gap-1 text-muted-foreground">
												<span className="truncate">{activeSortLabel ?? "None"}</span>
												<ChevronRightIcon className="size-3.5 shrink-0" aria-hidden="true" />
											</span>
										</button>
									)}

									{facetFields.length > 0 && (
										<button
											type="button"
											data-testid={`settings-group-${viewId}`}
											onClick={() => setSettingsPanel("group")}
											className="flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-xs text-foreground transition-colors hover:bg-accent"
										>
											<span className="inline-flex items-center gap-2">
												<LayersIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
												<span>Group</span>
											</span>
											<span className="inline-flex items-center gap-1 text-muted-foreground">
												<span>{activeGroupLabel ?? "None"}</span>
												<ChevronRightIcon className="size-3.5" aria-hidden="true" />
											</span>
										</button>
									)}

									{config && (
										<div className="mt-1.5 border-t border-border pt-1.5">
											<button
												type="button"
												onClick={() => {
													onChangeConfig(undefined);
													setOpenMenu(null);
												}}
												className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
											>
												<RotateCcwIcon className="size-3.5" aria-hidden="true" />
												<span>Reset view</span>
											</button>
										</div>
									)}
								</div>
							)}

							{settingsPanel === "layout" && (
								<div className="grid grid-cols-2 gap-2 p-1">
									{(
										[
											{ mode: "table", label: "Table", Icon: Table2Icon },
											{ mode: "gallery", label: "Gallery", Icon: LayoutGridIcon },
										] as const
									).map(({ mode, label, Icon }) => {
										const selected = layoutMode === mode;
										return (
											<button
												key={mode}
												type="button"
												data-testid={`layout-option-${viewId}-${mode}`}
												onClick={() => {
													updateConfig({ layout: mode });
													setOpenMenu(null);
												}}
												className={cn(
													"flex cursor-pointer flex-col items-center gap-1.5 rounded-lg border px-3 py-3 text-xs font-medium transition-colors",
													selected
														? "border-foreground bg-accent text-foreground"
														: "border-border bg-background text-muted-foreground hover:text-foreground",
												)}
											>
												<Icon className="size-4" aria-hidden="true" />
												<span>{label}</span>
											</button>
										);
									})}
								</div>
							)}

							{settingsPanel === "properties" && (
								<div className="space-y-0.5 p-0.5">
									{orderedPropertyFields.map((field) => {
										const visibleIdx = visibleFieldIds.indexOf(field.id);
										const visible = visibleIdx >= 0;
										return (
											<div
												key={field.id}
												className="flex items-center justify-between gap-1 rounded-md px-2 py-1 text-xs hover:bg-accent/60"
											>
												<button
													type="button"
													disabled={field.required}
													data-testid={`toggle-prop-${viewId}-${field.id}`}
													onClick={() => toggleField(field.id)}
													className="flex flex-1 cursor-pointer items-center gap-2 text-left text-foreground disabled:cursor-default disabled:opacity-60"
												>
													<span
														className={cn(
															"inline-flex size-3.5 items-center justify-center rounded-xs border",
															visible
																? "border-foreground bg-foreground text-background"
																: "border-border bg-background",
														)}
													>
														{visible && <CheckIcon className="size-2.5" aria-hidden="true" />}
													</span>
													<span>{field.label}</span>
												</button>
												{visible && (
													<div className="inline-flex items-center gap-0.5">
														<button
															type="button"
															aria-label={`Move ${field.label} left`}
															disabled={visibleIdx === 0}
															onClick={() => moveField(field.id, -1)}
															className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
														>
															<ArrowLeftIcon className="size-3" aria-hidden="true" />
														</button>
														<button
															type="button"
															aria-label={`Move ${field.label} right`}
															disabled={visibleIdx === visibleFieldIds.length - 1}
															onClick={() => moveField(field.id, 1)}
															className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
														>
															<ArrowRightIcon className="size-3" aria-hidden="true" />
														</button>
													</div>
												)}
											</div>
										);
									})}
								</div>
							)}

							{settingsPanel === "group" && (
								<div className="space-y-0.5 p-0.5">
									<button
										type="button"
										onClick={() => {
											updateConfig({ groupBy: null });
											setOpenMenu(null);
										}}
										className={cn(
											"flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-xs transition-colors hover:bg-accent",
											!activeGroupBy ? "bg-accent font-medium text-foreground" : "text-foreground",
										)}
									>
										<span>None</span>
										{!activeGroupBy && <CheckIcon className="size-3.5" aria-hidden="true" />}
									</button>
									{facetFields.map((field) => {
										const selected = activeGroupBy === field.id;
										return (
											<button
												key={field.id}
												type="button"
												onClick={() => {
													updateConfig({ groupBy: field.id });
													setOpenMenu(null);
												}}
												className={cn(
													"flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-xs transition-colors hover:bg-accent",
													selected ? "bg-accent font-medium text-foreground" : "text-foreground",
												)}
											>
												<span>{field.label}</span>
												{selected && <CheckIcon className="size-3.5" aria-hidden="true" />}
											</button>
										);
									})}
								</div>
							)}
						</div>
					)}
				</div>
			</div>

			{/* Active filter / sort / group strip — only shown when active */}
			{(activeFilterLabel || activeSortLabel || activeGroupLabel) && (
				<div data-no-card-drag="true" className="flex flex-wrap items-center gap-1.5 border-b border-border px-5 py-2 text-xs">
					{activeFilterLabel && (
						<span className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-foreground">
							<ListFilterIcon className="size-3 text-muted-foreground" aria-hidden="true" />
							<span>{activeFilterLabel}</span>
							<button
								type="button"
								aria-label="Clear filter"
								onClick={() => updateConfig({ filter: null })}
								className="cursor-pointer text-muted-foreground hover:text-foreground"
							>
								<XIcon className="size-3" aria-hidden="true" />
							</button>
						</span>
					)}
					{activeSortLabel && (
						<span className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-foreground">
							<ArrowUpDownIcon className="size-3 text-muted-foreground" aria-hidden="true" />
							<span>{activeSortLabel}</span>
							<button
								type="button"
								aria-label="Clear sort"
								onClick={() => updateConfig({ sort: null })}
								className="cursor-pointer text-muted-foreground hover:text-foreground"
							>
								<XIcon className="size-3" aria-hidden="true" />
							</button>
						</span>
					)}
					{activeGroupLabel && (
						<span className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-foreground">
							<LayersIcon className="size-3 text-muted-foreground" aria-hidden="true" />
							<span>Group: {activeGroupLabel}</span>
							<button
								type="button"
								aria-label="Clear grouping"
								onClick={() => updateConfig({ groupBy: null })}
								className="cursor-pointer text-muted-foreground hover:text-foreground"
							>
								<XIcon className="size-3" aria-hidden="true" />
							</button>
						</span>
					)}
				</div>
			)}

			{/* Content: Table or Gallery */}
			{processedItems.length === 0 ? (
				<div className="px-5 py-6">
					<p className="text-sm text-muted-foreground">
						{searchQuery || activeFilter ? "No matching items." : emptyMessage}
					</p>
					{!searchQuery && !activeFilter && emptyAction && (
						<div className="mt-3">{emptyAction}</div>
					)}
				</div>
			) : layoutMode === "table" ? (
				<div className="overflow-x-auto">
					<table className={cn("w-full border-collapse text-left text-sm", fixedTableLayout && "table-fixed")}>
						<thead>
							<tr className="border-b border-border text-xs text-muted-foreground">
								{visibleFields.map((field, idx) => {
									const isFirst = idx === 0;
									const isLast = idx === visibleFields.length - 1;
									const width = customWidths[field.id] ?? (fixedTableLayout ? field.defaultWidth : undefined);
									return (
										<th
											key={field.id}
											style={width ? { width: `${width}px` } : undefined}
											className={cn(
												"relative py-2.5 font-medium",
												isFirst ? "pl-5 pr-3" : isLast ? "pl-3 pr-5" : "px-3",
												field.align === "right" && "text-right",
											)}
										>
											<span className={cn("inline-flex items-center gap-1 truncate", field.align === "right" && "justify-end")}>
												{field.icon}
												<span>{field.label}</span>
											</span>
											{editing && (
												<button
													type="button"
													data-no-card-drag="true"
													data-testid={`col-resize-${viewId}-${field.id}`}
													aria-label={`Resize ${field.label} column`}
													title="Drag to resize column"
													onPointerDown={(event) => startColumnResize(field.id, event)}
													className="group absolute -right-1.5 bottom-1 top-1 z-20 flex w-3 cursor-col-resize items-center justify-center"
												>
													<span
														className={cn(
															"h-full w-px bg-border transition-colors group-hover:w-0.5 group-hover:bg-foreground",
															resizingFieldId === field.id && "w-0.5 bg-foreground",
														)}
													/>
												</button>
											)}
										</th>
									);
								})}
							</tr>
						</thead>
						<tbody className="divide-y divide-border">
							{groups.map((group) => (
								group.label ? (
									<FragmentGroupRows
										key={group.key}
										label={group.label}
										count={group.items.length}
										colSpan={visibleFields.length}
									>
										{renderTableRows(group.items)}
									</FragmentGroupRows>
								) : (
									renderTableRows(group.items)
								)
							))}
						</tbody>
					</table>
				</div>
			) : (
				<div className={cn("space-y-4 px-4 pb-4 lg:px-5 lg:pb-5", editing && "pointer-events-none")}>
					{groups.map((group) => (
						<div key={group.key} className="space-y-2.5">
							{group.label && (
								<div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
									<span>{group.label}</span>
									<span className="font-mono tabular-nums">{group.items.length}</span>
								</div>
							)}
							<div className={cn("grid gap-3", galleryGridClass(cardSize))}>
								{group.items.map((item) => renderGalleryCard(item))}
							</div>
						</div>
					))}
				</div>
			)}
		</section>
	);
}

function FragmentGroupRows({
	label,
	count,
	colSpan,
	children,
}: {
	label: string;
	count: number;
	colSpan: number;
	children: ReactNode;
}) {
	return (
		<>
			<tr className="bg-muted/25">
				<td colSpan={colSpan} className="px-5 py-1.5 text-xs font-medium text-muted-foreground">
					<span>{label}</span>
					<span className="ml-2 font-mono tabular-nums">{count}</span>
				</td>
			</tr>
			{children}
		</>
	);
}
