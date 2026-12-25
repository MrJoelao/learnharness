import { Suspense } from "react";
import { ArchivePage } from "@/components/archive-page";
import { directoryService, initializePlugins } from "@/src/server";
import type {
	ChatDirectoryItem,
	ChatFolder,
	DirectoryEntry,
	PluginPageDirectoryEntry,
	WorkspaceDirectoryEntry,
} from "@/src/core";

export const dynamic = "force-dynamic";

type ArchiveSeedItem = ChatDirectoryItem | WorkspaceDirectoryEntry | PluginPageDirectoryEntry;

function toArchiveSeedItem(entry: DirectoryEntry): ArchiveSeedItem {
	if (entry.kind === "workspace" || entry.kind === "plugin-page") return entry;
	const { kind: _kind, chatKind, ...rest } = entry;
	return chatKind ? { ...rest, kind: chatKind } : rest;
}

export default async function DedicatedArchivePage() {
	let initialFolders: ChatFolder[] | undefined;
	let initialItems: ArchiveSeedItem[] | undefined;
	let initialActiveFolders: ChatFolder[] | undefined;
	try {
		try {
			await initializePlugins();
		} catch {
			// Non-blocking: plugin host failures still allow directory to be read
		}
		const archived = directoryService.readArchived();
		initialFolders = archived.archivedFolders;
		initialActiveFolders = archived.activeFolders;
		initialItems = archived.items.map(toArchiveSeedItem);
	} catch (err) {
		console.error("Failed to preload archive directory:", err);
	}
	return (
		<Suspense fallback={null}>
			<ArchivePage
				initialFolders={initialFolders}
				initialItems={initialItems}
				initialActiveFolders={initialActiveFolders}
			/>
		</Suspense>
	);
}
