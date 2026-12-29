"use client";

import { CourseIcon } from "@/components/sidebar/course-icon";
import { useMemo, useState, useRef, useEffect, useLayoutEffect, type ReactNode } from "react";
import {
	ArchiveIcon,
	ArrowLeftIcon,
	BookOpenCheckIcon,
	ChevronRightIcon,
	ClipboardCheckIcon,
	FolderIcon,
	FolderOpenIcon,
	MoreVerticalIcon,
	PlusIcon,
	RotateCcwIcon,
} from "lucide-react";
import {
	canMoveChatFolder,
	canMoveFolderV2,
	fuzzyScore,
	type ChatDirectoryItem,
	type WorkspaceDirectoryEntry,
	type PluginPageDirectoryEntry,
	type DirectoryEntry,
	type SiblingEntry,
	type ChatFolder,
	type ChatOrganization,
	type OrganizationV2,
} from "@/src/core";
import { SessionRow, RenameRow } from "@/components/sidebar";
import { WorkspaceRow, RenameWorkspaceRow } from "@/components/workspace-row";
import { PluginPageRow, RenamePluginPageRow } from "@/components/plugin-page-row";
import { cn } from "@/lib/utils";
import { handleOutlineKeyDown, OutlineGuide } from "@/components/sidebar/outline";
import {
	CHAT_DRAG_TYPE,
	calculateDropPosition,
	setChatDragGhost,
	type DraggedItemPayload,
	type DropPosition,
	type DropTargetState,
} from "@/components/chat-organization-interactions";

type TreeItem = ChatDirectoryItem | WorkspaceDirectoryEntry | PluginPageDirectoryEntry;

export interface ChatFolderTreeProps {
	folders: ChatFolder[];
	chats?: ChatDirectoryItem[];
	items?: TreeItem[];
	orderingItems?: TreeItem[];
	activeChatId: string | null;
	activeWorkspaceId?: string | null;
	/** Plugin whose pages are open; highlights its list entry. */
	activePluginId?: string | null;
	kbdChatId?: string | null;
	expandedFolderIds: ReadonlySet<string>;
	onToggleFolder: (folderId: string) => void;
	onSelectChat: (chatId: string) => void;
	onSelectWorkspace?: (workspaceId: string) => void;
	onSelectPluginPage?: (page: PluginPageDirectoryEntry) => void;
	onContextMenuChat?: (e: React.MouseEvent<HTMLButtonElement>, chat: ChatDirectoryItem) => void;
	onContextMenuWorkspace?: (e: React.MouseEvent<HTMLButtonElement>, workspace: WorkspaceDirectoryEntry) => void;
	onContextMenuPluginPage?: (e: React.MouseEvent<HTMLButtonElement>, page: PluginPageDirectoryEntry) => void;
	onNewSessionInFolder?: (folderId: string) => void;
	onFolderContextMenu?: (e: React.MouseEvent<HTMLElement>, folder: ChatFolder) => void;
	selectedFolderId?: string | null;
	onSelectFolder?: (folderId: string | null) => void;
	onRenameFolder?: (folderId: string) => void;
	onRenameChat?: (chatId: string) => void;
	renamingId?: string | null;
	onCommitRename?: (id: string, next: string) => void;
	onCancelRename?: () => void;
	organization?: ChatOrganization | OrganizationV2 | null;
	renamingFolderId?: string | null;
	onCommitFolderRename?: (id: string, next: string) => void;
	onCancelFolderRename?: () => void;
	onMoveItem?: (
		kind: "chat" | "workspace" | "plugin-page" | "folder",
		id: string,
		targetParentId: string | null,
		targetOrder?: number,
	) => void;
	onReorderSiblings?: (
		parentId: string | null,
		kind: "chat" | "workspace" | "plugin-page" | "folder",
		ids: string[],
		entries?: SiblingEntry[],
	) => void;
	isSearchActive?: boolean;
	searchQuery?: string;
	unorganizedExpanded?: boolean;
	onToggleUnorganized?: () => void;
	emptyMessage?: string;
	compact?: boolean;
	courseReviewCounts?: ReadonlyMap<string, { totalDue: number; fragileCount: number; decayingCount: number }>;
	onReviewCourse?: (courseId: string, courseName: string) => void;
	onColdAssessmentCourse?: (courseId: string, courseName: string) => void;
	onTeachBackCourse?: (courseId: string, courseName: string, lessons: { chatId: string; title: string }[]) => void;
}

function groupByFolder<T>(entries: readonly T[], keyFor: (entry: T) => string | null): Map<string | null, T[]> {
	const groups = new Map<string | null, T[]>();
	for (const entry of entries) {
		const key = keyFor(entry);
		const group = groups.get(key);
		if (group) group.push(entry);
		else groups.set(key, [entry]);
	}
	return groups;
}

/** Check if a folder or any of its descendant folders contains matching chats. */
export function folderHasMatchingChat(
	folderId: string,
	folders: ChatFolder[],
	chats: (ChatDirectoryItem | DirectoryEntry)[],
	query: string,
): boolean {
	const q = query.trim();
	if (!q) return true;
	// Direct items
	if (chats.some((c) => c.folderId === folderId && fuzzyScore(q, c.title) !== null)) {
		return true;
	}
	// Child folders
	const childFolders = folders.filter((f) => f.parentId === folderId);
	return childFolders.some((child) => folderHasMatchingChat(child.id, folders, chats, q));
}

/** Compute total active chats inside a folder and its descendant subfolders. */
export function getFolderChatCount(
	folderId: string,
	folders: ChatFolder[],
	chats: (ChatDirectoryItem | DirectoryEntry)[],
): number {
	const direct = chats.filter((c) => c.folderId === folderId).length;
	const childFolders = folders.filter((f) => f.parentId === folderId);
	return direct + childFolders.reduce((acc, f) => acc + getFolderChatCount(f.id, folders, chats), 0);
}

/** Collect all ancestor folder IDs for a folder. */
export function getAncestorFolderIds(folderId: string, folders: ChatFolder[]): Set<string> {
	const ancestors = new Set<string>();
	let current = folders.find((f) => f.id === folderId)?.parentId ?? null;
	const seen = new Set<string>();
	while (current !== null && !seen.has(current)) {
		seen.add(current);
		ancestors.add(current);
		current = folders.find((f) => f.id === current)?.parentId ?? null;
	}
	return ancestors;
}

/** Find all ancestor folder IDs for a chat's placement. */
export function getChatFolderChain(chatFolderId: string | null, folders: ChatFolder[]): Set<string> {
	if (!chatFolderId) return new Set();
	const chain = getAncestorFolderIds(chatFolderId, folders);
	chain.add(chatFolderId);
	return chain;
}

