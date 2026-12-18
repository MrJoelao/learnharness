import { useEffect, useRef } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { SidebarItem } from "@/components/use-sidebar-archive";

type SetChats = Dispatch<SetStateAction<SidebarItem[] | null>>;

function patchChat(setChats: SetChats, id: string, patch: (c: SidebarItem) => SidebarItem) {
	setChats((prev) => (prev ? prev.map((c) => (c.id === id ? patch(c) : c)) : prev));
}

/* Instant rename propagation: chat and workspace renames
   dispatch lh:chat-renamed / lh:workspace-renamed; patch the snapshot
   in place instead of waiting for the 2.5s poll. */
export function useRenameEvents(setChats: SetChats) {
	useEffect(() => {
		const onRenamed = (e: Event) => {
			const { id, title } = (e as CustomEvent<{ id: string; title: string }>).detail;
			patchChat(setChats, id, (c) => ({ ...c, title }));
		};
		window.addEventListener("lh:chat-renamed", onRenamed);
		window.addEventListener("lh:workspace-renamed", onRenamed);
		window.addEventListener("lh:plugin-page-renamed", onRenamed);
		return () => {
			window.removeEventListener("lh:plugin-page-renamed", onRenamed);
			window.removeEventListener("lh:chat-renamed", onRenamed);
			window.removeEventListener("lh:workspace-renamed", onRenamed);
		};
	}, [setChats]);
}

export function useTurnStateSync(chats: SidebarItem[] | null, setChats: SetChats, refresh: () => Promise<void>) {
	const chatsRef = useRef(chats);
	chatsRef.current = chats;
	useEffect(() => {
		const onTurnState = (e: Event) => {
			const { id, running } = (e as CustomEvent<{ id: string; running: boolean }>).detail;
			if (running && !chatsRef.current?.some((c) => c.id === id)) {
				void refresh();
				return;
			}
			patchChat(setChats, id, (c) => ({ ...c, busy: running }));
			if (!running) void refresh();
		};
		window.addEventListener("lh:turn-state", onTurnState);
		return () => window.removeEventListener("lh:turn-state", onTurnState);
	}, [refresh, setChats]);
}
