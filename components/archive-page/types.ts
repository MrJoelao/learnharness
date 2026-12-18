import type { MouseEvent } from "react";
import type {
	ChatDirectoryItem,
	ChatFolder,
	PluginPageDirectoryEntry,
	WorkspaceDirectoryEntry,
} from "@/src/core";

export type ArchiveItem = ChatDirectoryItem | WorkspaceDirectoryEntry | PluginPageDirectoryEntry;
export type KindFilter = "all" | "teach" | "practice";
export type Destination = "folder" | "unorganized" | "all";

export type PendingDelete =
	| { kind: "chat"; item: Pick<ChatDirectoryItem, "id" | "title"> }
	| { kind: "workspace"; item: WorkspaceDirectoryEntry }
	| { kind: "plugin-page"; item: PluginPageDirectoryEntry }
	| { kind: "folder"; item: ChatFolder };

/** What a row needs from the page to render itself and react to clicks. */
export type ArchiveRowEnv = {
	archivedFolders: ChatFolder[];
	archivedChats: ArchiveItem[];
	allKnownFolders: ChatFolder[];
	currentFolderId: string | null;
	currentView: string | null;
	navigate: (href: string) => void;
	openChatContext: (e: MouseEvent<HTMLElement>, chat: ArchiveItem) => void;
	openFolderContext: (e: MouseEvent<HTMLElement>, folder: ChatFolder) => void;
};
