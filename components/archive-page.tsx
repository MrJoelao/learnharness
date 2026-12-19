"use client";

import { useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useSafeRouter } from "@/components/use-safe-router";
import type { ChatDirectoryItem, ChatFolder } from "@/src/core";
import type { MoveTargetItem } from "@/components/chat-organization-interactions";
import { ArchiveContextMenus } from "./archive-page/archive-context-menus";
import { ArchiveDialogs } from "./archive-page/archive-dialogs";
import { ArchiveEmpty, ArchiveLoading, FilterNoResults, SearchNoResults } from "./archive-page/archive-empty-states";
import { AllArchivedList, UnorganizedList } from "./archive-page/archive-lists";
import { ArchiveToolbar } from "./archive-page/archive-toolbar";
import { ArchiveTopBar } from "./archive-page/archive-top-bar";
import { archiveEmptiness, deriveArchiveView, folderScope } from "./archive-page/derive";
import { searchPlaceholder } from "./archive-page/labels";
import { FolderNotFound, FolderView } from "./archive-page/folder-view";
import type { ArchiveItem, ArchiveRowEnv, KindFilter, PendingDelete } from "./archive-page/types";
import { useArchiveActions } from "./archive-page/use-archive-actions";
import { useArchiveContextMenus } from "./archive-page/use-archive-context-menus";
import { useArchiveData } from "./archive-page/use-archive-data";
import { useArchiveLocation } from "./archive-page/use-archive-location";
import { useArchiveMotion } from "./archive-page/use-archive-motion";

export function ArchivePage({
	initialLoading = false,
	initialFolders,
	initialChats,
	initialItems,
	initialActiveFolders,
	initialSearchQuery,
	initialKindFilter,
}: {
	initialLoading?: boolean;
	initialFolders?: ChatFolder[];
	initialChats?: ChatDirectoryItem[];
	initialItems?: ArchiveItem[];
	initialActiveFolders?: ChatFolder[];
	initialSearchQuery?: string;
	initialKindFilter?: KindFilter;
} = {}) {
	const router = useSafeRouter();
	const data = useArchiveData({
		loading: initialLoading,
		folders: initialFolders,
		items: initialItems ?? initialChats,
		activeFolders: initialActiveFolders,
	});
	const { archivedFolders, archivedChats, activeFolders, organization, loading } = data;
	const { pageRef, recordMotion } = useArchiveMotion(archivedFolders, archivedChats);
	const { searchQuery, setSearchQuery, kindFilter, setKindFilter, currentFolderId, currentView } = useArchiveLocation(
		router,
		{ searchQuery: initialSearchQuery, kindFilter: initialKindFilter },
	);
	const { executeAction, restoreItem, feedback, dismissFeedback } = useArchiveActions({
		refresh: data.refresh,
		recordMotion,
		organization,
		archivedChats,
	});
	const menus = useArchiveContextMenus();
	const [movingTarget, setMovingTarget] = useState<MoveTargetItem | null>(null);
	const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
	const searchInputRef = useRef<HTMLInputElement>(null);

	const scope = useMemo(() => folderScope(currentFolderId, archivedFolders), [currentFolderId, archivedFolders]);
	const view = useMemo(
		() => deriveArchiveView({ archivedChats, archivedFolders, activeFolders, searchQuery, kindFilter, currentFolderId, currentView, scope }),
		[archivedChats, archivedFolders, activeFolders, searchQuery, kindFilter, currentFolderId, currentView, scope],
	);
	const { destination, selectedFolder, filteredChats, sortedArchivedFolders, sortedChildFolders, visibleFolderChats } = view;
	const { isArchiveEmpty, isSearchEmpty, isFilterEmpty, showList } = archiveEmptiness({
		loading,
		totalArchived: archivedChats.length + archivedFolders.length,
		isSearchActive: view.isSearchActive,
		kindFilter,
		visibleChatsCount: view.visibleChatsCount,
		visibleFoldersCount: view.visibleFoldersCount,
	});

	const env: ArchiveRowEnv = {
		archivedFolders,
		archivedChats,
		allKnownFolders: view.allKnownFolders,
		currentFolderId,
		currentView,
		navigate: (href) => router.push(href),
		openChatContext: menus.openChatContext,
		openFolderContext: menus.openFolderContext,
	};
	const restoreFolder = (id: string) => restoreItem({ kind: "folder", id });
	const clearSearch = () => {
		setSearchQuery("");
		searchInputRef.current?.focus();
	};
	const clearSearchAndKind = () => {
		setKindFilter("all");
		clearSearch();
	};
	const removeArchivedItem = (id: string) => {
		setPendingDelete(null);
		data.setArchivedChats((prev) => prev.filter((c) => c.id !== id));
	};

	return (
		<main ref={pageRef} data-testid="archive-page" className="flex h-dvh flex-col bg-background">
			<ArchiveTopBar
				destination={destination}
				loading={loading}
				itemCount={destination === "all" ? archivedChats.length : view.scopedChats.length}
				selectedFolder={selectedFolder}
				ancestorFolders={view.ancestorFolders}
			/>

			<div className={cn("flex-1 overflow-y-auto px-6 py-6 max-w-5xl w-full mx-auto", isArchiveEmpty && "flex flex-col")}>
				{!isArchiveEmpty && (
					<ArchiveToolbar
						searchInputRef={searchInputRef}
						searchQuery={searchQuery}
						placeholder={searchPlaceholder(destination, selectedFolder)}
						kindFilter={kindFilter}
						onSearchChange={setSearchQuery}
						onClearSearch={clearSearch}
						onKindChange={setKindFilter}
					/>
				)}

				{loading && <ArchiveLoading />}
				{isArchiveEmpty && <ArchiveEmpty />}
				{isSearchEmpty && (
					<SearchNoResults
						query={searchQuery}
						kindFilter={kindFilter}
						onClearSearch={clearSearch}
						onClearAll={clearSearchAndKind}
					/>
				)}
				{isFilterEmpty && <FilterNoResults onClear={() => setKindFilter("all")} />}

				{showList && (
					<>
						{destination === "all" && (
							<AllArchivedList folders={sortedArchivedFolders} chats={filteredChats} env={env} />
						)}
						{destination === "unorganized" && <UnorganizedList chats={filteredChats} env={env} />}
						{destination === "folder" && (
							selectedFolder ? (
								<FolderView
									folder={selectedFolder}
									childFolders={sortedChildFolders}
									chats={visibleFolderChats}
									env={env}
									onRestoreFolder={restoreFolder}
								/>
							) : (
								<FolderNotFound />
							)
						)}
					</>
				)}
			</div>

			<ArchiveContextMenus
				menus={menus}
				archivedChats={archivedChats}
				archivedFolders={archivedFolders}
				restoreItem={restoreItem}
				setMovingTarget={setMovingTarget}
				setPendingDelete={setPendingDelete}
			/>

			<ArchiveDialogs
				movingTarget={movingTarget}
				onCloseMove={() => setMovingTarget(null)}
				onMove={(destinationParentId) => {
					if (!movingTarget) return;
					setMovingTarget(null);
					restoreItem(movingTarget, { targetParentId: destinationParentId });
				}}
				activeFolders={activeFolders}
				organization={organization}
				pendingDelete={pendingDelete}
				onClosePendingDelete={() => setPendingDelete(null)}
				onItemDeleted={removeArchivedItem}
				onConfirmDeleteFolder={(folder) => {
					setPendingDelete(null);
					void executeAction({ action: "delete-folder", id: folder.id });
				}}
				feedback={feedback}
				onDismissFeedback={dismissFeedback}
			/>
		</main>
	);
}
