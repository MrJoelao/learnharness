import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatDirectoryItem, ChatFolder, PluginPageDirectoryEntry, WorkspaceDirectoryEntry } from "@/src/core";

export function useSidebarMenus() {
	const [ctxChatId, setCtxChatId] = useState<string | null>(null);
	const ctxAnchorRef = useRef<HTMLElement | null>(null);
	const [ctxWorkspaceId, setCtxWorkspaceId] = useState<string | null>(null);
	const ctxWorkspaceAnchorRef = useRef<HTMLElement | null>(null);
	const [ctxFolderId, setCtxFolderId] = useState<string | null>(null);
	const ctxFolderAnchorRef = useRef<HTMLElement | null>(null);
	const [isNewMenuOpen, setIsNewMenuOpen] = useState(false);
	const newMenuAnchorRef = useRef<HTMLButtonElement | null>(null);

	const closeContextMenus = useCallback(() => {
		setCtxChatId(null);
		setCtxWorkspaceId(null);
		setCtxFolderId(null);
		setIsNewMenuOpen(false);
	}, []);

	const openContext = (e: React.MouseEvent<HTMLButtonElement>, chat: ChatDirectoryItem) => {
		e.preventDefault();
		closeContextMenus();
		ctxAnchorRef.current = e.currentTarget;
		setCtxChatId(chat.id);
	};

	const openWorkspaceContext = (e: React.MouseEvent<HTMLButtonElement>, workspace: WorkspaceDirectoryEntry | PluginPageDirectoryEntry) => {
		e.preventDefault();
		closeContextMenus();
		ctxWorkspaceAnchorRef.current = e.currentTarget;
		setCtxWorkspaceId(workspace.id);
	};

	const openFolderContext = (e: React.MouseEvent<HTMLElement>, folder: ChatFolder) => {
		e.preventDefault();
		closeContextMenus();
		ctxFolderAnchorRef.current = e.currentTarget;
		setCtxFolderId(folder.id);
	};

	const isAnyMenuOpen =
		ctxChatId !== null ||
		ctxWorkspaceId !== null ||
		ctxFolderId !== null ||
		isNewMenuOpen;

	useEffect(() => {
		if (!isAnyMenuOpen) return;
		const onPointerDown = (e: PointerEvent) => {
			const target = e.target as Node;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (ctxAnchorRef.current?.contains(target)) return;
			if (ctxWorkspaceAnchorRef.current?.contains(target)) return;
			if (ctxFolderAnchorRef.current?.contains(target)) return;
			if (newMenuAnchorRef.current?.contains(target)) return;
			closeContextMenus();
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.stopPropagation();
				if (isNewMenuOpen) {
					newMenuAnchorRef.current?.focus();
				}
				closeContextMenus();
			}
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [isAnyMenuOpen, isNewMenuOpen, closeContextMenus]);

	return {
		contextMenus: {
			ctxChatId,
			ctxAnchorRef,
			ctxWorkspaceId,
			ctxWorkspaceAnchorRef,
			ctxFolderId,
			ctxFolderAnchorRef,
			closeContextMenus,
		},
		newSessionMenu: { isNewMenuOpen, setIsNewMenuOpen, newMenuAnchorRef },
		openContext,
		openWorkspaceContext,
		openFolderContext,
	};
}
