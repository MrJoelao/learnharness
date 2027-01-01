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
export function useServerRefresh(
	refresh: (options?: { includeArchived?: boolean }) => Promise<void>,
	chats?: SidebarItem[] | null,
	setChats?: Dispatch<SetStateAction<SidebarItem[] | null>>,
	onOrganizationChanged?: () => void,
) {
	const refreshRef = useRef(refresh);
	refreshRef.current = refresh;
	const chatsRef = useRef(chats);
	chatsRef.current = chats;
	const onOrganizationChangedRef = useRef(onOrganizationChanged);
	onOrganizationChangedRef.current = onOrganizationChanged;
	const eventDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const pendingIncludeArchivedRef = useRef(false);
	const pendingOrgChangedRef = useRef(false);
	const scheduleEventRefresh = (includeArchived = true, orgChanged = false) => {
		if (includeArchived) pendingIncludeArchivedRef.current = true;
		if (orgChanged) pendingOrgChangedRef.current = true;
		if (eventDebounceRef.current) clearTimeout(eventDebounceRef.current);
		eventDebounceRef.current = setTimeout(() => {
			eventDebounceRef.current = undefined;
			const shouldIncludeArchived = pendingIncludeArchivedRef.current;
			const shouldNotifyOrgChanged = pendingOrgChangedRef.current;
			pendingIncludeArchivedRef.current = false;
			pendingOrgChangedRef.current = false;
			void refreshRef.current({ includeArchived: shouldIncludeArchived });
			if (shouldNotifyOrgChanged) onOrganizationChangedRef.current?.();
		}, 250);
	};
	const patchChatFlag = (chatId: string | undefined, patch: { busy?: boolean; compacting?: boolean }): boolean => {
		if (!chatId || !setChats || !chatsRef.current?.some((c) => c.id === chatId)) return false;
		setChats((prev) =>
			prev
				? prev.map((c) =>
						c.id === chatId && c.kind !== "workspace" && c.kind !== "plugin-page"
							? { ...c, ...patch }
							: c,
					)
				: prev,
		);
		return true;
	};
	useServerEvent("chats-changed", () => scheduleEventRefresh(false));
	useServerEvent("chat-organization-changed", () => scheduleEventRefresh(true, true));
	useServerEvent("workspaces-changed", () => scheduleEventRefresh(false));
	useServerEvent("turn-started", ({ chatId }) => {
		if (!patchChatFlag(chatId, { busy: true })) scheduleEventRefresh(false);
	});
	useServerEvent("turn-settled", ({ chatId }) => {
		patchChatFlag(chatId, { busy: false });
		scheduleEventRefresh(false);
	});
	useServerEvent("compaction-changed", ({ chatId, running }) => {
		if (!patchChatFlag(chatId, { compacting: running })) scheduleEventRefresh(false);
	});
	useServerResync(() => {
		void refreshRef.current({ includeArchived: true });
		onOrganizationChangedRef.current?.();
	});
	useEffect(
		() => () => {
			if (eventDebounceRef.current) clearTimeout(eventDebounceRef.current);
		},
		[],
	);
}
