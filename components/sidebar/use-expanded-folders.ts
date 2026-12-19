import { useCallback, useEffect, useState } from "react";
import type { SidebarItem } from "@/components/use-sidebar-archive";
import { getAncestorFolderIds, getChatFolderChain } from "@/components/chat-folder-tree";
import type { ChatFolder, PluginPageDirectoryEntry } from "@/src/core";

type InitialExpansion = {
	expandedFolderIds?: Set<string>;
	archivedFolders?: ChatFolder[];
	archivedChats?: SidebarItem[];
};

function routeItemId(pathname: string | null, prefix: string): string | null {
	return pathname?.startsWith(prefix) ? (pathname.replace(prefix, "").split("/")[0] ?? null) : null;
}

function initialExpandedFolders(pathname: string | null, initial: InitialExpansion): Set<string> {
	const initFolders = initial.archivedFolders ?? [];
	const base = initial.expandedFolderIds
		? new Set(initial.expandedFolderIds)
		: new Set(initFolders.map((f) => f.id));
	const initChatId = routeItemId(pathname, "/chat/");
	const initChat = initChatId ? (initial.archivedChats ?? []).find((c) => c.id === initChatId) : null;
	const initFolderParam =
		(typeof window !== "undefined" && window.location?.search
			? new URLSearchParams(window.location.search).get("folder")
			: null) ?? null;
	const targetFolder = initFolderParam || initChat?.folderId;
	if (targetFolder && initFolders.length > 0) {
		for (const id of getAncestorFolderIds(targetFolder, initFolders)) {
			base.add(id);
		}
	}
	return base;
}

function withAll(prev: Set<string>, ids: Iterable<string>): Set<string> {
	let next: Set<string> | null = null;
	for (const id of ids) {
		if ((next ?? prev).has(id)) continue;
		next ??= new Set(prev);
		next.add(id);
	}
	return next ?? prev;
}

export function useExpandedFolders({
	pathname,
	chats,
	folders,
	activePluginId,
	archivedAncestorsToExpand,
	initial,
}: {
	pathname: string | null;
	chats: SidebarItem[] | null;
	folders: ChatFolder[];
	activePluginId: string | null | undefined;
	archivedAncestorsToExpand: Set<string>;
	initial: InitialExpansion;
}) {
	const [expandedFolderIds, setExpandedFolderIds] = useState<Set<string>>(() =>
		initialExpandedFolders(pathname, initial),
	);

	useEffect(() => {
		if (archivedAncestorsToExpand.size === 0) return;
		setExpandedFolderIds((prev) => withAll(prev, archivedAncestorsToExpand));
	}, [archivedAncestorsToExpand]);

	const toggleFolder = useCallback((folderId: string) => {
		setExpandedFolderIds((prev) => {
			const next = new Set(prev);
			if (next.has(folderId)) next.delete(folderId);
			else next.add(folderId);
			return next;
		});
	}, []);

	// Auto-expand folder chain for the currently active session or workspace
	useEffect(() => {
		const targetId = routeItemId(pathname, "/chat/") ?? routeItemId(pathname, "/workspaces/");
		if (!chats || folders.length === 0) return;
		const item = targetId
			? chats.find((c) => c.id === targetId)
			: activePluginId
				? chats.find((c): c is PluginPageDirectoryEntry => c.kind === "plugin-page" && c.pluginId === activePluginId)
				: undefined;
		if (item?.folderId) {
			const chain = getChatFolderChain(item.folderId, folders);
			setExpandedFolderIds((prev) => withAll(prev, chain));
		}
	}, [pathname, chats, folders, activePluginId]);

	return { expandedFolderIds, setExpandedFolderIds, toggleFolder };
}
