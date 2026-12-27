import { CourseIcon } from "@/components/sidebar/course-icon";
import type { MouseEvent, ReactNode } from "react";
import Link from "next/link";
import { ArchiveIcon, FolderIcon, FolderOpenIcon, MoreVerticalIcon } from "lucide-react";
import type { ChatDirectoryItem, ChatFolder, PluginPageDirectoryEntry, WorkspaceDirectoryEntry } from "@/src/core";
import { cn } from "@/lib/utils";
import { folderPaddingLeft, getFolderChatCount, getChatFolderChain } from "@/components/chat-folder-tree";

import { handleOutlineKeyDown, OutlineGuide } from "@/components/sidebar/outline";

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
	const activeFolderIds = getChatFolderChain(selectedArchiveFolderId, archivedFolders);
	const renderArchivedFolderSidebar = (folder: ChatFolder, depth: number, last = false): ReactNode => {
		const indent = folderPaddingLeft(depth);
		const active = activeFolderIds.has(folder.id);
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
			<div key={folder.id} data-testid={`sidebar-archive-folder-${folder.id}`} data-outline-node className="relative">
				<div
					role="button"
					tabIndex={0}
					aria-label={`${folder.course ? "Course" : "Folder"} ${folder.name}`}
					aria-expanded={hasChildFolders ? open : undefined}
					aria-current={isSelected ? "page" : undefined}
					data-folder-id={folder.id}
					className={cn(
						"group/archive-folder relative flex w-full items-center gap-1 rounded-lg pr-2 transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
						depth > 0 ? "py-0.5" : "py-1 hover:bg-muted/15",
						isSelected ? "bg-accent text-foreground font-semibold" : "text-muted-foreground",
					)}
					style={{ paddingLeft: `${indent}px` }}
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
					{depth > 0 && <OutlineGuide indent={indent} last={last} active={active} />}
					<span className="flex size-3 shrink-0 items-center justify-center text-muted-foreground/70 transition-colors group-hover/archive-folder:text-foreground">
						{folder.course ? <CourseIcon icon={folder.course.icon} className="size-3" /> : open ? <FolderOpenIcon className="size-3" /> : <FolderIcon className="size-3" />}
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
						aria-label={`Options for archived ${folder.course ? "course" : "folder"} ${folder.name}`}
						onClick={(e) => {
							e.stopPropagation();
							openFolderContext(e, folder);
						}}
						className="opacity-0 group-hover/archive-folder:opacity-100 group-focus-within/archive-folder:opacity-100 flex size-5 shrink-0 items-center justify-center rounded-(--lh-radius-md-in2) text-muted-foreground transition-colors hover:bg-accent/80 hover:text-foreground cursor-pointer ml-1"
					>
						<MoreVerticalIcon className="size-3" />
					</button>
				</div>

				{open && childFolders.length > 0 && (
					<div className="flex flex-col" data-outline-children>
						{childFolders.map((child, index) => renderArchivedFolderSidebar(child, depth + 1, index === childFolders.length - 1))}
					</div>
				)}
				{depth > 0 && <OutlineGuide indent={indent} last={last} active={active} trunk />}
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
					<div data-testid="sidebar-archived-folders" onKeyDown={handleOutlineKeyDown} className="space-y-0.5">
						{archivedRootFolders.map((f) => renderArchivedFolderSidebar(f, 0))}
					</div>
				</div>
			)}
		</div>
	);
}