/** Returns the human-readable folder path string (e.g. "SO Lab / Assembly") for a chat's folderId. */
export function getFolderPathString(folderId: string | null, folders: ChatFolder[]): string | null {
	if (!folderId) return null;
	const parts: string[] = [];
	let current: string | null = folderId;
	const seen = new Set<string>();
	while (current !== null && !seen.has(current)) {
		seen.add(current);
		const folder = folders.find((f) => f.id === current);
		if (!folder) break;
		parts.unshift(folder.name);
		current = folder.parentId;
	}
	return parts.length > 0 ? parts.join(" / ") : null;
}

/** Align each child with the parent's title, after the 12px icon and 4px gap. */
export const TREE_BASE_INDENT = 8;
export const TREE_CHAT_OFFSET = 16;
export const TREE_INDENT_PER_LEVEL = TREE_CHAT_OFFSET;

export function folderPaddingLeft(depth: number): number {
	return TREE_BASE_INDENT + depth * TREE_INDENT_PER_LEVEL;
}

export function chatPaddingLeft(depth: number): number {
	return TREE_BASE_INDENT + depth * TREE_INDENT_PER_LEVEL + TREE_CHAT_OFFSET;
}

function compareFolders(a: ChatFolder, b: ChatFolder): number {
	if (a.order !== undefined && b.order !== undefined) return a.order - b.order;
	if (a.order !== undefined) return -1;
	if (b.order !== undefined) return 1;
	return a.name.localeCompare(b.name);
}

function orderAtInsertion(siblings: { order?: number }[], index: number): number {
	const before = siblings[index - 1];
	const after = siblings[index];
	if (!before) return after ? (after.order ?? 0) - 1 : 0;
	if (!after) return (before.order ?? 0) + 1;
	return ((before.order ?? 0) + (after.order ?? 0)) / 2;
}

/** Inline folder rename row (mirrors RenameRow). */
export function RenameFolderRow({
	folder,
	depth,
	isOpen,
	onCommit,
	onCancel,
	compact = false,
}: {
	folder: ChatFolder;
	depth: number;
	isOpen: boolean;
	onCommit: (next: string) => void;
	onCancel: () => void;
	compact?: boolean;
}) {
	const [draft, setDraft] = useState(folder.name);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const committedRef = useRef(false);
	const cancelledRef = useRef(false);

	useEffect(() => {
		const el = inputRef.current;
		if (el) {
			el.focus();
			el.select();
		}
	}, []);

	const handleCommit = () => {
		if (committedRef.current || cancelledRef.current) return;
		committedRef.current = true;
		const trimmed = draft.trim();
		if (!trimmed || trimmed === folder.name) {
			onCancel();
		} else {
			onCommit(trimmed);
		}
	};

	const handleCancel = () => {
		if (committedRef.current || cancelledRef.current) return;
		cancelledRef.current = true;
		onCancel();
	};

	return (
		<div
			data-testid={`folder-rename-row-${folder.id}`}
			className={cn("relative mb-0.5 flex w-full items-center rounded-lg bg-accent/40 pr-2", depth > 0 ? "py-0.5" : "py-1")}
			style={{ paddingLeft: `${folderPaddingLeft(depth)}px` }}
		>
			<span
				data-testid={`folder-rename-icon-${folder.id}`}
				className="flex size-3 shrink-0 items-center justify-center text-muted-foreground"
				aria-hidden="true"
			>
				{isOpen ? <FolderOpenIcon className="size-3 text-primary/70" /> : <FolderIcon className="size-3" />}
			</span>
			<input
				ref={inputRef}
				value={draft}
				spellCheck={false}
				onChange={(e) => setDraft(e.target.value)}
				onBlur={handleCommit}
				onKeyDown={(e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						handleCommit();
					}
					if (e.key === "Escape") {
						e.stopPropagation();
						handleCancel();
					}
				}}
				aria-label="Rename folder"
				data-testid={`folder-rename-input-${folder.id}`}
				className={cn("lh-input w-full min-w-0 truncate border-0 border-b border-border bg-transparent px-0 text-sm font-medium leading-snug text-foreground outline-none ml-1", compact ? "font-ui" : "font-prose")}
			/>
		</div>
	);
}

