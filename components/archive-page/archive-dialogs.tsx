import { DeleteSessionDialog, DeleteWorkspaceDialog, DeletePluginPageDialog } from "@/components/delete-session-dialog";
import {
	MoveDestinationDialog,
	DeleteFolderDialog,
	OrganizationFeedbackToast,
	type MoveTargetItem,
	type OrganizationFeedback,
} from "@/components/chat-organization-interactions";
import type { ChatFolder, ChatOrganization } from "@/src/core";
import type { OrganizationV2 } from "@/src/core";
import type { PendingDelete } from "./types";

export function ArchiveDialogs({
	movingTarget,
	onCloseMove,
	onMove,
	activeFolders,
	organization,
	pendingDelete,
	onClosePendingDelete,
	onItemDeleted,
	onConfirmDeleteFolder,
	feedback,
	onDismissFeedback,
}: {
	movingTarget: MoveTargetItem | null;
	onCloseMove: () => void;
	onMove: (destinationParentId: string | null) => void;
	activeFolders: ChatFolder[];
	organization: ChatOrganization | OrganizationV2 | null;
	pendingDelete: PendingDelete | null;
	onClosePendingDelete: () => void;
	onItemDeleted: (id: string) => void;
	onConfirmDeleteFolder: (folder: ChatFolder) => void;
	feedback: OrganizationFeedback | null;
	onDismissFeedback: () => void;
}) {
	const folder = pendingDelete?.kind === "folder" ? pendingDelete.item : null;
	return (
		<>
			{/* Move/Restore Destination Dialog (ONLY active folders listed) */}
			<MoveDestinationDialog
				item={movingTarget}
				folders={activeFolders}
				organization={organization}
				onClose={onCloseMove}
				onMove={onMove}
			/>

			<DeleteSessionDialog
				chat={pendingDelete?.kind === "chat" ? pendingDelete.item : null}
				onClose={onClosePendingDelete}
				onDeleted={(id, _mode, graphRevision) => {
					onItemDeleted(id);
					window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { revision: graphRevision } }));
				}}
			/>

			<DeletePluginPageDialog
				page={pendingDelete?.kind === "plugin-page" ? pendingDelete.item : null}
				onClose={onClosePendingDelete}
				onDeleted={onItemDeleted}
			/>

			<DeleteWorkspaceDialog
				workspace={pendingDelete?.kind === "workspace" ? pendingDelete.item : null}
				onClose={onClosePendingDelete}
				onDeleted={onItemDeleted}
			/>

			<DeleteFolderDialog
				folder={folder}
				onClose={onClosePendingDelete}
				onConfirm={() => {
					if (folder) onConfirmDeleteFolder(folder);
				}}
			/>

			<OrganizationFeedbackToast feedback={feedback} onDismiss={onDismissFeedback} />
		</>
	);
}
