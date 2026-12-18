import type { ReactNode, RefObject } from "react";
import { MenuShell } from "@/components/menu-shell";
import type { MoveTargetItem } from "@/components/chat-organization-interactions";
import type { ChatFolder } from "@/src/core";
import type { RestoreTarget } from "./use-archive-actions";
import type { useArchiveContextMenus } from "./use-archive-context-menus";
import type { ArchiveItem, PendingDelete } from "./types";

const MENU_CLASS = "flex w-52 flex-col gap-0.5 rounded-xl border lh-surface-raised p-2 text-xs";
const ITEM_CLASS = "flex items-center rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent cursor-pointer";

function MenuItem({ testId, muted, onClick, children }: { testId: string; muted?: boolean; onClick: () => void; children: ReactNode }) {
	return (
		<button
			type="button"
			data-testid={testId}
			onClick={onClick}
			className={`${ITEM_CLASS} ${muted ? "text-muted-foreground/80 hover:text-foreground" : "text-foreground"}`}
		>
			{children}
		</button>
	);
}

type Kind = "workspace" | "plugin-page" | "chat";
const itemKind = (target: ArchiveItem | undefined): Kind =>
	target?.kind === "workspace" ? "workspace" : target?.kind === "plugin-page" ? "plugin-page" : "chat";
const RESTORE_LABEL: Record<Kind, string> = {
	workspace: "Restore workspace",
	"plugin-page": "Restore plugin page",
	chat: "Restore session",
};

function pendingDeleteFor(target: ArchiveItem): PendingDelete {
	if (target.kind === "workspace") return { kind: "workspace", item: target };
	if (target.kind === "plugin-page") return { kind: "plugin-page", item: target };
	return { kind: "chat", item: target };
}

type MenuActions = {
	close: () => void;
	restoreItem: (target: RestoreTarget) => void;
	setMovingTarget: (target: MoveTargetItem) => void;
	setPendingDelete: (pending: PendingDelete) => void;
};

function ChatContextMenu({
	chatId,
	anchorRef,
	archivedChats,
	close,
	restoreItem,
	setMovingTarget,
	setPendingDelete,
}: MenuActions & { chatId: string; anchorRef: RefObject<HTMLElement | null>; archivedChats: ArchiveItem[] }) {
	const target = archivedChats.find((c) => c.id === chatId);
	const kind = itemKind(target);
	return (
		<MenuShell
			anchorRef={anchorRef}
			testid="archive-chat-context-menu"
			preferredSide="down"
			menuClass={MENU_CLASS}
		>
			<MenuItem
				testId="ctx-restore-chat"
				onClick={() => {
					close();
					restoreItem({ kind, id: chatId });
				}}
			>
				{RESTORE_LABEL[kind]}
			</MenuItem>
			<MenuItem
				testId="ctx-restore-to-chat"
				onClick={() => {
					if (target) setMovingTarget({ kind, id: target.id, title: target.title, parentId: null, isRestore: true });
					close();
				}}
			>
				Restore to…
			</MenuItem>
			<MenuItem
				testId="ctx-delete-chat"
				muted
				onClick={() => {
					if (target) setPendingDelete(pendingDeleteFor(target));
					close();
				}}
			>
				Delete…
			</MenuItem>
		</MenuShell>
	);
}

function FolderContextMenu({
	folderId,
	anchorRef,
	archivedFolders,
	close,
	restoreItem,
	setMovingTarget,
	setPendingDelete,
}: MenuActions & { folderId: string; anchorRef: RefObject<HTMLElement | null>; archivedFolders: ChatFolder[] }) {
	const target = archivedFolders.find((f) => f.id === folderId);
	return (
		<MenuShell
			anchorRef={anchorRef}
			testid="archive-folder-context-menu"
			preferredSide="down"
			menuClass={MENU_CLASS}
		>
			<MenuItem
				testId="ctx-restore-folder"
				onClick={() => {
					close();
					restoreItem({ kind: "folder", id: folderId });
				}}
			>
				Restore folder
			</MenuItem>
			<MenuItem
				testId="ctx-restore-to-folder"
				onClick={() => {
					if (target) setMovingTarget({ kind: "folder", id: target.id, title: target.name, parentId: null, isRestore: true });
					close();
				}}
			>
				Restore to…
			</MenuItem>
			<MenuItem
				testId="ctx-delete-folder"
				muted
				onClick={() => {
					if (target) setPendingDelete({ kind: "folder", item: target });
					close();
				}}
			>
				Delete folder…
			</MenuItem>
		</MenuShell>
	);
}

export function ArchiveContextMenus({
	menus,
	archivedChats,
	archivedFolders,
	restoreItem,
	setMovingTarget,
	setPendingDelete,
}: Omit<MenuActions, "close"> & {
	menus: ReturnType<typeof useArchiveContextMenus>;
	archivedChats: ArchiveItem[];
	archivedFolders: ChatFolder[];
}) {
	const actions = { close: menus.close, restoreItem, setMovingTarget, setPendingDelete };
	return (
		<>
			{menus.chatId !== null && (
				<ChatContextMenu {...actions} chatId={menus.chatId} anchorRef={menus.chatAnchorRef} archivedChats={archivedChats} />
			)}
			{menus.folderId !== null && (
				<FolderContextMenu {...actions} folderId={menus.folderId} anchorRef={menus.folderAnchorRef} archivedFolders={archivedFolders} />
			)}
		</>
	);
}
