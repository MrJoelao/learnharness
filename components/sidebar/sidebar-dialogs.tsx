import type { Dispatch, SetStateAction } from "react";
import { DeleteSessionDialog, DeleteWorkspaceDialog, DeletePluginPageDialog } from "@/components/delete-session-dialog";
import { MoveDestinationDialog, DeleteFolderDialog, type MoveTargetItem } from "@/components/chat-organization-interactions";
import type { SidebarItem } from "@/components/use-sidebar-archive";
import type { useSafeRouter } from "@/components/use-safe-router";
import type {
	ChatDeleteMode,
	ChatFolder,
	ChatListItem,
	ChatOrganization,
	OrganizationV2,
	PluginPageDirectoryEntry,
	WorkspaceDirectoryEntry,
} from "@/src/core";

type Setter<T> = Dispatch<SetStateAction<T>>;

export function SidebarDialogs({
	folders,
	organization,
	pathname,
	router,
	setChats,
	movingTarget,
	setMovingTarget,
	onMove,
	deletingFolder,
	setDeletingFolder,
	onConfirmDeleteFolder,
	deleting,
	setDeleting,
	onSessionDeleted,
	deletingPluginPage,
	setDeletingPluginPage,
	deletingWorkspace,
	setDeletingWorkspace,
}: {
	folders: ChatFolder[];
	organization: ChatOrganization | OrganizationV2 | null;
	pathname: string | null;
	router: ReturnType<typeof useSafeRouter>;
	setChats: Setter<SidebarItem[] | null>;
	movingTarget: MoveTargetItem | null;
	setMovingTarget: Setter<MoveTargetItem | null>;
	onMove: (destinationParentId: string | null) => void;
	deletingFolder: ChatFolder | null;
	setDeletingFolder: Setter<ChatFolder | null>;
	onConfirmDeleteFolder: () => void;
	deleting: Pick<ChatListItem, "id" | "title"> | null;
	setDeleting: Setter<Pick<ChatListItem, "id" | "title"> | null>;
	onSessionDeleted: (id: string, mode: ChatDeleteMode, graphRevision: number) => void;
	deletingPluginPage: PluginPageDirectoryEntry | null;
	setDeletingPluginPage: Setter<PluginPageDirectoryEntry | null>;
	deletingWorkspace: WorkspaceDirectoryEntry | null;
	setDeletingWorkspace: Setter<WorkspaceDirectoryEntry | null>;
}) {
	const dropFromList = (id: string) => setChats((prev) => (prev ? prev.filter((c) => c.id !== id) : prev));
	return (
		<>
			<MoveDestinationDialog
				item={movingTarget}
				folders={folders.filter((f) => !f.archivedAt)}
				organization={organization}
				onClose={() => setMovingTarget(null)}
				onMove={onMove}
			/>
			<DeleteFolderDialog
				folder={deletingFolder}
				onClose={() => setDeletingFolder(null)}
				onConfirm={onConfirmDeleteFolder}
			/>
			<DeleteSessionDialog chat={deleting} onClose={() => setDeleting(null)} onDeleted={onSessionDeleted} />
			<DeletePluginPageDialog
				page={deletingPluginPage}
				onClose={() => setDeletingPluginPage(null)}
				onDeleted={(id) => {
					const removed = deletingPluginPage;
					setDeletingPluginPage(null);
					dropFromList(id);
					if (removed && pathname?.startsWith(`/plugins/${encodeURIComponent(removed.pluginId)}/`)) router.push("/");
				}}
			/>
			<DeleteWorkspaceDialog
				workspace={deletingWorkspace}
				onClose={() => setDeletingWorkspace(null)}
				onDeleted={(id) => {
					setDeletingWorkspace(null);
					dropFromList(id);
					if (pathname?.startsWith(`/workspaces/${id}`)) router.push("/");
				}}
			/>
		</>
	);
}
