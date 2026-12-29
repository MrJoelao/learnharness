"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useSidebarArchive, type SidebarItem } from "@/components/use-sidebar-archive";
import { SidebarArchiveNavigation } from "@/components/sidebar-archive-navigation";
import { SidebarContextMenus } from "@/components/sidebar-context-menus";
import { SidebarFooter } from "@/components/sidebar-footer";
import { ArchiveHeader, ItemsHeader, SidebarTopBar } from "@/components/sidebar/sidebar-header";
import dynamic from "next/dynamic";
import type { CourseDialogSelection } from "@/components/sidebar/course-dialog";
import { SidebarDialogs } from "@/components/sidebar/sidebar-dialogs";
export { timeAgo, SessionStatusMeta, SessionRow, RenameRow, type SessionRowItem } from "@/components/sidebar/session-row";
import { pluginPagePath } from "@/components/sidebar/paths";
import { fetchSnapshotResponses, loadActiveSnapshot, loadArchivedSnapshot } from "@/components/sidebar/load-snapshot";
import { useExpandedFolders } from "@/components/sidebar/use-expanded-folders";
import { useRenameEvents, useTurnStateSync } from "@/components/sidebar/use-chat-list-sync";
import { useArchiveFolderFilter, useChatRestoredEvent, useServerRefresh } from "@/components/sidebar/use-sidebar-events";
import { useScrollHighlightedIntoView, useSidebarShortcuts } from "@/components/sidebar/use-sidebar-keyboard";
import { useSearchKeyDown } from "@/components/sidebar/use-search-key-down";
import {
	useCommitRename,
	useCreateFolder,
	useMoveAndDeleteFolder,
	useOnSessionDeleted,
} from "@/components/sidebar/use-organization-actions";
import { useExecuteAction } from "@/components/sidebar/use-execute-action";
import { treeMutationHandlers } from "@/components/sidebar/tree-handlers";
import { useSidebarMenus } from "@/components/use-sidebar-menus";
import { useSidebarSearch } from "@/components/use-sidebar-search";
import { useSafeRouter } from "@/components/use-safe-router";
import { ChatKeepAliveHost, ChatKeepAliveProvider, useChatKeepAliveActions, useChatKeepAliveState } from "@/components/chat-keep-alive";
import type { ThemeMode, ReviewQueueSummary } from "@/src/core";
import { useCourseReviewCounts } from "@/components/review-today";
import { ColdAssessmentLaunchDialog, type ColdAssessmentTarget } from "@/components/cold-assessment-launcher";
import { TeachBackLaunchDialog, type TeachBackTarget } from "@/components/teach-back-launcher";
import { SessionStarter } from "@/components/start-session";
import {
	PanelLeftOpenIcon,
} from "lucide-react";
import { useActivity } from "@/components/activity-dock";
import { KeyboardShortcuts } from "@/components/keyboard-shortcuts";
import { SettingsDialogProvider, useSettingsDialog } from "@/components/settings/settings-dialog.tsx";
import { useAppearance } from "@/components/settings/appearance";
import { useGeneralSettings } from "@/components/settings/general-settings";
import { Hint } from "@/components/ui/hint";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
	type ChatListItem,
	type ChatDirectoryItem,
	type WorkspaceDirectoryEntry,
	type PluginPageDirectoryEntry,
	type ChatFolder,
	type ChatOrganization,
	type OrganizationV2,
} from "@/src/core";
import {
	OrganizationFeedbackToast,
	type MoveTargetItem,
	type OrganizationFeedback,
} from "@/components/chat-organization-interactions";
import { ChatFolderTree } from "@/components/chat-folder-tree";
import { kbdEventForAction } from "@/src/core";
import { notifySettingsSaved } from "@/components/settings-signal";
import { PluginWidgets } from "@/components/plugins";
import { SetupDialog } from "@/components/setup-dialog";
import { HomeDocumentsProvider } from "@/components/session-documents";
import { LazyTopicSplitOverlay } from "@/components/topic-split-overlay-lazy";
import { HostContentRootContext, HostRouteLifetimeProvider } from "@/components/host-content-root";
import { InteractionLayersProvider, useInteractionLayer } from "@/components/interaction-layers";

/**
 * Toggleable sidebar. At SIDEBAR_AUTOCLOSE and above it sits inline next to
 * the content (no backdrop, no focus theft) and its open state persists
 * across pages (provider lives in the root layout) and reloads
 * (localStorage). Below it the sidebar is a left overlay with a scrim.
 */

const STORAGE_KEY = "lh:sidebar-open";
const NO_ORIGIN_RECT = () => null;

/*
 * Narrow-window behavior: below SIDEBAR_AUTOCLOSE (640px content floor +
 * 288px sidebar) the sidebar is a closed-by-default overlay (up to 288px,
 * scrim behind) instead of a docked column. Its open state lives in memory
 * only and the window is never resized. The saved desktop preference is
 * untouched and applies again at SIDEBAR_AUTOCLOSE and above.
 *
 * Mirrors SIDEBAR_AUTOCLOSE in electron/main.cjs — keep in sync.
 */
