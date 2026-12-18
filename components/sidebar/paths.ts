import type { PluginPageDirectoryEntry } from "@/src/core";

export function pluginPagePath(page: Pick<PluginPageDirectoryEntry, "pluginId" | "viewId">): string {
	return `/plugins/${encodeURIComponent(page.pluginId)}/${encodeURIComponent(page.viewId)}`;
}

export function isDirectoryKind(kind: string | undefined) {
	return kind === "workspace" || kind === "plugin-page";
}
