import {
	chatFolderIsEmpty,
	chatKey,
	folderIsEmptyV2 as folderIsEmpty,
	pluginPageKey,
	workspaceKey,
	type ChatFolder,
	type ChatListItem,
	type ChatOrganization,
	type ChatOrganizationAction,
	type ItemKey,
	type OrganizationActionV2,
	type OrganizationV2,
	type PluginPageDirectoryEntry,
	type WorkspaceDirectoryEntry,
} from "@/src/core";
import { cn } from "@/lib/utils";
import { getSiblingMoveAction, type MoveTargetItem } from "@/components/chat-organization-interactions";
import { CoverageMenuBlock } from "@/components/extraction-coverage";
import { MenuShell } from "@/components/menu-shell";
import type { useSidebarMenus } from "@/components/use-sidebar-menus";
import type { SidebarItem } from "@/components/use-sidebar-archive";

export function isEligibleSubjectFolder(folderId: string, chats: readonly SidebarItem[] | null): boolean {
	return Boolean(chats?.some((c) => c.kind !== "workspace" && c.kind !== "plugin-page" && c.studyGroupId === folderId));
}

interface SidebarContextMenusProps {
	menus: ReturnType<typeof useSidebarMenus>["contextMenus"];
	chats: SidebarItem[] | null;
	folders: ChatFolder[];
	archivedFolders: ChatFolder[];
	organization: ChatOrganization | OrganizationV2 | null;
	isArchiveMode: boolean;
	executeAction: (
		action: ChatOrganizationAction | OrganizationActionV2,
		priorState?: { organization: ChatOrganization | OrganizationV2; chats: SidebarItem[] },
	) => Promise<boolean>;
	createFolder: (name: string, parentId: string) => Promise<void>;
	onOpenWorkspace: (id: string, target: WorkspaceDirectoryEntry | PluginPageDirectoryEntry | undefined) => void;
	onManageCourse?: (id: string) => void;
	onMoveToCourse?: (id: string, title: string) => void;
	onAddDocumentsToSubject?: (folder: ChatFolder, anchor: HTMLElement | null) => void;
	setRenamingId: (id: string) => void;
	setRenamingFolderId: (id: string) => void;
	setMovingTarget: (target: MoveTargetItem) => void;
	setDeleting: (target: Pick<ChatListItem, "id" | "title">) => void;
	setDeletingWorkspace: (target: WorkspaceDirectoryEntry) => void;
	setDeletingPluginPage: (target: PluginPageDirectoryEntry) => void;
	setDeletingFolder: (target: ChatFolder) => void;
}