import type { ChatGPTControlBridge, NativeSubscriptionControlBridge } from "@/src/core";
import type { UpdateState } from "@/components/settings/update-settings.tsx";
import { FilePathDropZone } from "@/components/file-path-drop-zone";
import type { DesktopUIPreferences } from "@/components/ui-preferences";

const CourseDialog = dynamic(() => import("@/components/sidebar/course-dialog").then((module) => module.CourseDialog));
export const SIDEBAR_AUTOCLOSE = 928;

// Module scope, guarded for SSR (the server has no navigator).
const IS_ELECTRON = typeof navigator !== "undefined" && typeof navigator.userAgent === "string" && navigator.userAgent.includes("Electron");

declare global {
	interface Window {
		/** Preload bridge (electron/preload.cjs) — Electron only, absent in the browser. */
		lh?: {
			/** Read-only host OS; determines the native-control gutter. */
			platform?: string;
			/** Resolve an OS-backed File without copying/uploading its contents. */
			getPathForFile?: (file: File) => string;
			/** Choose one original directory path, without reading its contents. */
			chooseAttachmentFolder?: () => Promise<string | null>;
			/** Open only the app-owned community plugins directory. */
			openPluginsFolder?: () => Promise<void>;
			/** Host-owned device UI preferences. Not a plugin API. */
			uiPreferences?: DesktopUIPreferences;
			/** External Next desktop-dev uses the server's web connections. */
			subscriptionTransport?: "desktop" | "web";
			openSubscriptionBrowser?: (action: string) => Promise<void>;
			chatgpt?: ChatGPTControlBridge;
			subscriptions?: NativeSubscriptionControlBridge;
			/** Optional minimum viewport width in CSS pixels; no argument keeps the sidebar behavior. */
			expandWindow: (minimumCssWidth?: number) => void;
			/** Native chrome follows the appearance (light-mode wave): main sets
			 *  themeSource and repaints the window background / overlay. */
			setAppearance?: (a: { mode: ThemeMode; background: string }) => void;
			/** The zoom truth (owner round 7): subscribes to "lh:zoom" pushes; returns unsubscribe. */
			onZoom?: (cb: (factor: number) => void) => () => void;
			getZoom?: () => Promise<number>;
			/** Observational update events and a snapshot for late subscribers. */
			onUpdateStatus?: (cb: (status: UpdateState) => void) => () => void;
			getUpdateState?: () => Promise<UpdateState>;
			/** Explicit manual check also downloads and stages available updates. */
			checkForUpdates?: () => Promise<void>;
			installUpdate?: () => void;
			onOpenSettings?: (cb: (section: string) => void) => () => void;
		};
	}
}

const SidebarContext = createContext<{ open: boolean; narrow: boolean; requestedOpen: boolean; toggle: () => void; close: () => void }>({
	open: false,
	narrow: false,
	requestedOpen: false,
	toggle: () => {},
	close: () => {},
});

export function useSidebar() {
	return useContext(SidebarContext);
}

