import type { ReactNode } from "react";
import type { ChatFolder, ChatDirectoryItem, WorkspaceDirectoryEntry, PluginPageDirectoryEntry } from "@/src/core";
import { SessionRow, RenameRow } from "@/components/sidebar";
import { WorkspaceRow, RenameWorkspaceRow } from "@/components/workspace-row";
import { PluginPageRow, RenamePluginPageRow } from "@/components/plugin-page-row";
import { cn } from "@/lib/utils";
import type { DropPosition } from "@/components/chat-organization-interactions";
import type { RowDragProps } from "@/components/chat-folder-tree-dnd";
import { getFolderPathString, indentStyle, type TreeItem } from "@/components/chat-folder-tree-model";

export interface ItemRowContext {
	folders: ChatFolder[];
	isSearch: boolean;
	activeChatId: string | null;
	activeWorkspaceId?: string | null;
	activePluginId?: string | null;
	kbdChatId?: string | null;
	renamingId?: string | null;
	onSelectChat: (chatId: string) => void;
	onSelectWorkspace?: (workspaceId: string) => void;
	onSelectPluginPage?: (page: PluginPageDirectoryEntry) => void;
	onContextMenuChat?: (e: React.MouseEvent<HTMLButtonElement>, chat: ChatDirectoryItem) => void;
	onContextMenuWorkspace?: (e: React.MouseEvent<HTMLButtonElement>, workspace: WorkspaceDirectoryEntry) => void;
	onContextMenuPluginPage?: (e: React.MouseEvent<HTMLButtonElement>, page: PluginPageDirectoryEntry) => void;
	onRenameChat?: (chatId: string) => void;
	onCommitRename?: (id: string, next: string) => void;
	onCancelRename?: () => void;
}

interface RowProps {
	item: TreeItem;
	depth?: number;
	ctx: ItemRowContext;
}

function isItemActive(item: TreeItem, ctx: ItemRowContext): boolean {
	if (item.kind === "workspace") return ctx.activeWorkspaceId === item.id;
	if (item.kind === "plugin-page") return ctx.activePluginId === item.pluginId;
	return ctx.activeChatId === item.id;
}

function ItemRename({ item, depth, ctx }: RowProps) {
	const rename = {
		style: indentStyle(depth),
		onCommit: (next: string) => ctx.onCommitRename?.(item.id, next),
		onCancel: () => ctx.onCancelRename?.(),
	};
	if (item.kind === "plugin-page") return <RenamePluginPageRow page={item} {...rename} />;
	if (item.kind === "workspace") return <RenameWorkspaceRow workspace={item} {...rename} />;
	return <RenameRow chat={item} {...rename} />;
}

function ItemContent({ item, depth, ctx }: RowProps) {
	const shared = {
		active: isItemActive(item, ctx),
		kbdSelected: ctx.kbdChatId === item.id,
		folderPath: ctx.isSearch ? getFolderPathString(item.folderId, ctx.folders) : undefined,
		style: indentStyle(depth),
	};
	if (item.kind === "plugin-page") {
		const { onContextMenuPluginPage: menu } = ctx;
		return (
			<PluginPageRow
				page={item}
				{...shared}
				onOpen={() => ctx.onSelectPluginPage?.(item)}
				onContextMenu={menu ? (e) => menu(e, item) : undefined}
			/>
		);
	}
	if (item.kind === "workspace") {
		const { onContextMenuWorkspace: menu, onSelectWorkspace } = ctx;
		return (
			<WorkspaceRow
				workspace={item}
				{...shared}
				onOpen={() => (onSelectWorkspace ?? ctx.onSelectChat)(item.id)}
				onContextMenu={menu ? (e) => menu(e, item) : undefined}
			/>
		);
	}
	const { onContextMenuChat: menu, onRenameChat } = ctx;
	return (
		<SessionRow
			chat={item}
			{...shared}
			onOpen={() => ctx.onSelectChat(item.id)}
			onRename={onRenameChat ? () => onRenameChat(item.id) : undefined}
			onContextMenu={menu ? (e) => menu(e, item) : undefined}
		/>
	);
}

const DROP_LINE_CLASS: Partial<Record<DropPosition, string>> = {
	before: "before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:z-10 before:h-0.5 before:bg-primary before:content-['']",
	after: "after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:z-10 after:h-0.5 after:bg-primary after:content-['']",
};

/** One draggable chat / workspace / plugin-page row, or its inline rename row. */
export function TreeItemRow({
	item,
	depth,
	ctx,
	dropPosition,
	dragging,
	dnd,
}: RowProps & { dropPosition?: DropPosition; dragging: boolean; dnd: RowDragProps }): ReactNode {
	if (ctx.renamingId === item.id) {
		return (
			<div className="w-full">
				<ItemRename item={item} depth={depth} ctx={ctx} />
			</div>
		);
	}
	return (
		<div
			data-chat-drag-row={item.id}
			data-workspace-drag-row={item.kind === "workspace" ? item.id : undefined}
			data-drop-position={dropPosition}
			draggable={true}
			{...dnd}
			className={cn(
				"relative w-full transition-[transform,opacity] duration-(--lh-duration-180) ease-(--lh-ease) motion-reduce:transition-none",
				dropPosition && DROP_LINE_CLASS[dropPosition],
				dragging && "opacity-50",
			)}
		>
			<ItemContent item={item} depth={depth} ctx={ctx} />
		</div>
	);
}
