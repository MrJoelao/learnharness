import type { SidebarItem } from "@/components/use-sidebar-archive";
import type { ChatOrganization, OrganizationV2, SiblingEntry } from "@/src/core";
import type { ExecuteAction } from "./use-execute-action";

type ItemKind = "chat" | "folder" | "workspace" | "plugin-page";

/** Folder-tree mutations. Each one passes the pre-change snapshot so the toast can offer undo. */
export function treeMutationHandlers(
	executeAction: ExecuteAction,
	organization: ChatOrganization | OrganizationV2 | null,
	chats: SidebarItem[] | null,
	setRenamingFolderId: (id: string | null) => void,
) {
	const prior = organization && chats ? { organization, chats } : undefined;
	return {
		onCommitFolderRename: (id: string, name: string) => {
			setRenamingFolderId(null);
			if (!name.trim()) return;
			void executeAction({ action: "rename-folder", id, name: name.trim() }, prior);
		},
		onMoveItem: (kind: ItemKind, id: string, targetParentId: string | null, targetOrder?: number) => {
			void executeAction(
				{
					action: "move",
					kind,
					id,
					parentId: targetParentId,
					...(targetOrder !== undefined ? { targetOrder } : {}),
				},
				prior,
			);
		},
		onReorderSiblings: (parentId: string | null, kind: ItemKind, ids: string[], entries?: SiblingEntry[]) => {
			void executeAction(
				entries
					? { action: "reorder-mixed-siblings", parentId, entries }
					: { action: "reorder-siblings", parentId, kind, ids },
				prior,
			);
		},
	};
}