export function SidebarProvider({ children }: { children: React.ReactNode }) {
	useEffect(() => {
		const bridge = window.lh?.chatgpt;
		if (!bridge) return;
		const off = bridge.onChange((notifyCatalogReaders) => {
			if (notifyCatalogReaders !== false) notifySettingsSaved("keys");
		});
		notifySettingsSaved("keys"); // cover changes missed before this root-lifetime subscription
		return off;
	}, []);
	// Start closed so server and client first-render agree (no hydration
	// mismatch); the stored value is applied after mount.
	const [open, setOpen] = useState(false);
	const [narrow, setNarrow] = useState(false);
	const [overlayOpen, setOverlayOpen] = useState(false);
	const [mounted, setMounted] = useState(false);

	useEffect(() => {
		// Electron shell detection (merged chrome, 2026-09-17): keys the
		// .lh-electron CSS (app/globals.css) that turns the header bands
		// into the window's drag surface. Post-mount only — server HTML
		// and first client render must agree (no hydration mismatch),
		// and in the plain browser the class never appears.
		if (IS_ELECTRON) {
			document.documentElement.classList.add("lh-electron");
			document.documentElement.dataset.lhPlatform = window.lh?.platform ?? "";
		}

		// THE ZOOM TRUTH (owner round 7, 2026-10-05): ⌘±/⌘0 zoom the UI
		// (Electron zoomFactor) while the native traffic lights stay
		// physical-fixed — the CSS gutter lengths divide by this factor so
		// their RENDERED size never moves. getZoom covers the first-paint
		// race; every later change arrives as an lh:zoom push.
		const setZoomVar = (factor: number) =>
			document.documentElement.style.setProperty("--lh-zoom", String(factor));
		const off = window.lh?.onZoom?.(setZoomVar);
		void window.lh?.getZoom?.().then(setZoomVar);

		const stored = localStorage.getItem(STORAGE_KEY);
		// Default: open (first run introduces the sidebar).
		setOpen(stored === null ? true : stored === "1");
		setMounted(true);
		return () => off?.();
	}, []);

	// Fires only on actual resizes — a boolean compare, no layout work.
	useEffect(() => {
		const onResize = () => {
			const isNarrow = window.innerWidth < SIDEBAR_AUTOCLOSE;
			setNarrow(isNarrow);
			if (!isNarrow) setOverlayOpen(false);
		};
		onResize();
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, []);

	const toggle = useCallback(() => {
		if (narrow) {
			setOverlayOpen((v) => !v);
			return;
		}
		setOpen((v) => {
			localStorage.setItem(STORAGE_KEY, v ? "0" : "1");
			return !v;
		});
	}, [narrow]);
	const close = useCallback(() => setOverlayOpen(false), []);

	// ⌘B: the global shortcut dispatches kbdEventForAction("toggle-sidebar")
	// and the context answers on exactly that name — the shared spelling
	// is the fix for the interlude bug (the listener sat on the pre-
	// convention name "lh:toggle-sidebar" while the dispatcher sent
	// "lh:kbd-toggle-sidebar", so ⌘B silently did nothing; owner
	// 2026-09-25).
	useEffect(() => {
		const event = kbdEventForAction("toggle-sidebar");
		const onToggle = () => toggle();
		window.addEventListener(event, onToggle);
		return () => window.removeEventListener(event, onToggle);
	}, [toggle]);

	return (
		<SidebarContext.Provider value={{ open: narrow ? overlayOpen : open, narrow, requestedOpen: open, toggle, close }}>
			{/* transitions gated on mount: no slide-in flash on page load */}
			<div className={cn("flex h-dvh", mounted && "[&_.sidebar-motion]:transition-[width,margin,opacity]")}>{children}</div>
		</SidebarContext.Provider>
	);
}

const sidebarToggleFootprint = (docked: boolean) => cn("sidebar-motion h-9 shrink-0 duration-(--lh-duration-200)",
	docked ? "w-0 -mr-3" : "w-9 mr-0 lh-closed-toggle");

/** Reserve the toggle's animated width and native traffic-light gutter
 * in a separate paint layer without adding a second control or drag mask. */
export function SidebarToggleSpacer() {
	const { open, narrow } = useSidebar();
	return <span aria-hidden="true" className={sidebarToggleFootprint(open && !narrow)} />;
}

/** Hamburger for page headers — only visible when the sidebar is closed.
 *
 *  Owner, round 6c: the toggle is ALWAYS MOUNTED, owning a slot whose
 *  width+margin animate in LOCKSTEP with the sidebar's own width
 *  transition (same duration-200, same easing, both gated on mount) —
 *  before, it mounted/unmounted in one frame, so its 48px footprint
 *  (button + gap) popped and dragged the title and chips sideways while
 *  the sidebar was still mid-slide. When open the slot is exactly zero
 *  (w-0 -mr-3: width 0, the negative margin cancels the header's gap-3),
 *  so resting layouts are pixel-identical to the old conditional render.
 *  The icon fades with the slot and is clipped by it as it collapses —
 *  no popping in either direction.
 *
 *  `floating` puts it on a plate, for a page whose text scrolls under it.
 *  On macOS the plate also carries the traffic lights (globals.css). */
export function SidebarToggle({ floating = false }: { floating?: boolean }) {
	const { open, narrow, toggle } = useSidebar();
	const docked = open && !narrow;
	const toggleSlot = (
		<span className={cn(sidebarToggleFootprint(docked), "lh-no-drag relative flex overflow-hidden")}>
			<Hint label="Open sidebar" action="toggle-sidebar">
			<Button
				variant="ghost"
				size="icon"
				aria-label="Open sidebar"
				aria-hidden={docked}
				tabIndex={docked ? -1 : 0}
				onClick={toggle}
				className={cn("sidebar-motion duration-(--lh-duration-200)", docked ? "pointer-events-none opacity-0" : "opacity-100")}
			>
				{/* Owner, round 6: size-4, SAME as the close glyph — the toggle
				    must not grow when the sidebar is closed (it did: size-5 here).
				    The small look is the standard, both directions. */}
				<PanelLeftOpenIcon className="size-4" />
			</Button>
			</Hint>
		</span>
	);
	if (!floating) return toggleSlot;
	return <span className="relative flex">
		<span aria-hidden="true" className={cn("lh-sidebar-toggle-plate sidebar-motion absolute rounded-lg border border-border lh-surface-floating duration-(--lh-duration-200)", docked && "opacity-0")} />
		{toggleSlot}
	</span>;
}


function useSafePathname() {
	try {
		const p = usePathname();
		if (p) return p;
	} catch {
		// fallback
	}
	if (typeof window !== "undefined" && window.location?.pathname) {
		return window.location.pathname;
	}
	return "";
}

function useSafeSearchParams() {
	try {
		const sp = useSearchParams();
		if (sp) return sp;
	} catch {
		// fallback
	}
	if (typeof window !== "undefined" && window.location?.search !== undefined) {
		return new URLSearchParams(window.location.search);
	}
	return null;
}

export function SessionsSidebar({
	initialArchivedFolders,
	initialArchivedChats,
	initialExpandedFolderIds,
	initialChats,
	initialFolders,
}: {
	initialArchivedFolders?: ChatFolder[];
	initialArchivedChats?: SidebarItem[];
	initialExpandedFolderIds?: Set<string>;
	initialChats?: SidebarItem[];
	initialFolders?: ChatFolder[];
} = {}) {
	const { open, narrow, toggle, close } = useSidebar();
	const { appearance: { compactSessionList: compact } } = useAppearance();
	const asideRef = useRef<HTMLElement>(null);
	const { activities: activitiesEnabled } = useGeneralSettings();
	const [organization, setOrganization] = useState<ChatOrganization | OrganizationV2 | null>(null);
	const [folders, setFolders] = useState<ChatFolder[]>(initialFolders ?? []);
	const [chats, setChats] = useState<SidebarItem[] | null>(initialChats ?? null);
	const [archivedFolders, setArchivedFolders] = useState<ChatFolder[]>(initialArchivedFolders ?? []);
	const [archivedChats, setArchivedChats] = useState<SidebarItem[]>(initialArchivedChats ?? []);


	const [addDocsState, setAddDocsState] = useState<{
		targetGroupId: string;
		targetGroupName: string;
		files: File[];
	} | null>(null);
	const [courseDialog, setCourseDialog] = useState<CourseDialogSelection | null>(null);
	const [coldAssessmentTarget, setColdAssessmentTarget] = useState<ColdAssessmentTarget | null>(null);
	const [teachBackTarget, setTeachBackTarget] = useState<TeachBackTarget | null>(null);
	const courseReviewCounts = useCourseReviewCounts();
	const courseReviewStarterRef = useRef(new SessionStarter());
	const courseReviewBusyRef = useRef(false);
	const [addDocsSetupOpen, setAddDocsSetupOpen] = useState(false);
	const handleAddDocsModelsNeeded = useCallback(() => setAddDocsSetupOpen(true), []);
	const handleAddDocsClosed = useCallback(() => setAddDocsState(null), []);
	const pathname = useSafePathname();
	const searchParams = useSafeSearchParams();
	const keepAliveActions = useChatKeepAliveActions();
	const keepAliveState = useChatKeepAliveState();

	const { activePluginId, activeFolders, activeChats, isArchiveMode, selectedArchiveFolderId, isUnorganizedArchivedActive, isAllArchivedActive, unorganizedArchivedChatsCount, archivedRootFolders, archivedAncestorsToExpand } = useSidebarArchive(pathname, searchParams, folders, chats, archivedFolders, archivedChats);

	const { query, setQuery, kindFilter, setFilter, shown } = useSidebarSearch(activeChats);
	const { expandedFolderIds, setExpandedFolderIds, toggleFolder } = useExpandedFolders({
		pathname,
		chats,
		folders,
		activePluginId,
		archivedAncestorsToExpand,
		searchActive: query.trim() !== "" && !isArchiveMode,
		initial: {
			expandedFolderIds: initialExpandedFolderIds,
			archivedFolders: initialArchivedFolders,
			archivedChats: initialArchivedChats,
		},
	});

	const [unorganizedExpanded, setUnorganizedExpanded] = useState(true);
	const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
	const router = useSafeRouter();
	const handleReviewCourse = useCallback(async (courseId: string, courseName: string) => {
		if (courseReviewBusyRef.current) return;
		courseReviewBusyRef.current = true;
		try {
			const res = await fetch(`/api/review?courseId=${encodeURIComponent(courseId)}`);
			if (!res.ok) return;
			const data = await res.json() as { queue?: ReviewQueueSummary };
			const batch = data.queue?.batch ?? [];
			if (batch.length === 0) return;
			const target = await courseReviewStarterRef.current.start(
				{
					title: `Review today (${courseName}): practice due concepts`,
					kind: "practice",
					folderId: courseId,
					graphContext: {
						propositions: batch.map((item) => ({ id: item.id, name: item.name, statement: item.statement })),
					},
				},
				fetch,
			);
			router.push(target);
		} catch {
			// Best-effort launch; keep current view on network failure.
		} finally {
			courseReviewBusyRef.current = false;
		}
	}, [router]);
	const { open: openSettings } = useSettingsDialog();

	useArchiveFolderFilter(setSelectedFolderId);

	const newSession = useCallback(
		(mode?: "practice", folderId?: string | null) => {
			const targetFolder = folderId ?? selectedFolderId;
			const params = new URLSearchParams();
			if (mode === "practice") params.set("mode", "practice");
			if (targetFolder) params.set("folderId", targetFolder);
			const qs = params.toString();
			router.push(`/chat/new${qs ? `?${qs}` : ""}`);
		},
		[router, selectedFolderId],
	);

	const isArchiveModeRef = useRef(isArchiveMode);
	isArchiveModeRef.current = isArchiveMode;

	const refreshInFlightRef = useRef(false);
	const refresh = useCallback(async (options?: { includeArchived?: boolean }) => {
		if (refreshInFlightRef.current) return;
		refreshInFlightRef.current = true;
		const includeArchived = (options?.includeArchived ?? true) || isArchiveModeRef.current;
		try {
			const responses = await fetchSnapshotResponses({ includeArchived });
			await loadActiveSnapshot(responses, (active) => {
				setOrganization(active.organization);
				setFolders(active.folders);
				setChats(active.items);
			});
			if (includeArchived) {
				const archived = await loadArchivedSnapshot(responses);
				if (archived) {
					setArchivedFolders(archived.folders);
					setArchivedChats(archived.chats);
				}
			}
		} catch {
			setChats((prev) => prev ?? []);
		} finally {
			refreshInFlightRef.current = false;
		}
	}, []);

	const refreshActiveOnly = useCallback(() => refresh({ includeArchived: false }), [refresh]);
	useChatRestoredEvent(setArchivedChats, refresh);
	const createFolder = useCreateFolder({ selectedFolderId, refresh, setExpandedFolderIds });
	useRenameEvents(setChats);
	useTurnStateSync(chats, setChats, refreshActiveOnly);
	useServerRefresh(refresh, chats, setChats);

	const [kbdIndex, setKbdIndex] = useState<number | null>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);

	const selectChat = (id: string) => {
		setKbdIndex(null);
		keepAliveActions?.selectKeptChat(id);
		router.push(`/chat/${id}`, { scroll: false });
	};
	const onSearchKeyDown = useSearchKeyDown({ query, setQuery, shown }, kbdIndex, setKbdIndex, router, selectChat);

	const [renamingId, setRenamingId] = useState<string | null>(null);
	const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<Pick<ChatListItem, "id" | "title"> | null>(null);
	const [deletingWorkspace, setDeletingWorkspace] = useState<WorkspaceDirectoryEntry | null>(null);
	const [deletingPluginPage, setDeletingPluginPage] = useState<PluginPageDirectoryEntry | null>(null);
	const [deletingFolder, setDeletingFolder] = useState<ChatFolder | null>(null);
	const [movingTarget, setMovingTarget] = useState<MoveTargetItem | null>(null);
	const [feedback, setFeedback] = useState<OrganizationFeedback | null>(null);

	// Auto-dismiss feedback toast
	useEffect(() => {
		if (!feedback) return;
		const timer = setTimeout(() => {
			setFeedback(null);
		}, 6000);
		return () => clearTimeout(timer);
	}, [feedback]);

	const { contextMenus, newSessionMenu, openContext, openWorkspaceContext, openFolderContext } = useSidebarMenus();

	const executeAction = useExecuteAction({ refresh, setOrganization, setFolders, setChats, setFeedback });
	const { handleDestinationMove, confirmDeleteFolder } = useMoveAndDeleteFolder({
		movingTarget,
		setMovingTarget,
		deletingFolder,
		setDeletingFolder,
		executeAction,
		organization,
		chats,
	});
	const treeMutations = treeMutationHandlers(executeAction, organization, chats, setRenamingFolderId);
	const commitRename = useCommitRename(chats, setChats, setRenamingId);
	const onDeleted = useOnSessionDeleted({ pathname, router, setDeleting, setChats });

	useSidebarShortcuts({ open, toggle, pathname, router, activitiesEnabled, searchRef });
	useScrollHighlightedIntoView(kbdIndex, shown, listRef);

	useEffect(() => {
		if (!open) return;
		void refresh();
	}, [open, refresh]);

	// Pre-warm the /chat/[id] route bundle (and dev compilation) once the
	// sidebar's first chat list arrives on non-chat routes, so opening the
	// first chat after startup does not wait for cold chunk downloads.
	const prewarmedChatRouteRef = useRef(false);
	useEffect(() => {
		if (prewarmedChatRouteRef.current || !chats?.length) return;
		if (pathname?.startsWith("/chat/")) {
			prewarmedChatRouteRef.current = true;
			return;
		}
		const firstChat = chats.find((item) => item.kind !== "workspace" && item.kind !== "plugin-page");
		if (!firstChat) return;
		prewarmedChatRouteRef.current = true;
		const warm = () => {
			router.prefetch(`/chat/${firstChat.id}`);
			// Preload the Chat client chunk on idle (keeps "/" initial bundle slim
			// while ensuring the first chat open never blocks on downloading chat.tsx).
			void import("@/components/chat").catch(() => {});
		};
		if (typeof window !== "undefined" && "requestIdleCallback" in window) {
			const id = window.requestIdleCallback(warm, { timeout: 600 });
			return () => window.cancelIdleCallback(id);
		}
		const timer = setTimeout(warm, 150);
		return () => clearTimeout(timer);
	}, [chats, pathname, router]);

	const prefetchListItem = useCallback((target: EventTarget | null) => {
		const el = target instanceof HTMLElement ? target : null;
		const wsId = el?.closest<HTMLElement>("[data-workspace-id]")?.dataset.workspaceId;
		if (wsId) {
			router.prefetch(`/workspaces/${wsId}`);
			return;
		}
		const ppId = el?.closest<HTMLElement>("[data-plugin-page-id]")?.dataset.pluginPageId;
		if (ppId) {
			const page = chats?.find((c): c is PluginPageDirectoryEntry => c.kind === "plugin-page" && c.id === ppId);
			if (page) router.prefetch(pluginPagePath(page));
		}
	}, [chats, router]);

	// Successful navigation (links, Back/Forward) closes the narrow overlay.
	const navigationKey = `${pathname}?${searchParams?.toString() ?? ""}`;
	useEffect(() => { close(); }, [navigationKey, close]);

	return (
		<>
		{narrow && open && <SidebarOverlayLayer rootRef={asideRef} close={close} />}
		<aside
			ref={asideRef}
			data-sidebar=""
			className={cn("sidebar-motion overflow-hidden duration-(--lh-duration-200)", narrow ? "fixed inset-y-0 left-0 z-40 max-w-full" : "shrink-0", open ? "w-72" : "w-0")}
			aria-hidden={!open}
			inert={narrow && !open}
		>
			<div data-glass="sidebar" className="flex h-full w-72 flex-col border-r bg-background">
				<SidebarTopBar onClose={toggle} />

				{isArchiveMode ? (
					<ArchiveHeader count={archivedChats.length + archivedFolders.length} />
				) : (
					<ItemsHeader
						onNewFolder={() => {
							const parent = folders.find((folder) => folder.id === selectedFolderId);
							void createFolder("New folder", parent?.course ? parent.parentId : selectedFolderId);
						}}
						onNewCourse={() => setCourseDialog({ kind: "create", requestId: crypto.randomUUID() })}
						searchRef={searchRef}
						query={query}
						setQuery={setQuery}
						resetKbdIndex={() => setKbdIndex(null)}
						onSearchKeyDown={onSearchKeyDown}
						kindFilter={kindFilter}
						setFilter={setFilter}
					/>
				)}

				<div
					ref={listRef}
					className="flex-1 overflow-y-auto overscroll-contain p-2"
					onPointerOver={(e) => prefetchListItem(e.target)}
					onFocus={(e) => prefetchListItem(e.target)}
				>
					{isArchiveMode ? (
						<SidebarArchiveNavigation
							archivedFolders={archivedFolders}
							archivedChats={archivedChats}
							archivedRootFolders={archivedRootFolders}
							expandedFolderIds={expandedFolderIds}
							selectedArchiveFolderId={selectedArchiveFolderId}
							isAllArchivedActive={isAllArchivedActive}
							isUnorganizedArchivedActive={isUnorganizedArchivedActive}
							unorganizedArchivedChatsCount={unorganizedArchivedChatsCount}
							onSelectFolder={(folderId) => {
								router.push(`/archive?folder=${folderId}`);
								window.dispatchEvent(
									new CustomEvent("lh:archive-select-folder", { detail: { folderId } }),
								);
							}}
							toggleFolder={toggleFolder}
							openFolderContext={openFolderContext}
						/>
					) : chats === null ? (
						<div className="px-2 py-4 text-xs text-muted-foreground">Loading…</div>
					) : (
						<ChatFolderTree
							folders={activeFolders}
							chats={shown ? shown.filter((item): item is ChatDirectoryItem => item.kind !== "workspace" && item.kind !== "plugin-page") : []}
							items={shown ?? []}
							orderingItems={activeChats}
							activeChatId={keepAliveState?.activeChatId ?? (pathname?.startsWith("/chat/") ? pathname.replace("/chat/", "") : null)}
							activeWorkspaceId={pathname?.startsWith("/workspaces/") ? pathname.replace("/workspaces/", "").split("/")[0] : null}
							activePluginId={activePluginId}
							kbdChatId={kbdIndex !== null && shown && kbdIndex < shown.length ? shown[kbdIndex]!.id : null}
							expandedFolderIds={expandedFolderIds}
							onToggleFolder={toggleFolder}
							onSelectChat={selectChat}
							onSelectWorkspace={(id) => {
								setKbdIndex(null);
								keepAliveActions?.clearOptimistic();
								router.push(`/workspaces/${id}`);
							}}
							onContextMenuChat={openContext}
							onContextMenuWorkspace={openWorkspaceContext}
							onSelectPluginPage={(page) => {
								setKbdIndex(null);
								keepAliveActions?.clearOptimistic();
								router.push(pluginPagePath(page));
							}}
							onContextMenuPluginPage={openWorkspaceContext}
							onNewSessionInFolder={(fId) => newSession(undefined, fId)}
							onFolderContextMenu={openFolderContext}
							selectedFolderId={selectedFolderId}
							onSelectFolder={setSelectedFolderId}
							onRenameFolder={setRenamingFolderId}
							onRenameChat={setRenamingId}
							renamingId={renamingId}
							onCommitRename={commitRename}
							onCancelRename={() => setRenamingId(null)}
							organization={organization}
							renamingFolderId={renamingFolderId}
							onCommitFolderRename={treeMutations.onCommitFolderRename}
							onCancelFolderRename={() => setRenamingFolderId(null)}
							onMoveItem={treeMutations.onMoveItem}
							onReorderSiblings={treeMutations.onReorderSiblings}
							isSearchActive={query.trim() !== ""}
							searchQuery={query}
							unorganizedExpanded={unorganizedExpanded}
							onToggleUnorganized={() => setUnorganizedExpanded((v) => !v)}
							emptyMessage={query.trim() ? "No titles match." : "No items yet."}
							compact={compact}
							courseReviewCounts={courseReviewCounts}
							onReviewCourse={(courseId, courseName) => void handleReviewCourse(courseId, courseName)}
							onColdAssessmentCourse={(courseId, courseName) => setColdAssessmentTarget({ kind: "course", courseId, label: courseName })}
							onTeachBackCourse={(courseId, courseName, lessons) => setTeachBackTarget({ kind: "course", courseId, label: courseName, lessons })}
						/>
					)}
				</div>

				{/* Feedback status / toast with undo */}
				<OrganizationFeedbackToast
					feedback={feedback}
					onDismiss={() => setFeedback(null)}
				/>

				<ActivitySidebarFooter
					newSessionMenu={newSessionMenu}
					activitiesEnabled={activitiesEnabled}
					pathname={pathname}
					isArchiveMode={isArchiveMode}
					onNewSession={newSession}
					onStartPractice={() => router.push("/chat/new?mode=practice")}
					onOpenArchive={() => router.push("/archive")}
					openSettings={openSettings}
				/>
			</div>

			<SidebarContextMenus
				menus={contextMenus}
				chats={chats}
				folders={folders}
				archivedFolders={archivedFolders}
				organization={organization}
				isArchiveMode={isArchiveMode}
				executeAction={executeAction}
				createFolder={createFolder}
				onOpenWorkspace={(id, target) => {
					router.push(target?.kind === "plugin-page" ? pluginPagePath(target) : `/workspaces/${id}`);
				}}
				onManageCourse={(courseId) => setCourseDialog({ kind: "manage", courseId })}
				setRenamingId={setRenamingId}
				setRenamingFolderId={setRenamingFolderId}
				setMovingTarget={setMovingTarget}
				setDeleting={setDeleting}
				setDeletingWorkspace={setDeletingWorkspace}
				setDeletingPluginPage={setDeletingPluginPage}
				setDeletingFolder={setDeletingFolder}
			/>

			{courseDialog && (
				<CourseDialog key={courseDialog.kind} selection={courseDialog} folders={folders}
					onClose={() => setCourseDialog(null)}
					onChanged={async (courseId) => {
						setExpandedFolderIds((previous) => new Set([...previous, courseId]));
						await refresh();
						if (courseDialog.kind === "create") setFeedback({ type: "success", message: "Course created." });
					}}
					onProposeTopics={(folder, files) => setAddDocsState({
						targetGroupId: folder.id, targetGroupName: folder.name, files,
					})}
				/>
			)}

			{coldAssessmentTarget && (
				<ColdAssessmentLaunchDialog
					target={coldAssessmentTarget}
					onClose={() => setColdAssessmentTarget(null)}
				/>
			)}
			{teachBackTarget && (
				<TeachBackLaunchDialog
					target={teachBackTarget}
					onClose={() => setTeachBackTarget(null)}
				/>
			)}

			<SidebarDialogs
				folders={folders}
				organization={organization}
				pathname={pathname}
				router={router}
				setChats={setChats}
				movingTarget={movingTarget}
				setMovingTarget={setMovingTarget}
				onMove={handleDestinationMove}
				deletingFolder={deletingFolder}
				setDeletingFolder={setDeletingFolder}
				onConfirmDeleteFolder={confirmDeleteFolder}
				deleting={deleting}
				setDeleting={setDeleting}
				onSessionDeleted={(id, mode, graphRevision) => {
					keepAliveActions?.evictChat(id);
					onDeleted(id, mode, graphRevision);
				}}
				deletingPluginPage={deletingPluginPage}
				setDeletingPluginPage={setDeletingPluginPage}
				deletingWorkspace={deletingWorkspace}
				setDeletingWorkspace={setDeletingWorkspace}
			/>

			{addDocsState && (
				<LazyTopicSplitOverlay
					open
					mode="add"
					targetGroupId={addDocsState.targetGroupId}
					targetGroupName={addDocsState.targetGroupName}
					files={addDocsState.files}
					instructions=""
					origin={null}
					getOriginRect={NO_ORIGIN_RECT}
					onModelsNeeded={handleAddDocsModelsNeeded}
					onCloseComplete={handleAddDocsClosed}
				/>
			)}

			<SetupDialog
				open={addDocsSetupOpen}
				onClose={() => setAddDocsSetupOpen(false)}
				onDone={() => setAddDocsSetupOpen(false)}
			/>
		</aside>
		</>
	);
}

