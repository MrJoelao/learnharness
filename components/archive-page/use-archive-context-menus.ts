import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import type { ChatFolder } from "@/src/core";
import type { ArchiveItem } from "./types";

type Anchor = { current: HTMLElement | null };

function useDismissOnOutside(active: boolean, chatAnchor: Anchor, folderAnchor: Anchor, close: () => void) {
	useEffect(() => {
		if (!active) return;
		const onPointerDown = (e: PointerEvent) => {
			const target = e.target as Node;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (chatAnchor.current?.contains(target)) return;
			if (folderAnchor.current?.contains(target)) return;
			close();
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.stopPropagation();
				close();
			}
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [active, chatAnchor, folderAnchor, close]);
}

/** Right-click / options menus for archived rows, dismissed by outside click or Escape. */
export function useArchiveContextMenus() {
	const [chatId, setChatId] = useState<string | null>(null);
	const chatAnchorRef = useRef<HTMLElement | null>(null);
	const [folderId, setFolderId] = useState<string | null>(null);
	const folderAnchorRef = useRef<HTMLElement | null>(null);

	const close = useCallback(() => {
		setChatId(null);
		setFolderId(null);
	}, []);

	const open = (e: MouseEvent<HTMLElement>, anchorRef: Anchor, select: () => void) => {
		e.preventDefault();
		e.stopPropagation();
		close();
		anchorRef.current = e.currentTarget;
		select();
	};
	const openChatContext = (e: MouseEvent<HTMLElement>, chat: ArchiveItem) =>
		open(e, chatAnchorRef, () => setChatId(chat.id));
	const openFolderContext = (e: MouseEvent<HTMLElement>, folder: ChatFolder) =>
		open(e, folderAnchorRef, () => setFolderId(folder.id));

	useDismissOnOutside(Boolean(chatId || folderId), chatAnchorRef, folderAnchorRef, close);

	return { chatId, chatAnchorRef, folderId, folderAnchorRef, close, openChatContext, openFolderContext };
}
