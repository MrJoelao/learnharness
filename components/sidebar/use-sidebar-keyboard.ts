import { useEffect } from "react";
import type { RefObject } from "react";
import type { SidebarItem } from "@/components/use-sidebar-archive";
import type { useSafeRouter } from "@/components/use-safe-router";

type Router = ReturnType<typeof useSafeRouter>;

/** Window-level shortcuts: focus search, toggle archive / activities. */
export function useSidebarShortcuts({
	open,
	toggle,
	pathname,
	router,
	activitiesEnabled,
	searchRef,
}: {
	open: boolean;
	toggle: () => void;
	pathname: string | null;
	router: Router;
	activitiesEnabled: boolean;
	searchRef: RefObject<HTMLInputElement | null>;
}) {
	useEffect(() => {
		const onFocusSearch = () => {
			if (!open) toggle();
			requestAnimationFrame(() => {
				searchRef.current?.focus();
				searchRef.current?.select();
			});
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
				e.preventDefault();
				onFocusSearch();
			}
		};
		window.addEventListener("lh:kbd-sessions-search", onFocusSearch);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("lh:kbd-sessions-search", onFocusSearch);
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [open, toggle, searchRef]);

	useEffect(() => {
		const onToggleArchive = () => {
			router.push(pathname === "/archive" ? "/" : "/archive");
		};
		const onToggleActivities = () => {
			if (!activitiesEnabled) return;
			router.push(pathname?.startsWith("/activities") ? "/" : "/activities");
		};
		window.addEventListener("lh:kbd-toggle-archive", onToggleArchive);
		window.addEventListener("lh:kbd-toggle-activities", onToggleActivities);
		return () => {
			window.removeEventListener("lh:kbd-toggle-archive", onToggleArchive);
			window.removeEventListener("lh:kbd-toggle-activities", onToggleActivities);
		};
	}, [pathname, router, activitiesEnabled]);
}

/** Keep the keyboard-highlighted row in view. */
export function useScrollHighlightedIntoView(
	kbdIndex: number | null,
	shown: SidebarItem[] | null,
	listRef: RefObject<HTMLDivElement | null>,
) {
	useEffect(() => {
		if (kbdIndex === null || !shown || kbdIndex >= shown.length) return;
		const targetChat = shown[kbdIndex];
		if (!targetChat) return;
		const row = listRef.current?.querySelector<HTMLElement>(
			`[data-session-id="${targetChat.id}"], [data-workspace-id="${targetChat.id}"], [data-plugin-page-id="${targetChat.id}"]`,
		);
		row?.scrollIntoView({ block: "nearest" });
	}, [kbdIndex, shown, listRef]);
}