/** Scrim + Escape ownership while the narrow sidebar overlay is open. */
export function SidebarOverlayLayer({ rootRef, close }: { rootRef: React.RefObject<HTMLElement | null>; close: () => void }) {
	useInteractionLayer({ kind: "view", enabled: true, rootRef, onClose: () => { close(); return "closed"; } });
	const opener = useRef<HTMLElement | null>(null);
	const live = useRef(false);
	useLayoutEffect(() => {
		const aside = rootRef.current;
		if (!aside?.parentElement) return;
		live.current = true;
		opener.current ??= document.activeElement instanceof HTMLElement ? document.activeElement : null;
		const behind = [...aside.parentElement.children].filter((el) => el !== aside && el.getAttribute("data-testid") !== "sidebar-backdrop" && !el.hasAttribute("inert"));
		for (const el of behind) el.setAttribute("inert", "");
		aside.querySelector<HTMLElement>("button, a[href], input, [tabindex]:not([tabindex='-1'])")?.focus();
		return () => {
			live.current = false;
			for (const el of behind) el.removeAttribute("inert");
			// After the commit (React restores its own pre-commit focus at the end
			// of it) and only on a real unmount, not a Strict Mode effect replay.
			queueMicrotask(() => {
				if (live.current) return;
				const target = opener.current;
				opener.current = null;
				if (target?.isConnected && target !== document.body) target.focus();
			});
		};
	}, [rootRef]);
	return <div data-testid="sidebar-backdrop" aria-hidden="true" className="lh-scrim fixed inset-0 z-30" onClick={close} />;
}

