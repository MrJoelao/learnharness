import { useMemo, type ReactNode } from "react";
import { ArchiveIcon, ArrowLeftIcon, MoreVerticalIcon, RotateCcwIcon } from "lucide-react";
import type { ChatDirectoryItem, ChatFolder } from "@/src/core";
import { SessionRow } from "@/components/sidebar";
import { FolderGlyph } from "@/components/chat-folder-rows";
import {
	chatPaddingLeft,
	folderPaddingLeft,
	getFolderChatCount,
	getFolderPathString,
	itemKindOf,
	keyTogglesFolder,
} from "@/components/chat-folder-tree-model";

type ChatMenuHandler = (e: React.MouseEvent<HTMLButtonElement>, chat: ChatDirectoryItem) => void;
type FolderMenuHandler = (e: React.MouseEvent<HTMLElement>, folder: ChatFolder) => void;

interface ArchiveContext {
	folders: ChatFolder[];
	chats: ChatDirectoryItem[];
	activeChatId: string | null;
	expandedFolderIds: ReadonlySet<string>;
	onSelectChat: (chatId: string) => void;
	onToggleFolder: (folderId: string) => void;
	onRestoreChat?: (chatId: string) => void;
	onRestoreFolder?: (folderId: string) => void;
	onContextMenuChat?: ChatMenuHandler;
	onContextMenuFolder?: FolderMenuHandler;
}

const itemLabel = (count: number) => `${count} ${count === 1 ? "item" : "items"}`;