/** One folder row: click or Enter/Space toggles and selects, double-click renames, actions in hover. */
export function ChatFolderRow({
	folder,
	depth,
	isOpen,
	chatCount,
	selected,
	onToggle,
	onSelect,
	onRename,
	onNewSession,
	onContextMenu,
	onOpenOptions,
	draggable = true,
	onDragStart,
	onDragEnd,
	onDragOver,
	onDragLeave,
	onDrop,
	dropIndicator,
	dragging = false,
	compact = false,
	guide,
}: {
	folder: ChatFolder;
	depth: number;
	isOpen: boolean;
	chatCount: number;
	selected?: boolean;
	onToggle: () => void;
	onSelect?: () => void;
	onRename?: () => void;
	onNewSession?: () => void;
	onContextMenu?: (e: React.MouseEvent<HTMLDivElement>) => void;
	onOpenOptions?: (e: React.MouseEvent<HTMLButtonElement>) => void;
	draggable?: boolean;
	onDragStart?: (e: React.DragEvent<HTMLDivElement>) => void;
	onDragEnd?: (e: React.DragEvent<HTMLDivElement>) => void;
	onDragOver?: (e: React.DragEvent<HTMLDivElement>) => void;
	onDragLeave?: (e: React.DragEvent<HTMLDivElement>) => void;
	onDrop?: (e: React.DragEvent<HTMLDivElement>) => void;
	dropIndicator?: DropPosition | null;
	dragging?: boolean;
	compact?: boolean;
	guide?: ReactNode;
}) {
	// True only while the row's own click has toggled; any action-button click clears it first.
	const toggledByRowClickRef = useRef(false);
	return (
		<div
			role="button"
			tabIndex={0}
			aria-label={`${folder.course ? "Course" : "Folder"} ${folder.name}`}
			data-testid={`folder-row-${folder.id}`}
			data-folder-id={folder.id}
			data-drop-inside={dropIndicator === "inside" ? "true" : undefined}
			data-drop-target={dropIndicator ?? undefined}
			draggable={draggable}
			onDragStart={onDragStart}
			onDragEnd={onDragEnd}
			onDragOver={onDragOver}
			onDragLeave={onDragLeave}
			onDrop={onDrop}
			aria-expanded={isOpen}
			onContextMenu={onContextMenu}
			onClick={(e) => {
				// Only the first click of a double-click toggles and selects; the
				// second click (detail 2) is undone by onDoubleClick.
				if (e.detail > 1) return;
				onToggle();
				onSelect?.();
				toggledByRowClickRef.current = true;
			}}
			onDoubleClick={
				onRename
					? () => {
						if (toggledByRowClickRef.current) onToggle();
						toggledByRowClickRef.current = false;
						onRename();
					}
					: undefined
			}
			onKeyDown={(e) => {
				if (e.target !== e.currentTarget) return;
				if (e.key === "ArrowRight") {
					if (!isOpen) {
						e.preventDefault();
						onToggle();
					}
				} else if (e.key === "ArrowLeft") {
					if (isOpen) {
						e.preventDefault();
						onToggle();
					}
				} else if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					onToggle();
					onSelect?.();
				}
			}}
			className={cn(
				"group/sidebar-folder relative mb-0.5 flex w-full items-center rounded-lg pr-2 transition-[color,background-color,transform,opacity] duration-(--lh-duration-180) ease-(--lh-ease) motion-reduce:transition-none cursor-pointer select-none text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
				depth > 0 ? "py-0.5" : "py-1 hover:bg-muted/15",
				selected && "bg-muted/20 ring-1 ring-border text-foreground",
				isOpen && !selected && "text-foreground",
				dropIndicator === "inside" && "bg-accent text-foreground after:pointer-events-none after:absolute after:inset-px after:z-10 after:rounded-[inherit] after:border-2 after:border-dashed after:border-primary",
				dropIndicator === "before" && "before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:h-0.5 before:bg-primary before:content-['']",
				dropIndicator === "after" && "after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-primary after:content-['']",
				dragging && "opacity-50",
			)}
			style={{ paddingLeft: `${folderPaddingLeft(depth)}px` }}
		>
			{guide}
			<span
				data-testid={`folder-icon-${folder.id}`}
				className="flex size-3 shrink-0 items-center justify-center text-muted-foreground transition-colors group-hover/sidebar-folder:text-foreground"
				aria-hidden="true"
			>
				{folder.course ? <CourseIcon icon={folder.course.icon} className="size-3 text-primary/60" /> : isOpen ? <FolderOpenIcon className="size-3 text-primary/60" /> : <FolderIcon className="size-3" />}
			</span>

			<span className={cn("min-w-0 flex-1 truncate text-sm font-medium leading-snug text-foreground ml-1", compact ? "font-ui" : "font-prose")}>
				{folder.name}
			</span>

			<div className="flex items-center gap-1 shrink-0 ml-auto pl-1">
				<span
					data-testid={`folder-count-${folder.id}`}
					aria-label={`${chatCount} ${chatCount === 1 ? "item" : "items"}`}
					className="text-xs tabular-nums font-mono text-muted-foreground/60 shrink-0 select-none"
				>
					{chatCount}
				</span>

				{(onNewSession || onOpenOptions) && (
					<div
						className="flex items-center gap-0.5 shrink-0 opacity-0 group-hover/sidebar-folder:opacity-100 group-focus-within/sidebar-folder:opacity-100 transition-opacity"
						onDoubleClick={(e) => e.stopPropagation()}
					>
						{onNewSession && (
							<button
								type="button"
								data-testid={`new-session-folder-${folder.id}`}
								aria-label={`New session in ${folder.name}`}
								onClick={(e) => {
									e.stopPropagation();
									toggledByRowClickRef.current = false;
									onNewSession();
								}}
								className="flex size-4 items-center justify-center rounded-(--lh-radius-md-in2) text-muted-foreground/70 transition-colors hover:bg-accent-foreground/10 hover:text-foreground cursor-pointer"
							>
								<PlusIcon className="size-3" />
							</button>
						)}

						{onOpenOptions && (
							<button
								type="button"
								data-testid={`folder-options-${folder.id}`}
								aria-label={`Options for ${folder.course ? "course" : "folder"} ${folder.name}`}
								onClick={(e) => {
									e.stopPropagation();
									toggledByRowClickRef.current = false;
									onOpenOptions(e);
								}}
								className="flex size-4 items-center justify-center rounded-(--lh-radius-md-in2) text-muted-foreground/70 transition-colors hover:bg-accent-foreground/10 hover:text-foreground cursor-pointer"
							>
								<MoreVerticalIcon className="size-3" />
							</button>
						)}
					</div>
				)}
			</div>
		</div>
	);
}

/** Animated collapsible wrapper for smooth folder expansion and collapsing */
export function CollapsibleFolderContent({
	open,
	children,
	outline = false,
}: {
	open: boolean;
	outline?: boolean;
	children: ReactNode;
}) {
	const [rendered, setRendered] = useState(open);
	const [animating, setAnimating] = useState(open);

	useEffect(() => {
		if (open) {
			setRendered(true);
			let raf2: number | undefined;
			const raf1 = requestAnimationFrame(() => {
				raf2 = requestAnimationFrame(() => {
					setAnimating(true);
				});
			});
			return () => {
				cancelAnimationFrame(raf1);
				if (raf2 !== undefined) cancelAnimationFrame(raf2);
			};
		} else {
			setAnimating(false);
			const timer = setTimeout(() => {
				setRendered(false);
			}, 180);
			return () => clearTimeout(timer);
		}
	}, [open]);

	if (!rendered && !open) return null;

	return (
		<div
			inert={!open}
			data-outline-children={outline ? "" : undefined}
			className={cn(
				"overflow-hidden transition-[grid-template-rows,opacity] duration-(--lh-duration-180)",
				animating && open ? "lh-folder-expand" : "lh-folder-collapse",
			)}
		>
			<div className="lh-folder-inner relative">
				{children}
			</div>
		</div>
	);
}

