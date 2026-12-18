import type { MouseEvent, ReactNode } from "react";
import Link from "next/link";
import { ArchiveIcon, FolderIcon, FolderOpenIcon, MoreVerticalIcon } from "lucide-react";
import type { ChatDirectoryItem, ChatFolder, PluginPageDirectoryEntry, WorkspaceDirectoryEntry } from "@/src/core";
import { cn } from "@/lib/utils";
import { folderPaddingLeft, getFolderChatCount } from "@/components/chat-folder-tree";

interface SidebarArchiveNavigationProps {
	archivedFolders: ChatFolder[];
	archivedChats: (ChatDirectoryItem | WorkspaceDirectoryEntry | PluginPageDirectoryEntry)[];
	archivedRootFolders: ChatFolder[];
	expandedFolderIds: Set<string>;
	selectedArchiveFolderId: string | null;
	isAllArchivedActive: boolean;
	isUnorganizedArchivedActive: boolean;
	unorganizedArchivedChatsCount: number;
	onSelectFolder: (folderId: string) => void;
	toggleFolder: (folderId: string) => void;
	openFolderContext: (event: MouseEvent<HTMLElement>, folder: ChatFolder) => void;
}

export function SidebarArchiveNavigation({
	archivedFolders,
	archivedChats,
	archivedRootFolders,
	expandedFolderIds,
	selectedArchiveFolderId,
	isAllArchivedActive,
	isUnorganizedArchivedActive,
	unorganizedArchivedChatsCount,
	onSelectFolder,
	toggleFolder,
	openFolderContext,
}: SidebarArchiveNavigationProps) {
	const renderArchivedFolderSidebar = (folder: ChatFolder, depth: number): ReactNode => {
		const open = expandedFolderIds.has(folder.id);
		const isSelected = selectedArchiveFolderId === folder.id;
		const count = getFolderChatCount(folder.id, archivedFolders, archivedChats);
		const childFolders = archivedFolders.filter((f) => f.parentId === folder.id);
		const hasChildFolders = childFolders.length > 0;
		const selectFolder = () => {
			onSelectFolder(folder.id);
			if (hasChildFolders) toggleFolder(folder.id);
		};

		return (
			<div key={folder.id} data-testid={`sidebar-archive-folder-${folder.id}`} className="relative">
				<div
					role="button"
					tabIndex={0}
					aria-label={`Folder ${folder.name}`}
					aria-expanded={hasChildFolders ? open : undefined}
					className={cn(
						"group flex w-full items-center gap-1.5 rounded-lg py-1.5 pr-2 transition-colors hover:bg-accent/60 cursor-pointer select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
						isSelected ? "bg-accent text-foreground font-semibold" : "text-muted-foreground hover:text-foreground",
					)}
					style={{ paddingLeft: `${folderPaddingLeft(depth)}px` }}
					onClick={(e) => {
						if (e.detail > 1) return;
						selectFolder();
					}}
					onKeyDown={(e) => {
						if (e.target !== e.currentTarget) return;
						if (e.key === "Enter" || e.key === " ") {
							e.preventDefault();
							selectFolder();
						} else if (e.key === "ArrowRight" && hasChildFolders && !open) {
							e.preventDefault();
							toggleFolder(folder.id);
						} else if (e.key === "ArrowLeft" && hasChildFolders && open) {
							e.preventDefault();
							toggleFolder(folder.id);
						}
					}}
					onContextMenu={(e) => openFolderContext(e, folder)}
				>
					<span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground/70">
						{open ? <FolderOpenIcon className="size-3.5" /> : <FolderIcon className="size-3.5" />}
					</span>

					<span className="min-w-0 flex-1 truncate font-prose text-sm text-foreground/90 font-medium leading-snug">
						{folder.name}
					</span>

					<span
						aria-label={`${count} ${count === 1 ? "item" : "items"}`}
						className="text-[10px] tabular-nums font-mono text-muted-foreground/60 px-1 py-0.2 rounded-(--lh-radius-md-in2) bg-muted/30 shrink-0 select-none"
					>
						{count}
					</span>

					<button
						type="button"
						data-testid={`sidebar-archive-folder-options-${folder.id}`}
						aria-label={`Options for archived folder ${folder.name}`}
						onClick={(e) => {
							e.stopPropagation();
							openFolderContext(e, folder);
						}}
						className="hidden group-hover:flex group-focus-within:flex size-5 shrink-0 items-center justify-center rounded-(--lh-radius-md-in2) text-muted-foreground transition-colors hover:bg-accent/80 hover:text-foreground cursor-pointer ml-1"
					>
						<MoreVerticalIcon className="size-3" />
					</button>
				</div>

				{open && childFolders.length > 0 && (
					<div className="flex flex-col">
						{childFolders.map((child) => renderArchivedFolderSidebar(child, depth + 1))}
					</div>
				)}
			</div>
		);
	};

	return (
		<div className="flex flex-col gap-1">
			{/* Archive Destinations: All Archived, Unorganized */}
			<div className="space-y-0.5">
				<Link
					href="/archive"
					data-testid="sidebar-archive-all"
					className={cn(
						"group flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors hover:bg-accent/60 cursor-pointer select-none",
						isAllArchivedActive
							? "bg-accent text-foreground font-semibold"
							: "text-muted-foreground hover:text-foreground",
					)}
				>
					<ArchiveIcon className="size-3.5 shrink-0" />
					<span className="min-w-0 flex-1 truncate">All Archived</span>
					<span
						aria-label={`${archivedChats.length} ${archivedChats.length === 1 ? "item" : "items"}`}
						className="text-xs tabular-nums text-muted-foreground/70 px-1.5 py-0.5 rounded-(--lh-radius-md-in2) bg-muted/30"
					>
						{archivedChats.length}
					</span>
				</Link>

				<Link
					href="/archive?view=unorganized"
					data-testid="sidebar-archive-unorganized"
					className={cn(
						"group flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors hover:bg-accent/60 cursor-pointer select-none",
						isUnorganizedArchivedActive
							? "bg-accent text-foreground font-semibold"
							: "text-muted-foreground hover:text-foreground",
					)}
				>
					<FolderIcon className="size-3.5 shrink-0" />
					<span className="min-w-0 flex-1 truncate">Unorganized</span>
					<span
						aria-label={`${unorganizedArchivedChatsCount} ${unorganizedArchivedChatsCount === 1 ? "item" : "items"}`}
						className="text-xs tabular-nums text-muted-foreground/70 px-1.5 py-0.5 rounded-(--lh-radius-md-in2) bg-muted/30"
					>
						{unorganizedArchivedChatsCount}
					</span>
				</Link>
			</div>

			{/* Hierarchical genuinely archived folders */}
			{archivedFolders.length > 0 && (
				<div className="pt-2">
					<div className="px-2.5 pb-1 flex items-center justify-between">
						<span className="text-xs font-semibold text-muted-foreground/60">
							Archived folders
						</span>
						<span className="text-xs text-muted-foreground/60 tabular-nums">
							({archivedFolders.length})
						</span>
					</div>
					<div data-testid="sidebar-archived-folders" className="space-y-0.5">
						{archivedRootFolders.map((f) => renderArchivedFolderSidebar(f, 0))}
					</div>
				</div>
			)}
		</div>
	);
}