function RestoreChatButton({
	chat,
	onRestore,
	className,
}: {
	chat: ChatDirectoryItem;
	onRestore: (chatId: string) => void;
	className?: string;
}) {
	const noun = itemKindOf(chat) === "workspace" ? "workspace" : "session";
	return (
		<button
			type="button"
			data-testid={`restore-chat-${chat.id}`}
			aria-label={`Restore ${noun} ${chat.title}`}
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

/** An archived chat with its restore button; `depth` set means it sits inside a folder. */
function ArchiveChatRow({ chat, depth, ctx }: { chat: ChatDirectoryItem; depth?: number; ctx: ArchiveContext }) {
	const { onContextMenuChat: menu, onRestoreChat } = ctx;
	const nested = depth !== undefined;
	return (
		<div className={nested ? "group relative flex items-center w-full" : "group relative flex items-center pr-2"}>
			<div className="flex-1 min-w-0">
				<SessionRow
					chat={chat}
					active={ctx.activeChatId === chat.id}
					onOpen={() => ctx.onSelectChat(chat.id)}
					onContextMenu={menu ? (e) => menu(e, chat) : undefined}
					folderPath={nested ? getFolderPathString(chat.folderId, ctx.folders) : undefined}
					style={nested ? { paddingLeft: `${chatPaddingLeft(depth)}px` } : undefined}
				/>
			</div>
			{onRestoreChat && <RestoreChatButton chat={chat} onRestore={onRestoreChat} className={nested ? "absolute right-2" : undefined} />}
		</div>
	);
}

function ArchiveFolderActions({ folder, ctx }: { folder: ChatFolder; ctx: ArchiveContext }) {
	const { onRestoreFolder, onContextMenuFolder } = ctx;
	if (!onRestoreFolder && !onContextMenuFolder) return null;
	return (
		<div className="hidden group-hover:flex group-focus-within:flex items-center gap-1 shrink-0 ml-1">
			{onRestoreFolder && (
				<button
					type="button"
					data-testid={`restore-folder-${folder.id}`}
					aria-label={`Restore folder ${folder.name}`}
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
					aria-label={`Options for archived folder ${folder.name}`}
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
	);
}

function ArchiveFolderHeader({ folder, depth, open, ctx }: { folder: ChatFolder; depth: number; open: boolean; ctx: ArchiveContext }) {
	const { onToggleFolder, onContextMenuFolder } = ctx;
	const count = getFolderChatCount(folder.id, ctx.folders, ctx.chats);
	return (
		<div
			role="button"
			tabIndex={0}
			aria-label={`Folder ${folder.name}`}
			className="group flex w-full items-center rounded-lg py-1.5 pr-2 transition-colors hover:bg-muted/30 cursor-pointer text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
			style={{ paddingLeft: `${folderPaddingLeft(depth)}px` }}
			aria-expanded={open}
			onClick={(e) => {
				if (e.detail > 1) return;
				onToggleFolder(folder.id);
			}}
			onKeyDown={(e) => {
				if (e.target !== e.currentTarget || !keyTogglesFolder(e.key, open)) return;
				e.preventDefault();
				onToggleFolder(folder.id);
			}}
			onContextMenu={onContextMenuFolder ? (e) => onContextMenuFolder(e, folder) : undefined}
		>
			<span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground" aria-hidden="true">
				<FolderGlyph isOpen={open} />
			</span>
			<span className="min-w-0 flex-1 truncate font-prose text-sm font-medium leading-snug text-muted-foreground/90 ml-1.5">
				{folder.name}
			</span>
			<span
				aria-label={itemLabel(count)}
				className="text-xs tabular-nums font-mono text-muted-foreground/60 shrink-0 select-none"
			>
				{count}
			</span>
			<ArchiveFolderActions folder={folder} ctx={ctx} />
		</div>
	);
}

function ArchiveFolder({ folder, depth, ctx }: { folder: ChatFolder; depth: number; ctx: ArchiveContext }): ReactNode {
	const open = ctx.expandedFolderIds.has(folder.id);
	const childFolders = ctx.folders.filter((f) => f.parentId === folder.id);
	const childChats = ctx.chats.filter((c) => c.folderId === folder.id);
	const isEmpty = childFolders.length === 0 && childChats.length === 0;
	return (
		<div data-testid={`archive-folder-${folder.id}`} className="relative">
			<ArchiveFolderHeader folder={folder} depth={depth} open={open} ctx={ctx} />
			{open && (
				<div className="relative">
					{childFolders.map((child) => <ArchiveFolder key={child.id} folder={child} depth={depth + 1} ctx={ctx} />)}
					{childChats.map((c) => <ArchiveChatRow key={c.id} chat={c} depth={depth} ctx={ctx} />)}
					{isEmpty && (
						<div
							data-testid={`empty-folder-${folder.id}`}
							style={{ paddingLeft: `${chatPaddingLeft(depth)}px` }}
							className="py-1 text-[11px] italic text-muted-foreground/50 select-none"
						>
							Empty folder
						</div>
					)}
				</div>
			)}
		</div>
	);
}

function ArchiveHeader({ onClose }: { onClose: () => void }) {
	return (
		<>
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
		</>
	);
}

function ArchiveBody({ ctx }: { ctx: ArchiveContext }) {
	const topFolders = useMemo(() => ctx.folders.filter((f) => f.parentId === null), [ctx.folders]);
	const unorganizedChats = useMemo(() => ctx.chats.filter((c) => c.folderId === null), [ctx.chats]);
	if (ctx.folders.length === 0 && ctx.chats.length === 0) {
		return <div className="py-4 text-center text-xs text-muted-foreground">No archived items.</div>;
	}
	return (
		<div className="flex flex-col gap-0.5">
			{topFolders.map((f) => <ArchiveFolder key={f.id} folder={f} depth={0} ctx={ctx} />)}
			{unorganizedChats.length > 0 && (
				<div data-testid="unorganized-archive-section" className="mt-1">
					<div className="px-2 py-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/70">
						Unorganized
					</div>
					{unorganizedChats.map((c) => <ArchiveChatRow key={c.id} chat={c} ctx={ctx} />)}
				</div>
			)}
		</div>
	);
}

/** The Archive browsing view: allows browsing archived folders and chats without restoring them. */
export function ArchiveView({ onClose, ...ctx }: ArchiveContext & { onClose: () => void }) {
	return (
		<div data-testid="archive-view" className="flex flex-col">
			<ArchiveHeader onClose={onClose} />
			<ArchiveBody ctx={ctx} />
		</div>
	);
}
