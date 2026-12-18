import { useEffect, useRef } from "react";
import type { Dispatch, SetStateAction } from "react";
import { useServerEvent, useServerResync } from "@/components/server-events";
import type { SidebarItem } from "@/components/use-sidebar-archive";

/** Archive page / sidebar filter the archive tree by folder. */
export function useArchiveFolderFilter(setSelectedFolderId: (id: string | null) => void) {
	useEffect(() => {
		const onFolderFiltered = (e: Event) => {
			const { folderId } = (e as CustomEvent<{ folderId: string | null }>).detail ?? {};
			setSelectedFolderId(folderId === "all" ? null : folderId ?? null);
		};
		window.addEventListener("lh:archive-folder-filtered", onFolderFiltered);
		return () => window.removeEventListener("lh:archive-folder-filtered", onFolderFiltered);
	}, [setSelectedFolderId]);
}

export function useChatRestoredEvent(
	setArchivedChats: Dispatch<SetStateAction<SidebarItem[]>>,
	refresh: () => Promise<void>,
) {
	useEffect(() => {
		const onChatRestored = (e: Event) => {
			const { id } = (e as CustomEvent<{ id: string }>).detail ?? {};
			if (!id) return;
			setArchivedChats((prev) => prev.filter((c) => c.id !== id));
			void refresh();
		};
		window.addEventListener("lh:chat-restored", onChatRestored);
		return () => window.removeEventListener("lh:chat-restored", onChatRestored);
	}, [refresh, setArchivedChats]);
}

/** Debounced refresh on server-pushed changes, plus an immediate one after a resync. */
export function useServerRefresh(refresh: () => Promise<void>) {
	const refreshRef = useRef(refresh);
	refreshRef.current = refresh;
	const eventDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const scheduleEventRefresh = () => {
		if (eventDebounceRef.current) clearTimeout(eventDebounceRef.current);
		eventDebounceRef.current = setTimeout(() => {
			eventDebounceRef.current = undefined;
			void refreshRef.current();
		}, 250);
	};
	useServerEvent("chats-changed", scheduleEventRefresh);
	useServerEvent("chat-organization-changed", scheduleEventRefresh);
	useServerEvent("workspaces-changed", scheduleEventRefresh);
	useServerEvent("turn-started", scheduleEventRefresh);
	useServerEvent("turn-settled", scheduleEventRefresh);
	useServerEvent("compaction-changed", scheduleEventRefresh);
	useServerResync(() => void refreshRef.current());
	useEffect(
		() => () => {
			if (eventDebounceRef.current) clearTimeout(eventDebounceRef.current);
		},
		[],
	);
}