function AppShellContent({ children, onContentRoot }: { children: React.ReactNode; onContentRoot: (el: HTMLElement | null) => void }) {
	const keepAliveState = useChatKeepAliveState();
	const showingKept = keepAliveState?.showingKeptChat ?? false;
	return (
		<FilePathDropZone className="relative isolate min-h-dvh min-w-0 flex-1" onContentRoot={onContentRoot}>
			<ChatKeepAliveHost />
			<div className={showingKept ? "hidden" : "contents"}>{children}</div>
		</FilePathDropZone>
	);
}

/** The app frame: sidebar inline + content. Rendered once in the root layout. */
export function AppShell({ children }: { children: React.ReactNode }) {
	const [contentRoot, setContentRoot] = useState<HTMLElement | null>(null);
	const pathname = usePathname();
	return (
		<HostRouteLifetimeProvider pathname={pathname}>
		<HostContentRootContext.Provider value={contentRoot}>
		<InteractionLayersProvider><SettingsDialogProvider>
		<HomeDocumentsProvider>
		<ChatKeepAliveProvider pathname={pathname}>
			<SessionsSidebar />
			<AppShellContent onContentRoot={setContentRoot}>{children}</AppShellContent>
			{/* The single document-level keydown listener (keyboard wave A) —
			    after the content in the tree, but it's window-level so order only
			    matters for the events it dispatches, never for DOM priority. */}
			<KeyboardShortcuts />
			<PluginWidgets />
		</ChatKeepAliveProvider>
		</HomeDocumentsProvider>
		</SettingsDialogProvider></InteractionLayersProvider>
		</HostContentRootContext.Provider>
		</HostRouteLifetimeProvider>
	);
}

function ActivitySidebarFooter(props: Omit<React.ComponentProps<typeof SidebarFooter>, "hasActiveJobs">) {
	const { feed: activityFeed } = useActivity();
	const hasActiveJobs = (activityFeed?.jobs?.length ?? 0) > 0 || (activityFeed?.extractions?.length ?? 0) > 0;
	return <SidebarFooter {...props} hasActiveJobs={hasActiveJobs} />;
}
