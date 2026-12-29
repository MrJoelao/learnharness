import { CourseIcon } from "@/components/sidebar/course-icon";
import Link from "next/link";
import { BoxIcon, ChevronRightIcon, DumbbellIcon, FolderIcon, GraduationCapIcon, MoreVerticalIcon, PuzzleIcon } from "lucide-react";
import { timeAgo } from "@/components/sidebar";
import { getFolderChatCount, getFolderPathString } from "@/components/chat-folder-tree";
import type { ChatFolder } from "@/src/core";
import { chatHref, itemNoun, itemsLabel, unavailableStatus } from "./labels";
import type { ArchiveItem, ArchiveRowEnv } from "./types";

export function FolderRow({ folder, env }: { folder: ChatFolder; env: ArchiveRowEnv }) {
	const count = getFolderChatCount(folder.id, env.archivedFolders, env.archivedChats);
	const originPath = folder.parentId ? getFolderPathString(folder.parentId, env.allKnownFolders) : null;
	const archivedAt = folder.archivedAt;

	return (
		<div
			data-testid={`archive-folder-${folder.id}`}
			className="group flex w-full items-center gap-3 rounded-lg border border-border lh-surface-subtle px-3 py-2.5 transition-colors hover:bg-accent/40 cursor-pointer"
			onClick={() => env.navigate(`/archive?folder=${folder.id}`)}
			onContextMenu={(e) => env.openFolderContext(e, folder)}
		>
			<span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted/40 text-muted-foreground group-hover:text-foreground">
				{folder.course ? <CourseIcon icon={folder.course.icon} className="size-4" /> : <FolderIcon className="size-4" />}
			</span>

			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-2">
					<Link
						href={`/archive?folder=${folder.id}`}
						onClick={(e) => e.stopPropagation()}
						className="truncate text-xs font-semibold text-foreground hover:underline"
					>
						{folder.name}
					</Link>
					<span
						aria-label={itemsLabel(count)}
						className="text-[11px] tabular-nums text-muted-foreground/75 px-1.5 py-0.5 rounded bg-muted/40"
					>
						{itemsLabel(count)}
					</span>
				</div>
				{(Boolean(archivedAt) || originPath) && (
					<div className="flex items-center gap-2 text-xs text-muted-foreground/70">
						{Boolean(archivedAt) && <span>Archived {timeAgo(archivedAt!)}</span>}
						{Boolean(archivedAt) && originPath && <span>·</span>}
						{originPath && <span className="truncate font-mono">In: {originPath}</span>}
					</div>
				)}
			</div>

			<div className="flex items-center gap-1 shrink-0">
				<button
					type="button"
					data-testid={`archive-folder-options-${folder.id}`}
					aria-label={`Options for archived ${folder.course ? "course" : "folder"} ${folder.name}`}
					onClick={(e) => {
						e.stopPropagation();
						env.openFolderContext(e, folder);
					}}
					className="flex size-7 shrink-0 items-center justify-center rounded-md border border-transparent text-muted-foreground hover:border-border hover:bg-accent hover:text-foreground cursor-pointer"
				>
					<MoreVerticalIcon className="size-4" />
				</button>

				<Link
					href={`/archive?folder=${folder.id}`}
					aria-label={`Open ${folder.course ? "course" : "folder"} ${folder.name}`}
					onClick={(e) => e.stopPropagation()}
					className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
				>
					<ChevronRightIcon className="size-4 text-muted-foreground/60 group-hover:text-foreground" />
				</Link>
			</div>
		</div>
	);
}

function ItemIcon({ chat }: { chat: ArchiveItem }) {
	if (chat.kind === "workspace") return <BoxIcon className="size-3.5" />;
	if (chat.kind === "plugin-page") return <PuzzleIcon className="size-3.5" />;
	return chat.kind === "practice" ? <DumbbellIcon className="size-3.5" /> : <GraduationCapIcon className="size-3.5" />;
}

export function ChatRow({ chat, env }: { chat: ArchiveItem; env: ArchiveRowEnv }) {
	const folderPath = getFolderPathString(chat.folderId, env.allKnownFolders);
	const status = unavailableStatus(chat);

	return (
		<div
			data-testid={`archive-chat-${chat.id}`}
			data-workspace-item={chat.kind === "workspace" ? "true" : undefined}
			data-plugin-page-item={chat.kind === "plugin-page" ? "true" : undefined}
			className="group flex w-full items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-left transition-colors hover:bg-accent/50 cursor-pointer"
			style={{ paddingLeft: "12px" }}
			onClick={() => env.navigate(chatHref(chat, env.currentFolderId, env.currentView))}
			onContextMenu={(e) => env.openChatContext(e, chat)}
		>
			<span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground/80">
				<ItemIcon chat={chat} />
			</span>

			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-2">
					<span className="truncate text-xs font-medium text-foreground">
						{chat.title}
					</span>
					{chat.kind === "practice" && (
						<span className="rounded bg-muted px-1.5 py-0.2 text-xs font-mono text-muted-foreground">
							Practice
						</span>
					)}
					{status && (
						<span className="rounded bg-warning/15 text-warning px-1.5 py-0.5 text-xs font-mono">
							{status}
						</span>
					)}
				</div>
				<div className="flex items-center gap-2 text-xs text-muted-foreground/70">
					<span>Updated {timeAgo(chat.updatedAt)}</span>
					{folderPath && (
						<>
							<span>·</span>
							<span className="truncate font-mono">In: {folderPath}</span>
						</>
					)}
				</div>
			</div>

			<button
				type="button"
				data-testid={`archive-chat-options-${chat.id}`}
				aria-label={`Options for archived ${itemNoun(chat)} ${chat.title}`}
				onClick={(e) => {
					e.stopPropagation();
					env.openChatContext(e, chat);
				}}
				className="flex size-7 shrink-0 items-center justify-center rounded-md border border-transparent text-muted-foreground hover:border-border hover:bg-accent hover:text-foreground cursor-pointer"
			>
				<MoreVerticalIcon className="size-4" />
			</button>
		</div>
	);
}
