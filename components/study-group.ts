import { useCallback, useEffect, useState } from "react";
import { useServerEvent } from "@/components/server-events";
import type { ChatFolder } from "@/src/core";

/** The directory fields the group view reads (a slice of GET /api/directory). */
export interface StudyDirectory {
	folders: readonly Pick<ChatFolder, "id" | "name">[];
	items: readonly { kind: string; id: string; title: string; createdAt: string; folderId: string | null; order?: number; studyGroupId?: string; archivedAt?: string | null }[];
}

export interface StudyGroupView {
	/** The subject: the group folder's name (absent once that folder is deleted). */
	name?: string;
	index: number;
	total: number;
	prevId?: string;
	nextId?: string;
}

/** A topic chat among its siblings: folder order first, creation order for the rest. */
export function studyGroupView(directory: StudyDirectory, chatId: string, groupId: string): StudyGroupView | null {
	const rank = (item: StudyDirectory["items"][number]) => (item.folderId === groupId ? (item.order ?? Number.MAX_SAFE_INTEGER) : Number.POSITIVE_INFINITY);
	const siblings = directory.items
		.filter((item) => item.kind === "chat" && item.studyGroupId === groupId && !item.archivedAt)
		.sort((a, b) => (rank(a) === rank(b) ? a.createdAt.localeCompare(b.createdAt) : rank(a) - rank(b)));
	const at = siblings.findIndex((item) => item.id === chatId);
	if (at < 0) return null;
	return {
		name: directory.folders.find((folder) => folder.id === groupId)?.name,
		index: at + 1,
		total: siblings.length,
		prevId: siblings[at - 1]?.id,
		nextId: siblings[at + 1]?.id,
	};
}

/** "<Subject> · Topic k of n" */
export function studyGroupLabel({ name, index, total }: StudyGroupView): string {
	return [name, `Topic ${index} of ${total}`].filter(Boolean).join(" · ");
}

export async function fetchStudyDirectory(): Promise<StudyDirectory | null> {
	try {
		const response = await fetch("/api/directory", { cache: "no-store" });
		if (!response.ok) return null;
		const directory = (await response.json()) as Partial<StudyDirectory> | null;
		return directory && Array.isArray(directory.folders) && Array.isArray(directory.items)
			? { folders: directory.folders, items: directory.items } : null;
	} catch {
		return null;
	}
}

export function useStudyGroup(chatId: string): StudyGroupView | null {
	const [view, setView] = useState<StudyGroupView | null>(null);
	const refresh = useCallback(() => {
		void fetchStudyDirectory().then((directory) => {
			if (directory) {
				const membership = directory.items.find((item) => item.kind === "chat" && item.id === chatId)?.studyGroupId;
				setView(membership ? studyGroupView(directory, chatId, membership) : null);
			}
		});
	}, [chatId]);
	useEffect(refresh, [refresh]);
	useServerEvent("chats-changed", refresh);
	useServerEvent("chat-organization-changed", refresh);
	return view;
}
