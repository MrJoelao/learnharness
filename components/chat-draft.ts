export function chatDraftKey(chatId: string): string {
	return `lh:chat-draft:${chatId}`;
}

export function readChatDraft(storage: Pick<Storage, "getItem">, chatId: string): string | null {
	try { return storage.getItem(chatDraftKey(chatId)); } catch { return null; }
}

export function writeChatDraft(storage: Pick<Storage, "setItem" | "removeItem">, chatId: string, value: string): void {
	try {
		if (value) storage.setItem(chatDraftKey(chatId), value);
		else storage.removeItem(chatDraftKey(chatId));
	} catch { /* Storage is best effort; the in-memory draft remains available. */ }
}

export function rawMessageMarkdown(blocks: readonly (string | null | undefined)[]): string {
	return blocks.filter((block): block is string => !!block).join("\n\n");
}
