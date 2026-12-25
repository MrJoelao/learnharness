import type { SidebarItem } from "@/components/use-sidebar-archive";
import type {
	ChatDirectoryItem,
	ChatFolder,
	ChatListItem,
	ChatOrganization,
	OrganizationV2,
} from "@/src/core";

const NO_STORE = { cache: "no-store" } as const;

export type ActiveSnapshot = {
	organization: ChatOrganization | OrganizationV2;
	folders: ChatFolder[];
	items: SidebarItem[];
};

export type ArchivedSnapshot = { folders: ChatFolder[]; chats: SidebarItem[] };

export type SnapshotResponses = {
	dirRes: Response | null;
	chatsRes: Response | null;
	archDirRes: Response | null;
};

export async function fetchSnapshotResponses(
	options?: { includeArchived?: boolean },
): Promise<SnapshotResponses> {
	const includeArchived = options?.includeArchived ?? true;
	const [dirRes, chatsRes, archDirRes] = await Promise.all([
		fetch("/api/directory", NO_STORE).catch(() => null),
		fetch("/api/chats", NO_STORE).catch(() => null),
		includeArchived ? fetch("/api/directory?archived=true", NO_STORE).catch(() => null) : Promise.resolve(null),
	]);
	return { dirRes, chatsRes, archDirRes };
}

function liveFlags(cData: { chats: ChatListItem[] } | null) {
	if (!cData) return null;
	try {
		return {
			busy: new Map(cData.chats.map((c) => [c.id, Boolean(c.busy)])),
			compacting: new Map(cData.chats.map((c) => [c.id, Boolean(c.compacting)])),
		};
	} catch {
		return null;
	}
}

/** Calls `apply` in the same continuation that finishes reading the last body: no await may sit between that read and the state update. */
export async function loadActiveSnapshot(
	{ dirRes, chatsRes }: SnapshotResponses,
	apply: (snapshot: ActiveSnapshot) => void,
): Promise<void> {
	if (dirRes && dirRes.ok) {
		const d = (await dirRes.json()) as { organization: OrganizationV2; folders: ChatFolder[]; items: SidebarItem[] };
		let items = d.items ?? [];
		let cData: { chats: ChatListItem[] } | null = null;
		if (chatsRes && chatsRes.ok) {
			try { cData = (await chatsRes.json()) as { chats: ChatListItem[] }; } catch { /* fallback */ }
		}
		const flags = liveFlags(cData);
		if (flags) {
			items = items.map((c) => {
				if (c.kind === "workspace" || c.kind === "plugin-page") return c;
				return {
					...c,
					busy: flags.busy.get(c.id) ?? Boolean(c.busy),
					compacting: flags.compacting.get(c.id) ?? Boolean(c.compacting),
				};
			});
		}
		apply({ organization: d.organization, folders: d.folders ?? d.organization?.folders ?? [], items });
		return;
	}
	const orgRes = await fetch("/api/chats/organization", NO_STORE);
	if (!orgRes.ok) return;
	const d = (await orgRes.json()) as { organization: ChatOrganization; chats: ChatDirectoryItem[] };
	let items: ChatDirectoryItem[] = d.chats;
	let cData: { chats: ChatListItem[] } | null = null;
	if (chatsRes && chatsRes.ok) {
		try { cData = (await chatsRes.json()) as { chats: ChatListItem[] }; } catch { /* fallback */ }
	}
	const flags = liveFlags(cData);
	if (flags) {
		items = items.map((c) => ({
			...c,
			busy: flags.busy.get(c.id) ?? c.busy,
			compacting: flags.compacting.get(c.id) ?? c.compacting,
		}));
	}
	apply({ organization: d.organization, folders: d.organization.folders, items });
}

export async function loadArchivedSnapshot({ archDirRes }: SnapshotResponses): Promise<ArchivedSnapshot | null> {
	if (archDirRes && archDirRes.ok) {
		const archData = (await archDirRes.json()) as {
			archivedFolders?: ChatFolder[];
			folders?: ChatFolder[];
			items?: SidebarItem[];
			chats?: ChatDirectoryItem[];
		};
		return {
			folders: archData.archivedFolders ?? archData.folders ?? [],
			chats: archData.items ?? archData.chats ?? [],
		};
	}
	const archRes = await fetch("/api/chats/organization?archived=true", NO_STORE).catch(() => null);
	if (archRes && archRes.ok) {
		const archData = (await archRes.json()) as { folders: ChatFolder[]; chats: ChatDirectoryItem[] };
		return { folders: archData.folders ?? [], chats: archData.chats ?? [] };
	}
	return null;
}
