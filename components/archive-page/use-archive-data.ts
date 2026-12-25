import { useCallback, useEffect, useRef, useState } from "react";
import { useServerEvent, useServerResync } from "@/components/server-events";
import type {
	ChatDirectoryItem,
	ChatFolder,
	ChatOrganization,
} from "@/src/core";
import type { OrganizationV2 } from "@/src/core";
import type { ArchiveItem } from "./types";

type ArchiveSnapshot = { folders: ChatFolder[]; items: ArchiveItem[]; activeFolders?: ChatFolder[] };
type OrganizationSnapshot = { organization: ChatOrganization | OrganizationV2; activeFolders?: ChatFolder[] };

const getNoStore = (url: string) => fetch(url, { cache: "no-store" }).catch(() => null);

async function readArchived(directoryRes: Response | null): Promise<ArchiveSnapshot | null> {
	if (directoryRes?.ok) {
		const data = (await directoryRes.json()) as {
			archivedFolders?: ChatFolder[];
			folders?: ChatFolder[];
			items?: ArchiveItem[];
			chats?: ChatDirectoryItem[];
			activeFolders?: ChatFolder[];
		};
		return {
			folders: data.archivedFolders ?? data.folders ?? [],
			items: data.items ?? data.chats ?? [],
			activeFolders: data.activeFolders,
		};
	}
	const res = await getNoStore("/api/chats/organization?archived=true");
	if (!res?.ok) return null;
	const data = (await res.json()) as {
		folders: ChatFolder[];
		chats: ChatDirectoryItem[];
		activeFolders?: ChatFolder[];
	};
	return { folders: data.folders, items: data.chats, activeFolders: data.activeFolders };
}

async function readOrganization(
	directoryRes: Response | null,
	needsActiveFolders: boolean,
): Promise<OrganizationSnapshot | null> {
	let organization: ChatOrganization | OrganizationV2;
	let folders: ChatFolder[] | undefined;
	if (directoryRes?.ok) {
		const data = (await directoryRes.json()) as { organization: OrganizationV2; folders: ChatFolder[] };
		organization = data.organization;
		folders = data.folders || data.organization?.folders;
	} else {
		const res = await getNoStore("/api/chats/organization");
		if (!res?.ok) return null;
		const data = (await res.json()) as { organization: ChatOrganization };
		organization = data.organization;
		folders = data.organization.folders;
	}
	return {
		organization,
		activeFolders: needsActiveFolders && folders ? folders.filter((f) => !f.archivedAt) : undefined,
	};
}

type Initial = {
	loading: boolean;
	folders?: ChatFolder[];
	items?: ArchiveItem[];
	activeFolders?: ChatFolder[];
};

/** Archived folders/items, the organization tree, and their refresh lifecycle. */
export function useArchiveData(initial: Initial) {
	const [archivedFolders, setArchivedFolders] = useState<ChatFolder[]>(initial.folders ?? []);
	const [archivedChats, setArchivedChats] = useState<ArchiveItem[]>(initial.items ?? []);
	const [activeFolders, setActiveFolders] = useState<ChatFolder[]>(initial.activeFolders ?? []);
	const [organization, setOrganization] = useState<ChatOrganization | OrganizationV2 | null>(null);
	const [loading, setLoading] = useState(initial.loading);

	const activeFoldersRef = useRef(activeFolders);
	activeFoldersRef.current = activeFolders;

	const refreshInFlightRef = useRef(false);
	const refreshQueuedRef = useRef(false);
	const refresh = useCallback(async function refreshArchive() {
		if (refreshInFlightRef.current) {
			refreshQueuedRef.current = true;
			return;
		}
		refreshInFlightRef.current = true;
		try {
			const [archDirRes, orgDirRes] = await Promise.all([
				getNoStore("/api/directory?archived=true"),
				getNoStore("/api/directory"),
			]);

			const archived = await readArchived(archDirRes);
			if (archived) {
				setArchivedFolders(archived.folders);
				setArchivedChats(archived.items);
				if (archived.activeFolders) setActiveFolders(archived.activeFolders);
			}

			const hasActiveFolders = Boolean(archived?.activeFolders?.length) || activeFoldersRef.current.length > 0;
			const org = await readOrganization(orgDirRes, !hasActiveFolders);
			if (org) {
				setOrganization(org.organization);
				if (org.activeFolders) setActiveFolders(org.activeFolders);
			}
		} catch (err) {
			console.error("Failed to load archive data:", err);
		} finally {
			setLoading(false);
			refreshInFlightRef.current = false;
			if (refreshQueuedRef.current) {
				refreshQueuedRef.current = false;
				void refreshArchive();
			}
		}
	}, []);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	const eventDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const scheduleEventRefresh = useCallback(() => {
		if (eventDebounceRef.current) clearTimeout(eventDebounceRef.current);
		eventDebounceRef.current = setTimeout(() => {
			eventDebounceRef.current = undefined;
			void refresh();
		}, 250);
	}, [refresh]);

	useEffect(
		() => () => {
			if (eventDebounceRef.current) clearTimeout(eventDebounceRef.current);
		},
		[],
	);

	useServerEvent("chat-organization-changed", scheduleEventRefresh);
	useServerEvent("chats-changed", scheduleEventRefresh);
	useServerEvent("workspaces-changed", scheduleEventRefresh);
	useServerResync(() => void refresh());

	return { archivedFolders, archivedChats, setArchivedChats, activeFolders, organization, loading, refresh };
}