export function SidebarContextMenus({
	menus,
	chats,
	folders,
	archivedFolders,
	organization,
	isArchiveMode,
	executeAction,
	createFolder,
	onOpenWorkspace,
	onAddDocumentsToSubject,
	onManageCourse,
	onMoveToCourse,
	setRenamingId,
	setRenamingFolderId,
	setMovingTarget,
	setDeleting,
	setDeletingWorkspace,
	setDeletingPluginPage,
	setDeletingFolder,
}: SidebarContextMenusProps) {
	const {
		ctxChatId,
		ctxAnchorRef,
		ctxWorkspaceId,
		ctxWorkspaceAnchorRef,
		ctxFolderId,
		ctxFolderAnchorRef,
		closeContextMenus,
	} = menus;
	const ctxWorkspaceTarget = ctxWorkspaceId !== null
		? chats?.find((c): c is WorkspaceDirectoryEntry | PluginPageDirectoryEntry => c.id === ctxWorkspaceId && (c.kind === "workspace" || c.kind === "plugin-page"))
		: undefined;

	const renderMoveButtons = (
		kind: Parameters<typeof getSiblingMoveAction>[0],
		id: string,
		testIdPrefix: string,
		canMoveUp: boolean,
		canMoveDown: boolean,
	) => (
		<>
			{([["up", canMoveUp, "Move up"], ["down", canMoveDown, "Move down"]] as const).map(
				([direction, enabled, label]) =>
					enabled && (
						<button
							key={direction}
							type="button"
							data-testid={`${testIdPrefix}-move-${direction}`}
							onClick={() => {
								if (organization && chats) {
									const action = getSiblingMoveAction(kind, id, direction, organization, chats);
									if (action) void executeAction(action, { organization, chats });
								}
								closeContextMenus();
							}}
							className="flex items-center rounded-md px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent cursor-pointer"
						>
							{label}
						</button>
					),
			)}
		</>
	);

	return (
		<>
			{/* Active Session Context Menu */}
			{ctxChatId !== null && (
				<MenuShell
					anchorRef={ctxAnchorRef}
					testid="session-context-menu"
					preferredSide="down"
					menuClass="flex w-52 flex-col gap-0.5 rounded-xl border lh-surface-raised p-2 text-xs"
				>
					<button
						type="button"
						data-testid="ctx-rename"
						onClick={() => {
							setRenamingId(ctxChatId);
							closeContextMenus();
						}}
						className="flex items-center rounded-md px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent cursor-pointer"
					>
						Rename
					</button>
					<button
						type="button"
						data-testid="ctx-move"
						onClick={() => {
							const target = chats?.find((c) => c.id === ctxChatId);
							if (target) {
								setMovingTarget({
									kind: "chat",
									id: target.id,
									title: target.title,
									parentId: target.folderId,
								});
							}
							closeContextMenus();
						}}
						className="flex items-center rounded-md px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent cursor-pointer"
					>
						Move to…
					</button>
					{onMoveToCourse && folders.some((folder) => folder.course && !folder.archivedAt) && (
						<button type="button" data-testid="ctx-move-to-course"
							className="flex items-center rounded-md px-2.5 py-1.5 text-left hover:bg-accent cursor-pointer"
							onClick={() => {
								const target = chats?.find((chat) => chat.id === ctxChatId);
								closeContextMenus();
								if (target) {
									ctxAnchorRef.current?.focus({ preventScroll: true });
									onMoveToCourse(target.id, target.title);
								}
							}}>
							Move to course…
						</button>
					)}
					{(() => {
						const targetChat = chats?.find((c) => c.id === ctxChatId);
						if (!targetChat) return null;
						const siblings = chats?.filter((c) => c.folderId === targetChat.folderId) ?? [];
						const idx = siblings.findIndex((c) => c.id === ctxChatId);
						const canMoveUp = idx > 0;
						const canMoveDown = idx >= 0 && idx < siblings.length - 1;
						return renderMoveButtons("chat", ctxChatId, "ctx", canMoveUp, canMoveDown);
					})()}
					<button
						type="button"
						data-testid="ctx-archive"
						onClick={() => {
							const chatId = ctxChatId;
							closeContextMenus();
							if (organization && chats) {
								void executeAction({ action: "archive", kind: "chat", id: chatId }, { organization, chats });
							}
						}}
						className="flex items-center rounded-md px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent cursor-pointer"
					>
						Archive
					</button>
					<button
						type="button"
						data-testid="ctx-export-md"
						onClick={() => {
							const chatId = ctxChatId;
							closeContextMenus();
							const a = document.createElement("a");
							a.href = `/api/chats/${chatId}/markdown`;
							a.download = "";
							document.body.appendChild(a);
							a.click();
							a.remove();
						}}
						className="flex items-center rounded-md px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent cursor-pointer"
					>
						Export as Markdown…
					</button>
					<button
						type="button"
						data-testid="ctx-delete"
						onClick={() => {
							const target = chats?.find((c) => c.id === ctxChatId);
							if (target) setDeleting(target);
							closeContextMenus();
						}}
						className="flex items-center rounded-md px-2.5 py-1.5 text-left text-destructive transition-colors hover:bg-destructive/10 hover:text-destructive cursor-pointer"
					>
						Delete…
					</button>
					{chats?.some((c) => c.id === ctxChatId && c.kind !== "practice") && (
						<>
							<div className="my-0.5 border-t border-border" aria-hidden="true" />
							<CoverageMenuBlock chatId={ctxChatId} />
						</>
					)}
				</MenuShell>
			)}

			{/* Active Workspace Context Menu */}
			{ctxWorkspaceId !== null && (
				<MenuShell
					anchorRef={ctxWorkspaceAnchorRef}
					testid={ctxWorkspaceTarget?.kind === "plugin-page" ? "plugin-page-context-menu" : "workspace-context-menu"}
					preferredSide="down"
					menuClass="flex w-52 flex-col gap-0.5 rounded-xl border lh-surface-raised p-2 text-xs"
				>
					<button
						type="button"
						data-testid="ctx-open"
						onClick={() => {
							const id = ctxWorkspaceId;
							closeContextMenus();
							onOpenWorkspace(id, ctxWorkspaceTarget);
						}}
						className="flex items-center rounded-md px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent cursor-pointer"
					>
						Open
					</button>
					<button
						type="button"
						data-testid="ctx-rename"
						onClick={() => {
							setRenamingId(ctxWorkspaceId);
							closeContextMenus();
						}}
						className="flex items-center rounded-md px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent cursor-pointer"
					>
						Rename
					</button>
					<button
						type="button"
						data-testid="ctx-move"
						onClick={() => {
							const target = chats?.find((c) => c.id === ctxWorkspaceId);
							if (target) {
								setMovingTarget({
									kind: target.kind === "plugin-page" ? "plugin-page" : "workspace",
									id: target.id,
									title: target.title,
									parentId: target.folderId,
								});
							}
							closeContextMenus();
						}}
						className="flex items-center rounded-md px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent cursor-pointer"
					>
						Move to…
					</button>
					{(() => {
						const target = chats?.find((c) => c.id === ctxWorkspaceId);
						if (!target) return null;
						const siblings = chats?.filter((c) => c.folderId === target.folderId) ?? [];
						const idx = siblings.findIndex((c) => c.id === ctxWorkspaceId);
						const canMoveUp = idx > 0;
						const canMoveDown = idx >= 0 && idx < siblings.length - 1;
						return renderMoveButtons(ctxWorkspaceTarget?.kind === "plugin-page" ? "plugin-page" : "workspace", ctxWorkspaceId, "ctx", canMoveUp, canMoveDown);
					})()}
					<button
						type="button"
						data-testid="ctx-archive"
						onClick={() => {
							const wsId = ctxWorkspaceId;
							closeContextMenus();
							if (organization && chats) {
								void executeAction({ action: "archive", kind: ctxWorkspaceTarget?.kind === "plugin-page" ? "plugin-page" : "workspace", id: wsId }, { organization, chats });
							}
						}}
						className="flex items-center rounded-md px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent cursor-pointer"
					>
						Archive
					</button>
					<button
						type="button"
						data-testid="ctx-delete"
						onClick={() => {
							const target = chats?.find((c) => c.id === ctxWorkspaceId);
							if (target && target.kind === "workspace") setDeletingWorkspace(target);
							else if (target && target.kind === "plugin-page") setDeletingPluginPage(target);
							closeContextMenus();
						}}
						className="flex items-center rounded-md px-2.5 py-1.5 text-left text-destructive transition-colors hover:bg-destructive/10 hover:text-destructive cursor-pointer"
					>
						Delete…
					</button>
				</MenuShell>
			)}

			{/* Folder Context Menu (Active or Archived) */}
			{ctxFolderId !== null && (
				<MenuShell
					anchorRef={ctxFolderAnchorRef}
					testid="folder-context-menu"
					preferredSide="down"
					menuClass="flex w-52 flex-col gap-0.5 rounded-xl border lh-surface-raised p-2 text-xs"
				>
					{(() => {
						const targetFolder =
							folders.find((f) => f.id === ctxFolderId) ??
							archivedFolders.find((f) => f.id === ctxFolderId);
						const isFolderArchived = Boolean(targetFolder?.archivedAt) || isArchiveMode;

						if (isFolderArchived) {
							return (
								<>
									<button
										type="button"
										data-testid="ctx-restore-folder"
										onClick={() => {
											const fId = ctxFolderId;
											closeContextMenus();
											void executeAction(
												{ action: "restore", kind: "folder", id: fId },
												organization && chats ? { organization, chats } : undefined,
											);
										}}
										className="flex items-center rounded-md px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent cursor-pointer"
									>
										{targetFolder?.course ? "Restore course" : "Restore folder"}
									</button>
									<button
										type="button"
										data-testid="ctx-restore-to-folder"
										onClick={() => {
											if (targetFolder) {
												setMovingTarget({
													kind: "folder",
													id: targetFolder.id,
													title: targetFolder.name,
													parentId: null,
													isRestore: true,
												});
											}
											closeContextMenus();
										}}
										className="flex items-center rounded-md px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent cursor-pointer"
									>
										Restore to…
									</button>
									<button
										type="button"
										data-testid="ctx-delete-folder"
										onClick={() => {
											if (targetFolder) setDeletingFolder(targetFolder);
											closeContextMenus();
										}}
										className="flex items-center rounded-md px-2.5 py-1.5 text-left text-destructive transition-colors hover:bg-destructive/10 hover:text-destructive cursor-pointer"
									>
										Delete folder…
									</button>
								</>
							);
						}

						return (
							<>
								{targetFolder?.course && onManageCourse && (
									<button type="button" data-testid="ctx-manage-course"
										className="flex items-center rounded-md px-2.5 py-1.5 text-left hover:bg-accent cursor-pointer"
										onClick={() => {
											closeContextMenus();
											ctxFolderAnchorRef.current?.focus({ preventScroll: true });
											onManageCourse(targetFolder.id);
										}}>
										Manage course…
									</button>
								)}
								{onAddDocumentsToSubject && targetFolder && !targetFolder.course && isEligibleSubjectFolder(ctxFolderId, chats) && (
									<button
										type="button"
										data-testid="ctx-folder-add-documents"
										onClick={() => {
											const anchor = ctxFolderAnchorRef.current;
											onAddDocumentsToSubject(targetFolder, anchor);
											closeContextMenus();
										}}
										className="flex items-center rounded-md px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent cursor-pointer"
									>
										Add documents to subject
									</button>
								)}
								{!targetFolder?.course && (
								<button
									type="button"
									data-testid="ctx-folder-new-subfolder"
									onClick={() => {
										const fId = ctxFolderId;
										closeContextMenus();
										void createFolder("New folder", fId);
									}}
									className="flex items-center rounded-md px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent cursor-pointer"
								>
									New subfolder…
								</button>
								)}
								<button
									type="button"
									data-testid="ctx-folder-rename"
									onClick={() => {
										setRenamingFolderId(ctxFolderId);
										closeContextMenus();
									}}
									className="flex items-center rounded-md px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent cursor-pointer"
								>
									Rename
								</button>
								<button
									type="button"
									data-testid="ctx-folder-move"
									onClick={() => {
										const target = folders.find((f) => f.id === ctxFolderId);
										if (target) {
											setMovingTarget({
												kind: "folder",
												id: target.id,
												title: target.name,
												parentId: target.parentId,
											});
										}
										closeContextMenus();
									}}
									className="flex items-center rounded-md px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent cursor-pointer"
								>
									Move to…
								</button>
								{(() => {
									const target = folders.find((f) => f.id === ctxFolderId);
									if (!target) return null;
									const siblings = folders.filter((f) => f.parentId === target.parentId);
									const idx = siblings.findIndex((f) => f.id === ctxFolderId);
									const canMoveUp = idx > 0;
									const canMoveDown = idx >= 0 && idx < siblings.length - 1;
									return renderMoveButtons("folder", ctxFolderId, "ctx-folder", canMoveUp, canMoveDown);
								})()}
								<button
									type="button"
									data-testid="ctx-folder-archive"
									onClick={() => {
										const fId = ctxFolderId;
										closeContextMenus();
										if (organization && chats) {
											void executeAction({ action: "archive", kind: "folder", id: fId }, { organization, chats });
										}
									}}
									className="flex items-center rounded-md px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent cursor-pointer"
								>
									{targetFolder?.course ? "Archive course" : "Archive folder"}
								</button>
								{!targetFolder?.course && (() => {
									let isFolderEmpty = false;
									if (organization) {
										if (organization.version === 2) {
											const itemKeys = new Set<ItemKey>(
												chats?.map((c) =>
													c.kind === "workspace" ? workspaceKey(c.id) : c.kind === "plugin-page" ? pluginPageKey(c.id) : chatKey(c.id),
												) ?? [],
											);
											isFolderEmpty = folderIsEmpty(organization, ctxFolderId, itemKeys);
										} else {
											const chatIds = new Set(chats?.map((c) => c.id) ?? []);
											isFolderEmpty = chatFolderIsEmpty(organization, ctxFolderId, chatIds);
										}
									}
									return (
										<button
											type="button"
											data-testid="ctx-folder-delete"
											disabled={!isFolderEmpty}
											title={!isFolderEmpty ? "Only empty folders can be removed. Move their entries out first." : undefined}
											onClick={() => {
												const target = folders.find((f) => f.id === ctxFolderId);
												if (target && isFolderEmpty) setDeletingFolder(target);
												closeContextMenus();
											}}
											className={cn(
												"flex items-center rounded-md px-2.5 py-1.5 text-left transition-colors",
												!isFolderEmpty
													? "opacity-40 cursor-not-allowed text-muted-foreground"
													: "text-destructive hover:bg-destructive/10 hover:text-destructive cursor-pointer",
											)}
										>
											Delete folder…
										</button>
									);
								})()}
							</>
						);
					})()}
				</MenuShell>
			)}
		</>
	);
}