/** The nested chat folder tree presentation. */
export function ChatFolderTree({
	folders,
	chats,
	items,
	orderingItems,
	activeChatId,
	activeWorkspaceId,
	activePluginId,
	kbdChatId,
	expandedFolderIds,
	onToggleFolder,
	onSelectChat,
	onSelectWorkspace,
	onSelectPluginPage,
	onContextMenuChat,
	onContextMenuWorkspace,
	onContextMenuPluginPage,
	onNewSessionInFolder,
	onFolderContextMenu,
	selectedFolderId,
	onSelectFolder,
	onRenameFolder,
	onRenameChat,
	renamingId,
	onCommitRename,
	onCancelRename,
	organization,
	renamingFolderId,
	onCommitFolderRename,
	onCancelFolderRename,
	onMoveItem,
	onReorderSiblings,
	isSearchActive = false,
	searchQuery = "",
	unorganizedExpanded = true,
	onToggleUnorganized,
	emptyMessage = "No items match.",
	compact = false,
	courseReviewCounts,
	onReviewCourse,
	onColdAssessmentCourse,
	onTeachBackCourse,
}: ChatFolderTreeProps) {
	const query = isSearchActive ? searchQuery.trim() : "";
	const isSearch = query !== "";
	const [searchExpansion, setSearchExpansion] = useState({ query, collapsed: new Set<string | null>() });
	if (searchExpansion.query !== query) {
		setSearchExpansion({ query, collapsed: new Set() });
	}
	const toggleSearchBranch = (id: string | null) => {
		setSearchExpansion(({ collapsed }) => {
			const next = new Set(collapsed);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return { query, collapsed: next };
		});
	};
	// Drag and drop state
	const [draggedItem, setDraggedItem] = useState<DraggedItemPayload | null>(null);
	const [dropTarget, setDropTarget] = useState<DropTargetState | null>(null);
	const treeRef = useRef<HTMLDivElement>(null);
	const dropPositions = useRef<Map<HTMLElement, number> | null>(null);
	const allItems = useMemo(() => {
		const entries = items ?? chats ?? [];
		return isSearch ? entries.filter((entry) => fuzzyScore(query, entry.title) !== null) : entries;
	}, [items, chats, isSearch, query]);
	const siblingsForOrdering = orderingItems ?? items ?? chats ?? allItems;
	const activeFolderIds = useMemo(() => {
		const activeChat = allItems.find((item) => item.id === activeChatId && item.kind !== "workspace" && item.kind !== "plugin-page");
		return getChatFolderChain(activeChat?.folderId ?? null, folders);
	}, [activeChatId, allItems, folders]);
	const searchFolderIds = useMemo(() => {
		const ids = new Set<string>();
		if (isSearch) {
			for (const item of allItems) {
				for (const id of getChatFolderChain(item.folderId, folders)) ids.add(id);
			}
		}
		return ids;
	}, [allItems, folders, isSearch]);

	useLayoutEffect(() => {
		const positions = dropPositions.current;
		dropPositions.current = null;
		if (!positions) return;
		const tree = treeRef.current;
		if (!tree || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
		const style = getComputedStyle(tree);
		const duration = Number.parseFloat(style.getPropertyValue("--lh-duration")) * 1.2;
		if (!(duration > 0)) return;
		const easing = style.getPropertyValue("--lh-ease").trim();
		const treeTop = tree.getBoundingClientRect().top;
		const moved = Array.from(positions, ([row, top]) => ({ row, delta: tree.contains(row) ? top - (row.getBoundingClientRect().top - treeTop) : 0 }));
		const animations = moved.flatMap(({ row, delta }) => delta && typeof row.animate === "function"
			? [row.animate([{ transform: `translateY(${delta}px)` }, { transform: "none" }], { duration, easing })]
			: []);
		return () => animations.forEach(animation => animation.cancel());
	}, [allItems, folders]);

	const captureDropPositions = () => {
		const tree = treeRef.current;
		if (!tree || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
		const rows = tree.querySelectorAll<HTMLElement>("[data-chat-drag-row], [data-folder-id]");
		const treeTop = tree.getBoundingClientRect().top;
		dropPositions.current = new Map(Array.from(rows, row => [row, row.getBoundingClientRect().top - treeTop]));
	};

	const allFoldersByParent = useMemo(() => groupByFolder(folders, (folder) => folder.parentId), [folders]);
	const foldersByParent = useMemo(() => groupByFolder(
		folders.filter((folder) => !isSearch || searchFolderIds.has(folder.id)).sort(compareFolders),
		(folder) => folder.parentId,
	), [folders, isSearch, searchFolderIds]);
	const itemsByFolder = useMemo(() => {
		const grouped = groupByFolder(allItems, (item) => item.folderId);
		for (const [folderId, entries] of grouped) {
			if (folderId !== null) entries.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
		}
		return grouped;
	}, [allItems]);
	const folderCounts = useMemo(() => {
		const counts = new Map<string, number>();
		const count = (id: string): number => {
			const cached = counts.get(id);
			if (cached !== undefined) return cached;
			let total = itemsByFolder.get(id)?.length ?? 0;
			for (const child of allFoldersByParent.get(id) ?? []) total += count(child.id);
			counts.set(id, total);
			return total;
		};
		for (const folder of allFoldersByParent.get(null) ?? []) count(folder.id);
		return counts;
	}, [allFoldersByParent, itemsByFolder]);
	const topFolders = foldersByParent.get(null) ?? [];
	const unorganizedItems = itemsByFolder.get(null) ?? [];
	const showUnorganized = isSearch ? !searchExpansion.collapsed.has(null) : unorganizedExpanded;

	// Drag event handlers
	const handleDragStart = (
		e: React.DragEvent,
		kind: "chat" | "workspace" | "plugin-page" | "folder",
		id: string,
		parentId: string | null,
		title: string,
	) => {
		const payload: DraggedItemPayload = { kind, id, parentId };
		setDraggedItem(payload);
		e.dataTransfer.setData(CHAT_DRAG_TYPE, JSON.stringify(payload));
		e.dataTransfer.effectAllowed = "move";
		const svgIcon = (e.currentTarget as HTMLElement).querySelector("svg");
		setChatDragGhost(e, title, svgIcon);
	};

	const handleDragEnd = () => {
		setDraggedItem(null);
		setDropTarget(null);
	};

	const handleFolderDragOver = (
		e: React.DragEvent<HTMLDivElement>,
		folder: ChatFolder,
	) => {
		if (!e.dataTransfer.types.includes(CHAT_DRAG_TYPE)) return;
		e.preventDefault();
		e.stopPropagation();

		const rect = e.currentTarget.getBoundingClientRect();
		const offsetY = e.clientY - rect.top;
		const pos = draggedItem?.kind === "folder" ? calculateDropPosition(offsetY, rect.height, "folder") : "inside";

		if (draggedItem?.kind === "folder") {
			const targetParent = pos === "inside" ? folder.id : folder.parentId;
			const valid = folder.id !== draggedItem.id && (
				organization
					? canMoveFolderV2(organization, draggedItem.id, targetParent)
					: !getChatFolderChain(targetParent, folders).has(draggedItem.id)
			);

			if (!valid) {
				e.dataTransfer.dropEffect = "none";
				setDropTarget(null);
				return;
			}
		}

		e.dataTransfer.dropEffect = "move";
		setDropTarget({ id: folder.id, kind: "folder", position: pos });
	};

	const handleFolderDrop = (
		e: React.DragEvent<HTMLDivElement>,
		folder: ChatFolder,
	) => {
		const raw = e.dataTransfer.getData(CHAT_DRAG_TYPE);
		if (!raw) return;
		e.preventDefault();
		e.stopPropagation();

		let payload: DraggedItemPayload;
		try {
			payload = JSON.parse(raw) as DraggedItemPayload;
		} catch {
			return;
		}

		const target = dropTarget;
		setDropTarget(null);
		setDraggedItem(null);

		if (!target || target.id !== folder.id || (payload.kind === "folder" && payload.id === folder.id)) return;

		if (target.position === "inside") {
			if (payload.kind === "folder") {
				if (getChatFolderChain(folder.id, folders).has(payload.id)) return;
			}
			if (onMoveItem) captureDropPositions();
			onMoveItem?.(payload.kind, payload.id, folder.id);
			return;
		}

		const parentId = folder.parentId;
		if (payload.kind === "folder") {
			if (getChatFolderChain(parentId, folders).has(payload.id)) return;

			const siblings = folders
				.filter((f) => f.parentId === parentId)
				.sort(compareFolders);

			const remainingIds = siblings.map((s) => s.id).filter((id) => id !== payload.id);
			const targetIdx = remainingIds.indexOf(folder.id);
			const insertIdx = target.position === "before" ? targetIdx : targetIdx + 1;
			const newIds = [
				...remainingIds.slice(0, insertIdx),
				payload.id,
				...remainingIds.slice(insertIdx),
			];

			if (payload.parentId === parentId) {
				if (onReorderSiblings) captureDropPositions();
				onReorderSiblings?.(parentId, "folder", newIds);
			} else {
				if (onMoveItem) captureDropPositions();
				onMoveItem?.("folder", payload.id, parentId, orderAtInsertion(siblings, insertIdx));
			}
		} else {
			// Chat or workspace dropped before/after a folder -> place inside that folder
			if (onMoveItem) captureDropPositions();
			onMoveItem?.(payload.kind, payload.id, folder.id);
		}
	};

	const handleItemDragOver = (
		e: React.DragEvent<HTMLDivElement>,
		item: ChatDirectoryItem | WorkspaceDirectoryEntry | PluginPageDirectoryEntry,
	) => {
		if (!e.dataTransfer.types.includes(CHAT_DRAG_TYPE)) return;
		e.preventDefault();
		e.stopPropagation();

		// Folders cannot be dropped onto items
		if (draggedItem?.kind === "folder" || draggedItem?.id === item.id) {
			e.dataTransfer.dropEffect = "none";
			setDropTarget(null);
			return;
		}

		const rect = e.currentTarget.getBoundingClientRect();
		const offsetY = e.clientY - rect.top;
		const itemKind = item.kind === "workspace" || item.kind === "plugin-page" ? item.kind : "chat";
		const pos = calculateDropPosition(offsetY, rect.height, itemKind);

		e.dataTransfer.dropEffect = "move";
		setDropTarget({ id: item.id, kind: itemKind, position: pos });
	};

	const handleItemDrop = (
		e: React.DragEvent<HTMLDivElement>,
		item: ChatDirectoryItem | WorkspaceDirectoryEntry | PluginPageDirectoryEntry,
	) => {
		const raw = e.dataTransfer.getData(CHAT_DRAG_TYPE);
		if (!raw) return;
		e.preventDefault();
		e.stopPropagation();

		let payload: DraggedItemPayload;
		try {
			payload = JSON.parse(raw) as DraggedItemPayload;
		} catch {
			return;
		}

		if (payload.kind === "folder") return;
		const target = dropTarget;
		setDropTarget(null);
		setDraggedItem(null);

		if (!target || target.id !== item.id || payload.id === item.id) return;

		const parentId = item.folderId;
		const siblings = siblingsForOrdering.filter((entry) => entry.folderId === parentId);
		if (parentId !== null) siblings.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

		const remaining = siblings.filter((s) => s.id !== payload.id);
		const targetIdx = remaining.findIndex((s) => s.id === item.id);
		if (targetIdx < 0) return;
		const insertIdx = target.position === "before" ? targetIdx : targetIdx + 1;
		const draggedEntry = siblings.find((s) => s.id === payload.id) ?? {
			kind: payload.kind,
			id: payload.id,
		};
		const newItems = [
			...remaining.slice(0, insertIdx),
			draggedEntry,
			...remaining.slice(insertIdx),
		];
		const newIds = newItems.map((i) => i.id);
		const entries: SiblingEntry[] = newItems.map((i) => ({
			kind: "kind" in i && (i.kind === "workspace" || i.kind === "plugin-page") ? i.kind : "chat",
			id: i.id,
		}));

		if (payload.parentId === parentId) {
			if (onReorderSiblings) captureDropPositions();
			onReorderSiblings?.(parentId, payload.kind, newIds, entries);
		} else {
			if (onMoveItem) captureDropPositions();
			onMoveItem?.(payload.kind, payload.id, parentId, orderAtInsertion(remaining, insertIdx));
		}
	};

	const handleRootDragOver = (e: React.DragEvent<HTMLDivElement>) => {
		if (!e.dataTransfer.types.includes(CHAT_DRAG_TYPE)) return;
		e.preventDefault();
		e.stopPropagation();
		e.dataTransfer.dropEffect = "move";
		setDropTarget({ id: "root", kind: "root", position: "root" });
	};

	const handleRootDrop = (e: React.DragEvent<HTMLDivElement>) => {
		const raw = e.dataTransfer.getData(CHAT_DRAG_TYPE);
		if (!raw) return;
		e.preventDefault();
		e.stopPropagation();

		let payload: DraggedItemPayload;
		try {
			payload = JSON.parse(raw) as DraggedItemPayload;
		} catch {
			return;
		}

		setDropTarget(null);
		setDraggedItem(null);
		if (onMoveItem) captureDropPositions();
		onMoveItem?.(payload.kind, payload.id, null);
	};

	const renderItemRow = (
		item: ChatDirectoryItem | WorkspaceDirectoryEntry | PluginPageDirectoryEntry,
		depth?: number,
		last = false,
	): ReactNode => {
		const indent = depth !== undefined ? chatPaddingLeft(depth) : undefined;
		const guide = indent !== undefined && <OutlineGuide indent={indent} last={last} active={item.id === activeChatId} />;
		const trunk = indent !== undefined && <OutlineGuide indent={indent} last={last} active={item.id === activeChatId} trunk />;
		const isDrop = dropTarget?.id === item.id && dropTarget.kind !== "folder" && dropTarget.kind !== "root";
		const isActive = item.kind === "workspace"
			? activeWorkspaceId === item.id
			: item.kind === "plugin-page"
				? activePluginId === item.pluginId
				: activeChatId === item.id;
		const isKbd = kbdChatId === item.id;

		if (renamingId === item.id) {
			if (item.kind === "plugin-page") {
				return (
					<div key={item.id} className="relative w-full">
						{trunk}
						{guide}
						<RenamePluginPageRow
							page={item}
							style={depth !== undefined ? { paddingLeft: `${chatPaddingLeft(depth)}px` } : undefined}
							onCommit={(next) => onCommitRename?.(item.id, next)}
							onCancel={() => onCancelRename?.()}
						/>
					</div>
				);
			}
			if (item.kind === "workspace") {
				return (
					<div key={item.id} className="relative w-full">
						{trunk}
						{guide}
						<RenameWorkspaceRow
							workspace={item}
							style={depth !== undefined ? { paddingLeft: `${chatPaddingLeft(depth)}px` } : undefined}
							onCommit={(next) => onCommitRename?.(item.id, next)}
							onCancel={() => onCancelRename?.()}
						/>
					</div>
				);
			}
			return (
				<div key={item.id} className="relative w-full">
						{trunk}
						{guide}
					<RenameRow
						chat={item}
						compact={compact}
						style={depth !== undefined ? { paddingLeft: `${chatPaddingLeft(depth)}px` } : undefined}
						onCommit={(next) => onCommitRename?.(item.id, next)}
						onCancel={() => onCancelRename?.()}
					/>
				</div>
			);
		}

		return (
			<div
				key={item.id}
				data-chat-drag-row={item.id}
				data-workspace-drag-row={item.kind === "workspace" ? item.id : undefined}
				data-drop-position={isDrop ? dropTarget?.position : undefined}
				draggable={true}
				onDragStart={(e) =>
					handleDragStart(e, item.kind === "workspace" || item.kind === "plugin-page" ? item.kind : "chat", item.id, item.folderId, item.title)
				}
				onDragEnd={handleDragEnd}
				onDragOver={(e) => handleItemDragOver(e, item)}
				onDragLeave={(e) => {
					if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
					if (dropTarget?.id === item.id) setDropTarget(null);
				}}
				onDrop={(e) => handleItemDrop(e, item)}
				className={cn(
					"relative flow-root w-full transition-[transform,opacity] duration-(--lh-duration-180) ease-(--lh-ease) motion-reduce:transition-none",
					isDrop && dropTarget?.position === "before" && "before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:z-10 before:h-0.5 before:bg-primary before:content-['']",
					isDrop && dropTarget?.position === "after" && "after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:z-10 after:h-0.5 after:bg-primary after:content-['']",
					depth !== undefined && "[&>button]:py-0.5",
					draggedItem?.id === item.id && "opacity-50",
				)}
			>
				{trunk}
				{guide}
				{item.kind === "plugin-page" ? (
					<PluginPageRow
						page={item}
						active={isActive}
						kbdSelected={isKbd}
						onOpen={() => onSelectPluginPage?.(item)}
						onContextMenu={
							onContextMenuPluginPage
								? (e) => onContextMenuPluginPage(e, item)
								: undefined
						}
						folderPath={isSearch ? getFolderPathString(item.folderId, folders) : undefined}
						style={depth !== undefined ? { paddingLeft: `${chatPaddingLeft(depth)}px` } : undefined}
					/>
				) : item.kind === "workspace" ? (
					<WorkspaceRow
						workspace={item}
						active={isActive}
						kbdSelected={isKbd}
						onOpen={() => (onSelectWorkspace ? onSelectWorkspace(item.id) : onSelectChat(item.id))}
						onContextMenu={
							onContextMenuWorkspace
								? (e) => onContextMenuWorkspace(e, item)
								: undefined
						}
						folderPath={isSearch ? getFolderPathString(item.folderId, folders) : undefined}
						style={depth !== undefined ? { paddingLeft: `${chatPaddingLeft(depth)}px` } : undefined}
					/>
				) : (
					<SessionRow
						chat={item}
						active={isActive}
						kbdSelected={isKbd}
						compact={compact}
						onOpen={() => onSelectChat(item.id)}
						onRename={onRenameChat ? () => onRenameChat(item.id) : undefined}
						onContextMenu={onContextMenuChat ? (e) => onContextMenuChat(e, item) : undefined}
						folderPath={isSearch ? getFolderPathString(item.folderId, folders) : undefined}
						style={depth !== undefined ? { paddingLeft: `${chatPaddingLeft(depth)}px` } : undefined}
					/>
				)}
			</div>
		);
	};

	const renderFolderContent = (folder: ChatFolder, depth: number, last = false): ReactNode => {
		const open = isSearch ? !searchExpansion.collapsed.has(folder.id) : expandedFolderIds.has(folder.id);
		const count = folderCounts.get(folder.id) ?? 0;
		const childFolders = foldersByParent.get(folder.id) ?? [];
		const childItems = itemsByFolder.get(folder.id) ?? [];
		const active = activeFolderIds.has(folder.id);
		const guide = depth > 0 && <OutlineGuide indent={folderPaddingLeft(depth)} last={last} active={active} />;
		const isSelected = selectedFolderId === folder.id;
		const isFolderDrop = dropTarget?.id === folder.id;

		return (
			<div
				key={folder.id}
				data-testid={`folder-container-${folder.id}`}
				data-outline-node
				className={cn("relative", depth === 0 && "mb-0.5 last:mb-0")}
			>
				{renamingFolderId === folder.id ? (
					<div className="relative">
						{guide}
						<RenameFolderRow
							folder={folder}
							depth={depth}
							isOpen={open}
							compact={compact}
							onCommit={(next) => onCommitFolderRename?.(folder.id, next)}
							onCancel={() => onCancelFolderRename?.()}
						/>
					</div>
				) : (
					<ChatFolderRow
						folder={folder}
						depth={depth}
						isOpen={open}
						chatCount={count}
						selected={isSelected}
						compact={compact}
						dropIndicator={isFolderDrop ? dropTarget.position : null}
						dragging={draggedItem?.id === folder.id}
						guide={guide}
						onToggle={() => isSearch ? toggleSearchBranch(folder.id) : onToggleFolder(folder.id)}
						onSelect={() => onSelectFolder?.(isSelected ? null : folder.id)}
						onRename={onRenameFolder ? () => onRenameFolder(folder.id) : undefined}
						onNewSession={!folder.course && onNewSessionInFolder ? () => onNewSessionInFolder(folder.id) : undefined}
						onContextMenu={onFolderContextMenu ? (e) => onFolderContextMenu(e, folder) : undefined}
						onOpenOptions={onFolderContextMenu ? (e) => onFolderContextMenu(e, folder) : undefined}
						onDragStart={(e) => handleDragStart(e, "folder", folder.id, folder.parentId, folder.name)}
						onDragEnd={handleDragEnd}
						onDragOver={(e) => handleFolderDragOver(e, folder)}
						onDragLeave={(e) => {
							if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
							if (dropTarget?.id === folder.id) setDropTarget(null);
						}}
						onDrop={(e) => handleFolderDrop(e, folder)}
					/>
				)}

				<CollapsibleFolderContent open={open} outline>
					<div className="relative flex flex-col">
						{folder.course && onReviewCourse && (() => {
							const due = courseReviewCounts?.get(folder.id);
							if (!due || due.totalDue <= 0) return null;
							const dotColor = due.fragileCount > 0 ? "var(--lh-error)" : "var(--lh-warning)";
							return (
								<button
									type="button"
									data-testid={`course-sidebar-review-${folder.id}`}
									onClick={() => onReviewCourse(folder.id, folder.name)}
									style={{ paddingLeft: `${chatPaddingLeft(depth)}px` }}
									className="relative flex w-full items-center justify-between gap-2 rounded-md py-1 pr-2 text-left text-xs text-foreground transition-colors hover:bg-accent cursor-pointer"
								>
									<OutlineGuide indent={chatPaddingLeft(depth)} last={childFolders.length === 0 && childItems.length === 0} active={false} />
									<span className="flex min-w-0 items-center gap-1.5">
										<span aria-hidden="true" className="inline-block size-1.5 shrink-0 rounded-full" style={{ backgroundColor: dotColor }} />
										<span className="truncate font-medium">Review today</span>
									</span>
									<span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
										{due.totalDue}
									</span>
								</button>
							);
						})()}
						{folder.course && onColdAssessmentCourse && (
							<button
								type="button"
								data-testid={`course-sidebar-cold-assessment-${folder.id}`}
								onClick={() => onColdAssessmentCourse(folder.id, folder.name)}
								style={{ paddingLeft: `${chatPaddingLeft(depth)}px` }}
								className="relative flex w-full items-center justify-between gap-2 rounded-md py-1 pr-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
							>
								<OutlineGuide indent={chatPaddingLeft(depth)} last={childFolders.length === 0 && childItems.length === 0 && !onTeachBackCourse} active={false} />
								<span className="flex min-w-0 items-center gap-1.5">
									<ClipboardCheckIcon className="size-3 shrink-0" aria-hidden="true" />
									<span className="truncate font-medium">Cold assessment</span>
								</span>
							</button>
						)}
						{folder.course && onTeachBackCourse && (
							<button
								type="button"
								data-testid={`course-sidebar-teach-back-${folder.id}`}
								onClick={() => onTeachBackCourse(folder.id, folder.name, folder.course?.lessons.map((l) => ({ chatId: l.chatId, title: l.title })) ?? [])}
								style={{ paddingLeft: `${chatPaddingLeft(depth)}px` }}
								className="relative flex w-full items-center justify-between gap-2 rounded-md py-1 pr-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
							>
								<OutlineGuide indent={chatPaddingLeft(depth)} last={childFolders.length === 0 && childItems.length === 0} active={false} />
								<span className="flex min-w-0 items-center gap-1.5">
									<BookOpenCheckIcon className="size-3 shrink-0" aria-hidden="true" />
									<span className="truncate font-medium">Teach-back</span>
								</span>
							</button>
						)}
						{childFolders.map((child, index) => renderFolderContent(child, depth + 1, childItems.length === 0 && index === childFolders.length - 1))}

						{childItems.map((item, index) => renderItemRow(item, depth, index === childItems.length - 1))}

						{!isSearch && childFolders.length === 0 && childItems.length === 0 && (
							<div
								data-testid={`empty-folder-${folder.id}`}
								style={{ paddingLeft: `${chatPaddingLeft(depth)}px` }}
								className="relative py-1 text-[11px] italic text-muted-foreground/60 select-none"
							>
								<OutlineGuide indent={chatPaddingLeft(depth)} last active={false} />
								Empty folder
							</div>
						)}
					</div>
				</CollapsibleFolderContent>
				{depth > 0 && <OutlineGuide indent={folderPaddingLeft(depth)} last={last} active={active} trunk />}
			</div>
		);
	};

	const totalActiveItems = allItems.length;
	if (totalActiveItems === 0 && topFolders.length === 0) {
		return <div className="px-3 py-4 text-xs text-muted-foreground">{emptyMessage}</div>;
	}

	return (
		<div ref={treeRef} onKeyDown={handleOutlineKeyDown} className="flex flex-col gap-0.5">
			{/* Top-level folders */}
			{topFolders.map((f) => renderFolderContent(f, 0))}

			{/* Unorganized section for root-level chats & workspaces */}
			{unorganizedItems.length > 0 && (
				<div data-testid="unorganized-section" data-outline-node className="mt-1">
					<div
						data-testid="unorganized-header"
						className="flex items-center justify-between px-2 py-1 text-xs text-muted-foreground"
					>
						<button
							type="button"
							aria-expanded={showUnorganized}
							onKeyDown={(e) => {
								if ((e.key === "ArrowRight" && !showUnorganized) || (e.key === "ArrowLeft" && showUnorganized)) {
									e.preventDefault();
									if (isSearch) toggleSearchBranch(null);
									else onToggleUnorganized?.();
								}
							}}
							aria-label={`${showUnorganized ? "Collapse" : "Expand"} Unorganized`}
							onClick={isSearch ? () => toggleSearchBranch(null) : onToggleUnorganized}
							className="flex items-center gap-1 font-medium text-muted-foreground/80 hover:text-foreground"
						>
							<ChevronRightIcon
								className={cn(
									"size-3 transition-transform duration-(--lh-duration)",
									showUnorganized && "rotate-90",
								)}
							/>
							<span>Unorganized</span>
						</button>
						<span
							aria-label={`${unorganizedItems.length} ${unorganizedItems.length === 1 ? "item" : "items"}`}
							className="text-xs tabular-nums text-muted-foreground/60"
						>
							{unorganizedItems.length}
						</span>
					</div>

					{showUnorganized && <div data-outline-children>{unorganizedItems.map((item) => renderItemRow(item))}</div>}
				</div>
			)}

			{/* Root drop zone affordance */}
			{onMoveItem && !isSearch && (
				<div
					data-testid="chat-root-drop"
					aria-label="Move outside folders"
					data-drop-active={dropTarget?.id === "root"}
					onDragOver={handleRootDragOver}
					onDragLeave={() => {
						if (dropTarget?.id === "root") setDropTarget(null);
					}}
					onDrop={handleRootDrop}
					className={cn(
						"transition-[border-color,background-color,color,min-height,opacity]",
						draggedItem !== null || dropTarget?.id === "root"
							? "mt-2 min-h-9 flex items-center justify-center rounded-md border-2 border-dashed border-border bg-accent/20 px-3 py-2 text-center text-[11px] text-muted-foreground"
							: "h-0 min-h-0 border-0 p-0 m-0 overflow-hidden opacity-0 pointer-events-none",
						dropTarget?.id === "root" && "border-primary/90 bg-accent/40 text-foreground font-medium",
					)}
				>
					{(draggedItem !== null || dropTarget?.id === "root") && (
						<span>Move outside folders (top level)</span>
					)}
				</div>
			)}
		</div>
	);
}

function RestoreChatButton({
	chat,
	onRestore,
	className,
}: {
	chat: ChatDirectoryItem;
	onRestore: (chatId: string) => void;
	className?: string;
}) {
	return (
		<button
			type="button"
			data-testid={`restore-chat-${chat.id}`}
			aria-label={`Restore ${("kind" in chat && (chat as { kind?: unknown }).kind === "workspace") ? "workspace" : "session"} ${chat.title}`}
			onClick={(e) => {
				e.stopPropagation();
				onRestore(chat.id);
			}}
			className={`${className ? `${className} ` : ""}flex items-center gap-1 rounded-(--lh-radius-md-in2) px-1.5 py-0.5 text-[10px] text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground group-hover:opacity-100 focus:opacity-100`}
		>
			<RotateCcwIcon className="size-3" />
			<span>Restore</span>
		</button>
	);
}

/** The Archive browsing view: allows browsing archived folders and chats without restoring them. */
export function ArchiveView({
	folders,
	chats,
	activeChatId,
	onClose,
	onSelectChat,
	expandedFolderIds,
	onToggleFolder,
	onRestoreChat,
	onRestoreFolder,
	onContextMenuChat,
	onContextMenuFolder,
	compact = false,
}: {
	folders: ChatFolder[];
	chats: ChatDirectoryItem[];
	activeChatId: string | null;
	onClose: () => void;
	onSelectChat: (chatId: string) => void;
	expandedFolderIds: ReadonlySet<string>;
	onToggleFolder: (folderId: string) => void;
	onRestoreChat?: (chatId: string) => void;
	onRestoreFolder?: (folderId: string) => void;
	onContextMenuChat?: (e: React.MouseEvent<HTMLButtonElement>, chat: ChatDirectoryItem) => void;
	onContextMenuFolder?: (e: React.MouseEvent<HTMLElement>, folder: ChatFolder) => void;
	compact?: boolean;
}) {
	const topFolders = useMemo(() => {
		return folders.filter((f) => f.parentId === null);
	}, [folders]);

	const unorganizedChats = useMemo(() => {
		return chats.filter((c) => c.folderId === null);
	}, [chats]);

	const renderArchiveFolder = (folder: ChatFolder, depth: number): ReactNode => {
		const open = expandedFolderIds.has(folder.id);
		const count = getFolderChatCount(folder.id, folders, chats);
		const childFolders = folders.filter((f) => f.parentId === folder.id);
		const childChats = chats.filter((c) => c.folderId === folder.id);

		return (
			<div key={folder.id} data-testid={`archive-folder-${folder.id}`} className="relative">
				<div
					role="button"
					tabIndex={0}
					aria-label={`${folder.course ? "Course" : "Folder"} ${folder.name}`}
					className="group flex w-full items-center rounded-lg py-1.5 pr-2 transition-colors hover:bg-muted/30 cursor-pointer text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
					style={{ paddingLeft: `${TREE_BASE_INDENT + depth * 22}px` }}
					aria-expanded={open}
					onClick={(e) => {
						if (e.detail > 1) return;
						onToggleFolder(folder.id);
					}}
					onKeyDown={(e) => {
						if (e.target !== e.currentTarget) return;
						if (e.key === "Enter" || e.key === " ") {
							e.preventDefault();
							onToggleFolder(folder.id);
						} else if (e.key === "ArrowRight" && !open) {
							e.preventDefault();
							onToggleFolder(folder.id);
						} else if (e.key === "ArrowLeft" && open) {
							e.preventDefault();
							onToggleFolder(folder.id);
						}
					}}
					onContextMenu={onContextMenuFolder ? (e) => onContextMenuFolder(e, folder) : undefined}
				>
					<span
						className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
						aria-hidden="true"
					>
						{folder.course ? <CourseIcon icon={folder.course.icon} className="size-3.5 text-primary/70" /> : open ? <FolderOpenIcon className="size-3.5 text-primary/70" /> : <FolderIcon className="size-3.5" />}
					</span>

					<span className="min-w-0 flex-1 truncate font-prose text-sm font-medium leading-snug text-muted-foreground/90 ml-1.5">
						{folder.name}
					</span>

					<span
						aria-label={`${count} ${count === 1 ? "item" : "items"}`}
						className="text-xs tabular-nums font-mono text-muted-foreground/60 shrink-0 select-none"
					>
						{count}
					</span>

					{(onRestoreFolder || onContextMenuFolder) && (
						<div className="hidden group-hover:flex group-focus-within:flex items-center gap-1 shrink-0 ml-1">
							{onRestoreFolder && (
								<button
									type="button"
									data-testid={`restore-folder-${folder.id}`}
									aria-label={`Restore ${folder.course ? "course" : "folder"} ${folder.name}`}
									onClick={(e) => {
										e.stopPropagation();
										onRestoreFolder(folder.id);
									}}
									className="flex items-center gap-1 rounded-(--lh-radius-md-in2) px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
								>
									<RotateCcwIcon className="size-3" />
									<span>Restore</span>
								</button>
							)}

							{onContextMenuFolder && (
								<button
									type="button"
									data-testid={`archive-folder-options-${folder.id}`}
									aria-label={`Options for archived ${folder.course ? "course" : "folder"} ${folder.name}`}
									onClick={(e) => {
										e.stopPropagation();
										onContextMenuFolder(e, folder);
									}}
									className="flex size-4 shrink-0 items-center justify-center rounded-(--lh-radius-md-in2) text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
								>
									<MoreVerticalIcon className="size-3" />
								</button>
							)}
						</div>
					)}
				</div>

				{open && (
					<div className="relative flex flex-col">
						{childFolders.map((child) => renderArchiveFolder(child, depth + 1))}
						{childChats.map((c) => (
							<div
								key={c.id}
								className="group relative flex items-center w-full"
							>
								<div className="flex-1 min-w-0">
									<SessionRow
										chat={c}
										active={activeChatId === c.id}
										compact={compact}
										onOpen={() => onSelectChat(c.id)}
										onContextMenu={onContextMenuChat ? (e) => onContextMenuChat(e, c) : undefined}
										folderPath={getFolderPathString(c.folderId, folders)}
										style={{ paddingLeft: `${TREE_BASE_INDENT + (depth + 1) * 22}px` }}
									/>
								</div>
								{onRestoreChat && <RestoreChatButton chat={c} onRestore={onRestoreChat} className="absolute right-2" />}
							</div>
						))}
						{childFolders.length === 0 && childChats.length === 0 && (
							<div
								data-testid={`empty-folder-${folder.id}`}
								style={{ paddingLeft: `${TREE_BASE_INDENT + (depth + 1) * 22}px` }}
								className="py-1 text-[11px] italic text-muted-foreground/50 select-none"
							>
								Empty folder
							</div>
						)}
					</div>
				)}
			</div>
		);
	};

	return (
		<div data-testid="archive-view" className="flex flex-col">
			{/* Archive Header */}
			<div className="flex items-center justify-between border-b border-border pb-2 mb-2">
				<button
					type="button"
					data-testid="archive-back-button"
					aria-label="Back to active items"
					onClick={onClose}
					className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
				>
					<ArrowLeftIcon className="size-3.5" />
					<span>Active items</span>
				</button>
				<span className="flex items-center gap-1 text-[11px] uppercase tracking-wider text-muted-foreground/70">
					<ArchiveIcon className="size-3" />
					Archive
				</span>
			</div>

			<div className="mb-2 rounded-md bg-muted/40 px-2.5 py-1.5 text-[11px] leading-relaxed text-muted-foreground">
				Browsing archived items. Viewing does not restore them.
			</div>

			{folders.length === 0 && chats.length === 0 ? (
				<div className="py-4 text-center text-xs text-muted-foreground">No archived items.</div>
			) : (
				<div className="flex flex-col gap-0.5">
					{topFolders.map((f) => renderArchiveFolder(f, 0))}

					{unorganizedChats.length > 0 && (
						<div data-testid="unorganized-archive-section" className="mt-1">
							<div className="px-2 py-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/70">
								Unorganized
							</div>
							{unorganizedChats.map((c) => (
								<div key={c.id} className="group relative flex items-center pr-2">
									<div className="flex-1 min-w-0">
										<SessionRow
											chat={c}
											active={activeChatId === c.id}
											compact={compact}
											onOpen={() => onSelectChat(c.id)}
											onContextMenu={onContextMenuChat ? (e) => onContextMenuChat(e, c) : undefined}
										/>
									</div>
									{onRestoreChat && <RestoreChatButton chat={c} onRestore={onRestoreChat} />}
								</div>
							))}
						</div>
					)}
				</div>
			)}
		</div>
	);
}
