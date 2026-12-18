import Link from "next/link";
import { ChevronRightIcon, FolderIcon, FolderOpenIcon, MoreVerticalIcon, RotateCcwIcon } from "lucide-react";
import { getFolderChatCount, getFolderPathString } from "@/components/chat-folder-tree";
import type { ChatFolder } from "@/src/core";
import { itemsLabel, sectionHeading } from "./labels";
import { ChatRow } from "./rows";
import type { ArchiveItem, ArchiveRowEnv } from "./types";

function FolderHeader({
	folder,
	env,
	onRestore,
}: {
	folder: ChatFolder;
	env: ArchiveRowEnv;
	onRestore: (folderId: string) => void;
}) {
	const label = itemsLabel(getFolderChatCount(folder.id, env.archivedFolders, env.archivedChats));
	return (
		<div
			data-testid="archive-folder-header"
			className="flex items-center justify-between pb-3 border-b border-border"
		>
			<div className="flex items-center gap-2.5 min-w-0">
				<span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/40 text-muted-foreground">
					<FolderOpenIcon className="size-4" />
				</span>
				<div className="min-w-0">
					<h2 className="text-base font-semibold text-foreground truncate">{folder.name}</h2>
					<span aria-label={label} className="text-xs text-muted-foreground/80 tabular-nums">
						{label}
					</span>
				</div>
			</div>

			<div className="flex items-center gap-2 shrink-0">
				<button
					type="button"
					data-testid={`restore-folder-${folder.id}`}
					aria-label={`Restore folder ${folder.name}`}
					onClick={() => onRestore(folder.id)}
					className="flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer shadow-2xs"
				>
					<RotateCcwIcon className="size-3.5" />
					<span>Restore folder</span>
				</button>
				<button
					type="button"
					data-testid={`archive-folder-options-${folder.id}`}
					aria-label={`Options for archived folder ${folder.name}`}
					onClick={(e) => env.openFolderContext(e, folder)}
					className="flex size-7 items-center justify-center rounded-md border border-border text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer shadow-2xs"
				>
					<MoreVerticalIcon className="size-4" />
				</button>
			</div>
		</div>
	);
}

function NestedFolderCard({ child, parentId, env }: { child: ChatFolder; parentId: string; env: ArchiveRowEnv }) {
	const count = getFolderChatCount(child.id, env.archivedFolders, env.archivedChats);
	const originPath = child.parentId !== parentId ? getFolderPathString(child.parentId, env.allKnownFolders) : null;
	return (
		<div
			data-testid={`archive-nested-folder-${child.id}`}
			className="group flex items-center justify-between gap-2 rounded-lg border border-border lh-surface-subtle p-2.5 transition-colors hover:bg-accent/40"
		>
			<Link
				href={`/archive?folder=${child.id}`}
				className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer"
			>
				<span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
					<FolderIcon className="size-4" />
				</span>
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-2">
						<span className="text-xs font-semibold text-foreground truncate">{child.name}</span>
						<span
							aria-label={itemsLabel(count)}
							className="text-[11px] tabular-nums text-muted-foreground/75 px-1.5 py-0.5 rounded bg-muted/40"
						>
							{count}
						</span>
					</div>
					{originPath && (
						<div className="text-xs text-muted-foreground/70 font-mono truncate">
							In: {originPath}
						</div>
					)}
				</div>
			</Link>
			<div className="flex items-center gap-1 shrink-0">
				<button
					type="button"
					data-testid={`archive-folder-options-${child.id}`}
					aria-label={`Options for archived folder ${child.name}`}
					onClick={(e) => {
						e.stopPropagation();
						env.openFolderContext(e, child);
					}}
					className="flex size-6 items-center justify-center rounded border border-transparent text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
				>
					<MoreVerticalIcon className="size-3.5" />
				</button>
				<Link
					href={`/archive?folder=${child.id}`}
					aria-label={`Open folder ${child.name}`}
					className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					<ChevronRightIcon className="size-3.5" />
				</Link>
			</div>
		</div>
	);
}

export function FolderNotFound() {
	return (
		<div data-testid="archive-folder-not-found" className="py-12 text-center">
			<h2 className="text-sm font-semibold text-foreground">Folder not found</h2>
			<p className="mt-1 text-xs text-muted-foreground">
				The requested archived folder does not exist or has been restored.
			</p>
			<div className="mt-4">
				<Link
					href="/archive"
					className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-accent cursor-pointer"
				>
					View All Archived
				</Link>
			</div>
		</div>
	);
}

export function FolderView({
	folder,
	childFolders,
	chats,
	env,
	onRestoreFolder,
}: {
	folder: ChatFolder;
	childFolders: ChatFolder[];
	chats: ArchiveItem[];
	env: ArchiveRowEnv;
	onRestoreFolder: (folderId: string) => void;
}) {
	return (
		<div data-testid={`archive-folder-view-${folder.id}`} className="space-y-4">
			<FolderHeader folder={folder} env={env} onRestore={onRestoreFolder} />

			{childFolders.length > 0 && (
				<div data-testid="archive-nested-folders" className="space-y-2">
					<div className="text-xs font-medium text-muted-foreground px-1">
						Nested Folders ({childFolders.length})
					</div>
					<div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
						{childFolders.map((child) => (
							<NestedFolderCard key={child.id} child={child} parentId={folder.id} env={env} />
						))}
					</div>
				</div>
			)}

			{chats.length > 0 && (
				<div data-testid="archive-folder-chats" className="space-y-1.5">
					{childFolders.length > 0 && (
						<div className="text-xs font-medium text-muted-foreground px-1 pt-1">
							{sectionHeading(chats, false)} ({chats.length})
						</div>
					)}
					{chats.map((c) => <ChatRow key={c.id} chat={c} env={env} />)}
				</div>
			)}

			{childFolders.length === 0 && chats.length === 0 && (
				<div
					data-testid="archive-empty-folder"
					className="py-12 text-center text-xs text-muted-foreground select-none"
				>
					This folder is empty.
				</div>
			)}
		</div>
	);
}
