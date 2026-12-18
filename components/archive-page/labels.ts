import type { ChatFolder } from "@/src/core";
import type { ArchiveItem, Destination } from "./types";

export function itemsLabel(count: number): string {
	return `${count} ${count === 1 ? "item" : "items"}`;
}

/** Heading for a list that may mix sessions, workspaces and plugin pages. */
export function sectionHeading(items: readonly ArchiveItem[], archived: boolean): string {
	const hasWorkspace = items.some((c) => c.kind === "workspace");
	const hasPage = items.some((c) => c.kind === "plugin-page");
	const hasChat = items.some((c) => c.kind !== "workspace" && c.kind !== "plugin-page");
	const mixed = (hasWorkspace || hasPage) && (hasChat || (hasWorkspace && hasPage));
	const noun = mixed ? "Items" : hasWorkspace ? "Workspaces" : hasPage ? "Plugin pages" : "Sessions";
	return archived ? `Archived ${noun}` : noun;
}

export function searchPlaceholder(destination: Destination, selectedFolder: ChatFolder | null): string {
	if (destination === "folder" && selectedFolder) return `Search in ${selectedFolder.name}…`;
	if (destination === "unorganized") return "Search unorganized items…";
	return "Search archived items…";
}

export function chatHref(chat: ArchiveItem, currentFolderId: string | null, currentView: string | null): string {
	if (chat.kind === "workspace") return `/workspaces/${chat.id}`;
	if (chat.kind === "plugin-page") {
		return `/plugins/${encodeURIComponent(chat.pluginId)}/${encodeURIComponent(chat.viewId)}`;
	}
	const base = `/chat/${chat.id}?from=archive`;
	if (currentFolderId) return `${base}&folder=${encodeURIComponent(currentFolderId)}`;
	if (currentView === "unorganized") return `${base}&view=unorganized`;
	return base;
}

export function itemNoun(chat: ArchiveItem): "workspace" | "plugin page" | "session" {
	if (chat.kind === "workspace") return "workspace";
	return chat.kind === "plugin-page" ? "plugin page" : "session";
}

/** Availability to badge on workspaces and plugin pages, or null when none applies. */
export function unavailableStatus(chat: ArchiveItem): string | null {
	if (chat.kind !== "workspace" && chat.kind !== "plugin-page") return null;
	return chat.availability !== "available" ? chat.availability : null;
}
