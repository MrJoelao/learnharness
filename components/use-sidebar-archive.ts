import { useMemo } from "react";
import type { ChatFolder, ChatDirectoryItem, WorkspaceDirectoryEntry, PluginPageDirectoryEntry } from "@/src/core";
import { getAncestorFolderIds } from "@/components/chat-folder-tree";

/** Everything the sidebar list shows: chats, workspaces and plugin pages. */
export type SidebarItem = ChatDirectoryItem | WorkspaceDirectoryEntry | PluginPageDirectoryEntry;

export function useSidebarArchive(pathname: string, searchParams: { get(name: string): string | null } | null, folders: ChatFolder[], chats: SidebarItem[] | null, archivedFolders: ChatFolder[], archivedChats: SidebarItem[]) {
	const isArchiveRoute = pathname === "/archive";
	const isChatRoute = Boolean(pathname?.startsWith("/chat/"));
	const activePluginId = useMemo(() => {
		if (!pathname?.startsWith("/plugins/")) return null;
		const segment = pathname.slice("/plugins/".length).split("/")[0];
		if (!segment) return null;
		try { return decodeURIComponent(segment); } catch { return segment; }
	}, [pathname]);
	const currentChatId = isChatRoute ? pathname.replace("/chat/", "").split("/")[0] : null;

	const currentArchivedChat = useMemo(() => {
		if (!currentChatId) return null;
		return archivedChats.find((c) => c.id === currentChatId) ?? null;
	}, [currentChatId, archivedChats]);

	const isCurrentChatArchived = Boolean(currentArchivedChat);

	// Segregate active folders and chats so archived items are excluded from Sessions active tree
	const activeFolders = useMemo(() => folders.filter((f) => !f.archivedAt), [folders]);
	const activeChats = useMemo(() => (chats ?? []).filter((c) => !c.archivedAt), [chats]);

	const isCurrentChatActive = useMemo(() => {
		if (!currentChatId) return false;
		if (activeChats.some((c) => c.id === currentChatId)) return true;
		if (chats !== null && !isCurrentChatArchived) return true;
		return false;
	}, [currentChatId, activeChats, chats, isCurrentChatArchived]);

	const isArchiveMode = isArchiveRoute || (isChatRoute && isCurrentChatArchived && !isCurrentChatActive);

	const urlFolderParam = useMemo(() => {
		if (searchParams) return searchParams.get("folder");
		if (typeof window !== "undefined" && window.location?.search !== undefined) {
			return new URLSearchParams(window.location.search).get("folder");
		}
		return null;
	}, [searchParams]);

	const urlViewParam = useMemo(() => {
		if (searchParams) return searchParams.get("view");
		if (typeof window !== "undefined" && window.location?.search !== undefined) {
			return new URLSearchParams(window.location.search).get("view");
		}
		return null;
	}, [searchParams]);

	const urlFromParam = useMemo(() => {
		if (searchParams) return searchParams.get("from");
		if (typeof window !== "undefined" && window.location?.search !== undefined) {
			return new URLSearchParams(window.location.search).get("from");
		}
		return null;
	}, [searchParams]);

	const { selectedArchiveFolderId, isUnorganizedArchivedActive, isAllArchivedActive } = useMemo(() => {
		if (!isArchiveMode) {
			return {
				selectedArchiveFolderId: null,
				isUnorganizedArchivedActive: false,
				isAllArchivedActive: false,
			};
		}

		if (isArchiveRoute) {
			if (urlFolderParam) {
				return {
					selectedArchiveFolderId: urlFolderParam,
					isUnorganizedArchivedActive: false,
					isAllArchivedActive: false,
				};
			}
			if (urlViewParam === "unorganized") {
				return {
					selectedArchiveFolderId: null,
					isUnorganizedArchivedActive: true,
					isAllArchivedActive: false,
				};
			}
			return {
				selectedArchiveFolderId: null,
				isUnorganizedArchivedActive: false,
				isAllArchivedActive: true,
			};
		}

		// isChatRoute && isCurrentChatArchived:
		const hasUrlContext = urlFromParam === "archive" || urlFolderParam !== null || urlViewParam !== null;

		if (hasUrlContext) {
			if (urlFolderParam) {
				return {
					selectedArchiveFolderId: urlFolderParam,
					isUnorganizedArchivedActive: false,
					isAllArchivedActive: false,
				};
			}
			if (urlViewParam === "unorganized") {
				return {
					selectedArchiveFolderId: null,
					isUnorganizedArchivedActive: true,
					isAllArchivedActive: false,
				};
			}
			return {
				selectedArchiveFolderId: null,
				isUnorganizedArchivedActive: false,
				isAllArchivedActive: true,
			};
		}

		// Direct archived-chat URL without context: derive selection from persisted placement:
		// - select the original archived folder if it exists in archived navigation,
		// - Unorganized if folderId === null,
		// - All Archived if the original folder remains active/not represented in Archive tree.
		if (currentArchivedChat) {
			if (currentArchivedChat.folderId === null) {
				return {
					selectedArchiveFolderId: null,
					isUnorganizedArchivedActive: true,
					isAllArchivedActive: false,
				};
			}
			const folderInArchive = archivedFolders.some((f) => f.id === currentArchivedChat.folderId);
			if (folderInArchive) {
				return {
					selectedArchiveFolderId: currentArchivedChat.folderId,
					isUnorganizedArchivedActive: false,
					isAllArchivedActive: false,
				};
			}
			return {
				selectedArchiveFolderId: null,
				isUnorganizedArchivedActive: false,
				isAllArchivedActive: true,
			};
		}

		return {
			selectedArchiveFolderId: null,
			isUnorganizedArchivedActive: false,
			isAllArchivedActive: true,
		};
	}, [
		isArchiveMode,
		isArchiveRoute,
		urlFolderParam,
		urlViewParam,
		urlFromParam,
		currentArchivedChat,
		archivedFolders,
	]);

	const unorganizedArchivedChatsCount = useMemo(() => {
		return archivedChats.filter((c) => !c.folderId).length;
	}, [archivedChats]);

	const archivedFolderIdSet = useMemo(() => new Set(archivedFolders.map((f) => f.id)), [archivedFolders]);

	const archivedRootFolders = useMemo(() => {
		return archivedFolders.filter((f) => f.parentId === null || !archivedFolderIdSet.has(f.parentId));
	}, [archivedFolders, archivedFolderIdSet]);

	// Ancestors to auto-expand for selected folder and selected chat's folder context
	const archivedAncestorsToExpand = useMemo(() => {
		const toExpand = new Set<string>();
		if (selectedArchiveFolderId) {
			for (const id of getAncestorFolderIds(selectedArchiveFolderId, archivedFolders)) {
				toExpand.add(id);
			}
		}
		if (isCurrentChatArchived && currentArchivedChat?.folderId) {
			const chatFolderInArchived = archivedFolders.some((f) => f.id === currentArchivedChat.folderId);
			if (chatFolderInArchived) {
				for (const id of getAncestorFolderIds(currentArchivedChat.folderId, archivedFolders)) {
					toExpand.add(id);
				}
			}
		}
		return toExpand;
	}, [selectedArchiveFolderId, isCurrentChatArchived, currentArchivedChat, archivedFolders]);

	return { activePluginId, activeFolders, activeChats, isArchiveMode, selectedArchiveFolderId, isUnorganizedArchivedActive, isAllArchivedActive, unorganizedArchivedChatsCount, archivedRootFolders, archivedAncestorsToExpand };
}
