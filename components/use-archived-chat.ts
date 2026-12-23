import { useCallback, useRef, useState } from "react";
import type { useSafeRouter } from "@/components/use-safe-router";

export function useArchivedChat(chatId: string, initialIsArchived: boolean, router: ReturnType<typeof useSafeRouter>) {
	const [isArchived, setIsArchived] = useState(initialIsArchived);
	const [restoring, setRestoring] = useState(false);
	const restores = useRef(0);
	/** Adopts a record read's flag, unless a restore overtook the read. Returns what holds. */
	const beginArchivedRead = useCallback(() => {
		const at = restores.current;
		return (archived: boolean) => {
			const holds = archived && at === restores.current;
			setIsArchived(holds);
			return holds;
		};
	}, []);
	/** Resolves to true once the chat is restored. */
	const restoreArchivedChat = async () => {
		setRestoring(true);
		try {
			const response = await fetch("/api/chats/organization", {
				method: "POST", headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "restore", kind: "chat", id: chatId }),
			});
			if (!response.ok) return false;
			restores.current++;
			setIsArchived(false);
			window.dispatchEvent(new CustomEvent("lh:chat-restored", { detail: { id: chatId } }));
			window.dispatchEvent(new CustomEvent("lh:chat-organization-changed"));
			const params = new URLSearchParams(window.location.search);
			params.delete("from"); params.delete("folder"); params.delete("view");
			router.replace(`/chat/${chatId}${params.size ? `?${params}` : ""}`);
			return true;
		} finally { setRestoring(false); }
	};
	return { isArchived, restoring, restoreArchivedChat, beginArchivedRead };
}
