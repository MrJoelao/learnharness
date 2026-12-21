import {
	fuzzyScore,
	type ChatDirectoryItem,
	type WorkspaceDirectoryEntry,
	type PluginPageDirectoryEntry,
	type DirectoryEntry,
	type ChatFolder,
} from "@/src/core";

export type TreeItem = ChatDirectoryItem | WorkspaceDirectoryEntry | PluginPageDirectoryEntry;
export type ItemKind = "chat" | "workspace" | "plugin-page";

/** Check if a folder or any of its descendant folders contains matching chats. */
export function folderHasMatchingChat(
	folderId: string,
	folders: ChatFolder[],
	chats: (ChatDirectoryItem | DirectoryEntry)[],
	query: string,
): boolean {
	const q = query.trim();
	if (!q) return true;
	// Direct items
	if (chats.some((c) => c.folderId === folderId && fuzzyScore(q, c.title) !== null)) {
		return true;
	}
	// Child folders
	const childFolders = folders.filter((f) => f.parentId === folderId);
	return childFolders.some((child) => folderHasMatchingChat(child.id, folders, chats, q));
}

/** Compute total active chats inside a folder and its descendant subfolders. */
export function getFolderChatCount(
	folderId: string,
	folders: ChatFolder[],
	chats: (ChatDirectoryItem | DirectoryEntry)[],
): number {
	const direct = chats.filter((c) => c.folderId === folderId).length;
	const childFolders = folders.filter((f) => f.parentId === folderId);
	return direct + childFolders.reduce((acc, f) => acc + getFolderChatCount(f.id, folders, chats), 0);
}

/** Collect all ancestor folder IDs for a folder. */
export function getAncestorFolderIds(folderId: string, folders: ChatFolder[]): Set<string> {
	const ancestors = new Set<string>();
	let current = folders.find((f) => f.id === folderId)?.parentId ?? null;
	const seen = new Set<string>();
	while (current !== null && !seen.has(current)) {
		seen.add(current);
		ancestors.add(current);
		current = folders.find((f) => f.id === current)?.parentId ?? null;
	}
	return ancestors;
}

/** Find all ancestor folder IDs for a chat's placement. */
export function getChatFolderChain(chatFolderId: string | null, folders: ChatFolder[]): Set<string> {
	if (!chatFolderId) return new Set();
	const chain = getAncestorFolderIds(chatFolderId, folders);
	chain.add(chatFolderId);
	return chain;
}

/** Returns the human-readable folder path string (e.g. "SO Lab / Assembly") for a chat's folderId. */
export function getFolderPathString(folderId: string | null, folders: ChatFolder[]): string | null {
	if (!folderId) return null;
	const parts: string[] = [];
	let current: string | null = folderId;
	const seen = new Set<string>();
	while (current !== null && !seen.has(current)) {
		seen.add(current);
		const folder = folders.find((f) => f.id === current);
		if (!folder) break;
		parts.unshift(folder.name);
		current = folder.parentId;
	}
	return parts.length > 0 ? parts.join(" / ") : null;
}

/** Indentation metrics for outline list alignment.
 *  A folder row's name starts after its icon (size-4 = 16px) and name margin (ml-1.5 = 6px),
 *  i.e. 22px from the folder's base indentation. Each depth steps by that same 22px, so a
 *  nested folder's icon and a child chat's text both start exactly under the parent's name.
 */
export const TREE_BASE_INDENT = 8;
export const TREE_CHAT_OFFSET = 22;
export const TREE_INDENT_PER_LEVEL = TREE_CHAT_OFFSET;

export function folderPaddingLeft(depth: number): number {
	return TREE_BASE_INDENT + depth * TREE_INDENT_PER_LEVEL;
}

export function chatPaddingLeft(depth: number): number {
	return TREE_BASE_INDENT + depth * TREE_INDENT_PER_LEVEL + TREE_CHAT_OFFSET;
}

export function itemKindOf(item: object): ItemKind {
	const kind = "kind" in item ? item.kind : undefined;
	return kind === "workspace" || kind === "plugin-page" ? kind : "chat";
}

export function byOrder(a: { order?: number }, b: { order?: number }): number {
	return (a.order ?? 0) - (b.order ?? 0);
}

function compareFolders(a: ChatFolder, b: ChatFolder): number {
	if (a.order !== undefined && b.order !== undefined) return a.order - b.order;
	if (a.order !== undefined) return -1;
	if (b.order !== undefined) return 1;
	return a.name.localeCompare(b.name);
}

/** Child folders of `parentId` (null = roots): ordered folders first, then by name. */
export function sortedChildFolders(folders: ChatFolder[], parentId: string | null): ChatFolder[] {
	return folders.filter((f) => f.parentId === parentId).sort(compareFolders);
}

export function sortedChildItems(items: TreeItem[], folderId: string): TreeItem[] {
	return items.filter((c) => c.folderId === folderId).sort(byOrder);
}

export function indentStyle(depth: number | undefined): { paddingLeft: string } | undefined {
	return depth === undefined ? undefined : { paddingLeft: `${chatPaddingLeft(depth)}px` };
}

export function isActivateKey(key: string): boolean {
	return key === "Enter" || key === " ";
}

/** Whether a key press on a focused folder row should toggle it. */
export function keyTogglesFolder(key: string, isOpen: boolean): boolean {
	return isActivateKey(key) || (key === "ArrowRight" && !isOpen) || (key === "ArrowLeft" && isOpen);
}
