import { useCallback } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { SidebarItem } from "@/components/use-sidebar-archive";
import {
	type MoveTargetItem,
} from "@/components/chat-organization-interactions";
import type {
	ChatDeleteMode,
	ChatFolder,
	ChatListItem,
	ChatOrganization,
	ChatOrganizationAction,
	OrganizationV2,
} from "@/src/core";
import type { useSafeRouter } from "@/components/use-safe-router";
import type { ExecuteAction } from "./use-execute-action";

type Organization = ChatOrganization | OrganizationV2;
type Router = ReturnType<typeof useSafeRouter>;
type Setter<T> = Dispatch<SetStateAction<T>>;

export function useCreateFolder({
	selectedFolderId,
	refresh,
	setExpandedFolderIds,
}: {
	selectedFolderId: string | null;
	refresh: () => Promise<void>;
	setExpandedFolderIds: Setter<Set<string>>;
}) {
	return useCallback(
		async (name = "New folder", parentId: string | null = selectedFolderId) => {
			try {
				const res = await fetch("/api/chats/organization", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ action: "create-folder", name, parentId }),
				});
				if (!res.ok) throw new Error("Could not create folder");
				const data = (await res.json()) as { createdFolderId?: string };
				if (parentId) {
					setExpandedFolderIds((prev) => new Set([...prev, parentId]));
				}
				if (data.createdFolderId) {
					setExpandedFolderIds((prev) => new Set([...prev, data.createdFolderId!]));
				}
				void refresh();
			} catch (err) {
				console.error("Failed to create folder:", err);
			}
		},
		[selectedFolderId, refresh, setExpandedFolderIds],
	);
}

function renameRequest(target: SidebarItem | undefined, id: string, title: string) {
	const isPage = target?.kind === "plugin-page";
	const isWs = target?.kind === "workspace";
	const encoded = encodeURIComponent(id);
	const url = isPage ? `/api/plugin-pages/${encoded}` : isWs ? `/api/workspaces/${encoded}` : `/api/chats/${encoded}`;
	const eventName = isPage ? "lh:plugin-page-renamed" : isWs ? "lh:workspace-renamed" : "lh:chat-renamed";
	return { url, method: isPage ? "PATCH" : "PUT", eventName, body: JSON.stringify({ title }) };
}

export function useCommitRename(
	chats: SidebarItem[] | null,
	setChats: Setter<SidebarItem[] | null>,
	setRenamingId: Setter<string | null>,
) {
	return useCallback(
		async (id: string, next: string) => {
			setRenamingId(null);
			const title = next.trim();
			if (title === "") return;
			const target = chats?.find((c) => c.id === id);
			const previousTitle = target?.title;
			const req = renameRequest(target, id, title);
			if (previousTitle !== undefined && previousTitle !== title) {
				setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, title } : c)) : prev));
			}
			try {
				const res = await fetch(req.url, {
					method: req.method,
					headers: { "Content-Type": "application/json" },
					body: req.body,
				});
				if (!res.ok) throw new Error(`rename failed: ${res.status}`);
				if (previousTitle === undefined) {
					setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, title } : c)) : prev));
				}
				window.dispatchEvent(new CustomEvent(req.eventName, { detail: { id, title } }));
			} catch (err) {
				console.error("rename failed:", err);
				if (previousTitle !== undefined) {
					setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, title: previousTitle } : c)) : prev));
				}
			}
		},
		[chats, setChats, setRenamingId],
	);
}

export function useMoveAndDeleteFolder({
	movingTarget,
	setMovingTarget,
	deletingFolder,
	setDeletingFolder,
	executeAction,
	organization,
	chats,
}: {
	movingTarget: MoveTargetItem | null;
	setMovingTarget: Setter<MoveTargetItem | null>;
	deletingFolder: ChatFolder | null;
	setDeletingFolder: Setter<ChatFolder | null>;
	executeAction: ExecuteAction;
	organization: Organization | null;
	chats: SidebarItem[] | null;
}) {
	const handleDestinationMove = useCallback(
		(destinationParentId: string | null) => {
			if (!movingTarget) return;
			const { kind, id, isRestore } = movingTarget;
			setMovingTarget(null);
			const prior = organization && chats ? { organization, chats } : undefined;

			const action: ChatOrganizationAction = isRestore
				? { action: "restore", kind, id, targetParentId: destinationParentId }
				: { action: "move", kind, id, parentId: destinationParentId };

			void executeAction(action, prior);
		},
		[movingTarget, executeAction, organization, chats, setMovingTarget],
	);

	const confirmDeleteFolder = useCallback(() => {
		if (!deletingFolder) return;
		const folderId = deletingFolder.id;
		setDeletingFolder(null);
		void executeAction({ action: "delete-folder", id: folderId });
	}, [deletingFolder, executeAction, setDeletingFolder]);

	return { handleDestinationMove, confirmDeleteFolder };
}

export function useOnSessionDeleted({
	pathname,
	router,
	setDeleting,
	setChats,
}: {
	pathname: string | null;
	router: Router;
	setDeleting: Setter<Pick<ChatListItem, "id" | "title"> | null>;
	setChats: Setter<SidebarItem[] | null>;
}) {
	return useCallback(
		(id: string, _mode: ChatDeleteMode, graphRevision: number) => {
			setDeleting(null);
			setChats((prev) => (prev ? prev.filter((c) => c.id !== id) : prev));
			if (pathname === `/chat/${id}`) router.push("/");
			window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { revision: graphRevision } }));
		},
		[pathname, router, setDeleting, setChats],
	);
}
