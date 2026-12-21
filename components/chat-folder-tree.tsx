"use client";

import { useMemo, useRef, type ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import type {
	ChatDirectoryItem,
	WorkspaceDirectoryEntry,
	PluginPageDirectoryEntry,
	SiblingEntry,
	ChatFolder,
	ChatOrganization,
	OrganizationV2,
} from "@/src/core";
import { cn } from "@/lib/utils";
import {
	CollapsibleFolderContent,
	ChatFolderRow,
	RenameFolderRow,
} from "@/components/chat-folder-rows";
import { TreeItemRow } from "@/components/chat-folder-tree-item-row";
import { useTreeDnd, type TreeDnd } from "@/components/chat-folder-tree-dnd";
import {
	chatPaddingLeft,
	folderHasMatchingChat,
	getFolderChatCount,
	sortedChildFolders,
	sortedChildItems,
	type TreeItem,
} from "@/components/chat-folder-tree-model";

export * from "@/components/chat-folder-tree-model";
export { ArchiveView } from "@/components/chat-archive-view";
export { ChatFolderRow, CollapsibleFolderContent, RenameFolderRow } from "@/components/chat-folder-rows";

export interface ChatFolderTreeProps {
	folders: ChatFolder[];
	chats?: ChatDirectoryItem[];
	items?: (ChatDirectoryItem | WorkspaceDirectoryEntry | PluginPageDirectoryEntry)[];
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
}

interface TreeContext {
	props: ChatFolderTreeProps;
	allItems: TreeItem[];
	isSearch: boolean;
	dnd: TreeDnd;
}

const itemLabel = (count: number) => `${count} ${count === 1 ? "item" : "items"}`;

function renderItem(item: TreeItem, tree: TreeContext, depth?: number): ReactNode {
	const { dnd, props, isSearch } = tree;
	const isDrop = dnd.dropTarget?.id === item.id;
	return (
		<TreeItemRow
			key={item.id}
			item={item}
			depth={depth}
			ctx={{ ...props, isSearch }}
			dropPosition={isDrop ? dnd.dropTarget?.position : undefined}
			dragging={dnd.draggedItem?.id === item.id}
			dnd={dnd.itemDnd(item)}
		/>
	);
}

function FolderHeader({ folder, depth, open, tree }: { folder: ChatFolder; depth: number; open: boolean; tree: TreeContext }) {
	const { props, allItems, dnd } = tree;
	if (props.renamingFolderId === folder.id) {
		return (
			<RenameFolderRow
				folder={folder}
				depth={depth}
				isOpen={open}
				onCommit={(next) => props.onCommitFolderRename?.(folder.id, next)}
				onCancel={() => props.onCancelFolderRename?.()}
			/>
		);
	}
	const { onRenameFolder, onNewSessionInFolder, onFolderContextMenu: menu } = props;
	const selected = props.selectedFolderId === folder.id;
	return (
		<ChatFolderRow
			folder={folder}
			depth={depth}
			isOpen={open}
			chatCount={getFolderChatCount(folder.id, props.folders, allItems)}
			selected={selected}
			dropIndicator={dnd.dropTarget?.id === folder.id ? dnd.dropTarget.position : null}
			dragging={dnd.draggedItem?.id === folder.id}
			onToggle={() => props.onToggleFolder(folder.id)}
			onSelect={() => props.onSelectFolder?.(selected ? null : folder.id)}
			onRename={onRenameFolder ? () => onRenameFolder(folder.id) : undefined}
			onNewSession={onNewSessionInFolder ? () => onNewSessionInFolder(folder.id) : undefined}
			onContextMenu={menu ? (e) => menu(e, folder) : undefined}
			onOpenOptions={menu ? (e) => menu(e, folder) : undefined}
			{...dnd.folderDnd(folder)}
		/>
	);
}

function FolderNode({ folder, depth, tree }: { folder: ChatFolder; depth: number; tree: TreeContext }): ReactNode {
	const { props, allItems, isSearch } = tree;
	const hasMatches = !isSearch || folderHasMatchingChat(folder.id, props.folders, allItems, props.searchQuery ?? "");
	if (!hasMatches) return null;
	// When searching, folders with matches are automatically displayed as open
	const open = isSearch || props.expandedFolderIds.has(folder.id);
	const childFolders = sortedChildFolders(props.folders, folder.id);
	const childItems = sortedChildItems(allItems, folder.id);
	const isEmpty = !isSearch && childFolders.length === 0 && childItems.length === 0;

	return (
		<div data-testid={`folder-container-${folder.id}`} className={cn("relative", depth === 0 && "mb-1 last:mb-0")}>
			<FolderHeader folder={folder} depth={depth} open={open} tree={tree} />
			<CollapsibleFolderContent open={open}>
				<div className="relative">
					{childFolders.map((child) => <FolderNode key={child.id} folder={child} depth={depth + 1} tree={tree} />)}
					{childItems.map((item) => renderItem(item, tree, depth))}
					{isEmpty && (
						<div
							data-testid={`empty-folder-${folder.id}`}
							style={{ paddingLeft: `${chatPaddingLeft(depth)}px` }}
							className="py-1 text-[11px] italic text-muted-foreground/60 select-none"
						>
							Empty folder
						</div>
					)}
				</div>
			</CollapsibleFolderContent>
		</div>
	);
}

function UnorganizedSection({ items, tree }: { items: TreeItem[]; tree: TreeContext }) {
	const { unorganizedExpanded = true, onToggleUnorganized } = tree.props;
	return (
		<div data-testid="unorganized-section" className="mt-1">
			<div
				data-testid="unorganized-header"
				className="flex items-center justify-between px-2 py-1 text-xs text-muted-foreground"
			>
				<button
					type="button"
					aria-expanded={unorganizedExpanded}
					aria-label={`${unorganizedExpanded ? "Collapse" : "Expand"} Unorganized`}
					onClick={onToggleUnorganized}
					className="flex items-center gap-1 font-medium text-muted-foreground/80 hover:text-foreground"
				>
					<ChevronRightIcon
						className={cn("size-3 transition-transform duration-(--lh-duration)", unorganizedExpanded && "rotate-90")}
					/>
					<span>Unorganized</span>
				</button>
				<span aria-label={itemLabel(items.length)} className="text-xs tabular-nums text-muted-foreground/60">
					{items.length}
				</span>
			</div>

			{unorganizedExpanded && items.map((item) => renderItem(item, tree))}
		</div>
	);
}

/** Drop zone that moves a dragged item out of every folder. */
function RootDropZone({ dnd }: { dnd: TreeDnd }) {
	const isRootTarget = dnd.dropTarget?.id === "root";
	const active = dnd.draggedItem !== null || isRootTarget;
	return (
		<div
			data-testid="chat-root-drop"
			aria-label="Move outside folders"
			data-drop-active={isRootTarget}
			{...dnd.rootDnd}
			className={cn(
				"transition-[border-color,background-color,color,min-height,opacity]",
				active
					? "mt-2 min-h-9 flex items-center justify-center rounded-md border-2 border-dashed border-border bg-accent/20 px-3 py-2 text-center text-[11px] text-muted-foreground"
					: "h-0 min-h-0 border-0 p-0 m-0 overflow-hidden opacity-0 pointer-events-none",
				isRootTarget && "border-primary/90 bg-accent/40 text-foreground font-medium",
			)}
		>
			{active && <span>Move outside folders (top level)</span>}
		</div>
	);
}

/** The nested chat folder tree presentation. */
export function ChatFolderTree(props: ChatFolderTreeProps) {
	const { folders, chats, items, organization, onMoveItem, onReorderSiblings, emptyMessage = "No items match." } = props;
	const isSearch = Boolean(props.isSearchActive) && (props.searchQuery ?? "").trim() !== "";
	const treeRef = useRef<HTMLDivElement>(null);
	const allItems = useMemo<TreeItem[]>(() => items ?? chats ?? [], [items, chats]);
	const dnd = useTreeDnd({ folders, items: allItems, organization, onMoveItem, onReorderSiblings }, treeRef);
	const topFolders = useMemo(() => sortedChildFolders(folders, null), [folders]);
	const unorganizedItems = useMemo(() => allItems.filter((c) => c.folderId === null), [allItems]);
	const tree: TreeContext = { props, allItems, isSearch, dnd };

	if (allItems.length === 0 && topFolders.length === 0) {
		return <div className="px-3 py-4 text-xs text-muted-foreground">{emptyMessage}</div>;
	}

	return (
		<div ref={treeRef} className="flex flex-col gap-0.5">
			{topFolders.map((f) => <FolderNode key={f.id} folder={f} depth={0} tree={tree} />)}
			{unorganizedItems.length > 0 && <UnorganizedSection items={unorganizedItems} tree={tree} />}
			{onMoveItem && !isSearch && <RootDropZone dnd={dnd} />}
		</div>
	);
}
