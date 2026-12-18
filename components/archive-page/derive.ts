import { fuzzyScore } from "@/src/core";
import type { ChatFolder } from "@/src/core";
import { getChatFolderChain } from "@/components/chat-folder-tree";
import { ancestorChain, descendantIds } from "./folder-hierarchy";
import type { ArchiveItem, Destination, KindFilter } from "./types";

function scopeChats(
	destination: Destination,
	selectedFolder: ChatFolder | null,
	descendants: ReadonlySet<string>,
	chats: ArchiveItem[],
): ArchiveItem[] {
	if (destination === "unorganized") return chats.filter((c) => !c.folderId);
	if (destination === "folder") {
		if (!selectedFolder) return [];
		return chats.filter((c) => c.folderId && descendants.has(c.folderId));
	}
	return chats;
}

function filterChats(list: ArchiveItem[], kindFilter: KindFilter, query: string): ArchiveItem[] {
	const byKind =
		kindFilter === "all"
			? list
			: list.filter((c) => c.kind === "workspace" || c.kind === "plugin-page" || (("kind" in c && c.kind ? c.kind : "teach") === kindFilter));
	if (!query) return byKind;
	return byKind
		.map((c) => ({ c, score: fuzzyScore(query, c.title) }))
		.filter((r): r is { c: ArchiveItem; score: number } => r.score !== null)
		.sort((a, b) => b.score - a.score)
		.map((r) => r.c);
}

function sortFoldersByQuery(folders: ChatFolder[], query: string): ChatFolder[] {
	if (!query) return folders;
	return [...folders].sort((a, b) => {
		const scoreA = fuzzyScore(query, a.name) ?? -1;
		const scoreB = fuzzyScore(query, b.name) ?? -1;
		if (scoreB !== scoreA) return scoreB - scoreA;
		return a.name.localeCompare(b.name);
	});
}

export type ArchiveViewInput = {
	archivedChats: ArchiveItem[];
	archivedFolders: ChatFolder[];
	activeFolders: ChatFolder[];
	searchQuery: string;
	kindFilter: KindFilter;
	currentFolderId: string | null;
	currentView: string | null;
	scope: FolderScope;
};

export type FolderScope = { selectedFolder: ChatFolder | null; descendants: ReadonlySet<string> };

/** The query-independent part of the view, so search edits do not repeat the hierarchy walk. */
export function folderScope(currentFolderId: string | null, archivedFolders: readonly ChatFolder[]): FolderScope {
	const selectedFolder = currentFolderId ? (archivedFolders.find((f) => f.id === currentFolderId) ?? null) : null;
	return { selectedFolder, descendants: selectedFolder ? descendantIds(selectedFolder, archivedFolders) : new Set<string>() };
}

export type ArchiveView = {
	destination: Destination;
	selectedFolder: ChatFolder | null;
	ancestorFolders: ChatFolder[];
	allKnownFolders: ChatFolder[];
	scopedChats: ArchiveItem[];
	filteredChats: ArchiveItem[];
	sortedArchivedFolders: ChatFolder[];
	sortedChildFolders: ChatFolder[];
	visibleFolderChats: ArchiveItem[];
	isSearchActive: boolean;
	visibleChatsCount: number;
	visibleFoldersCount: number;
};

/** Folders whose own name or contained items match the active search/kind filter. */
function folderMatcher(
	filteredChats: ArchiveItem[],
	archivedFolders: ChatFolder[],
	query: string,
	kindFilter: KindFilter,
) {
	const foldersWithMatches = new Set<string>();
	for (const c of filteredChats) {
		if (!c.folderId) continue;
		foldersWithMatches.add(c.folderId);
		for (const ancestorId of getChatFolderChain(c.folderId, archivedFolders)) foldersWithMatches.add(ancestorId);
	}
	return (folder: ChatFolder): boolean => {
		if (kindFilter === "all" && !query) return true;
		const hasMatchingName = query !== "" && fuzzyScore(query, folder.name) !== null;
		return hasMatchingName || foldersWithMatches.has(folder.id);
	};
}

function mergeFolders(...lists: ChatFolder[][]): ChatFolder[] {
	const byId = new Map<string, ChatFolder>();
	for (const f of lists.flat()) byId.set(f.id, f);
	return Array.from(byId.values());
}

export function deriveArchiveView(input: ArchiveViewInput): ArchiveView {
	const { archivedChats, archivedFolders, activeFolders, kindFilter, currentFolderId, currentView } = input;
	const { selectedFolder, descendants } = input.scope;
	const query = input.searchQuery.trim();
	const isSearchActive = query !== "";
	const destination: Destination = currentFolderId ? "folder" : currentView === "unorganized" ? "unorganized" : "all";

	const scopedChats = scopeChats(destination, selectedFolder, descendants, archivedChats);
	const filteredChats = filterChats(scopedChats, kindFilter, query);
	const isFolderMatching = folderMatcher(filteredChats, archivedFolders, query, kindFilter);

	const sortedArchivedFolders = sortFoldersByQuery(archivedFolders.filter(isFolderMatching), query);
	let sortedChildFolders: ChatFolder[] = [];
	let visibleFolderChats: ArchiveItem[] = [];
	if (selectedFolder) {
		const isChild = (f: ChatFolder) =>
			isSearchActive ? f.id !== selectedFolder.id && descendants.has(f.id) : f.parentId === selectedFolder.id;
		sortedChildFolders = sortFoldersByQuery(archivedFolders.filter((f) => isChild(f) && isFolderMatching(f)), query);
		visibleFolderChats = isSearchActive ? filteredChats : filteredChats.filter((c) => c.folderId === selectedFolder.id);
	}

	return {
		destination,
		selectedFolder,
		ancestorFolders: selectedFolder ? ancestorChain(selectedFolder, archivedFolders) : [],
		allKnownFolders: mergeFolders(activeFolders, archivedFolders),
		scopedChats,
		filteredChats,
		sortedArchivedFolders,
		sortedChildFolders,
		visibleFolderChats,
		isSearchActive,
		visibleChatsCount: destination === "folder" ? visibleFolderChats.length : filteredChats.length,
		visibleFoldersCount: { all: sortedArchivedFolders.length, folder: sortedChildFolders.length, unorganized: 0 }[destination],
	};
}

export function archiveEmptiness(args: {
	loading: boolean;
	totalArchived: number;
	isSearchActive: boolean;
	kindFilter: KindFilter;
	visibleChatsCount: number;
	visibleFoldersCount: number;
}) {
	const isArchiveEmpty = !args.loading && args.totalArchived === 0;
	const noVisibleResults =
		!args.loading && !isArchiveEmpty && args.visibleChatsCount === 0 && args.visibleFoldersCount === 0;
	const isSearchEmpty = noVisibleResults && args.isSearchActive;
	const isFilterEmpty = noVisibleResults && !args.isSearchActive && args.kindFilter !== "all";
	return {
		isArchiveEmpty,
		isSearchEmpty,
		isFilterEmpty,
		showList: !args.loading && !isArchiveEmpty && !isSearchEmpty && !isFilterEmpty,
	};
}
