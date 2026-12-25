import { useCallback, useState } from "react";
import type { ChatFolder, ChatOrganization, ChatOrganizationAction, SiblingEntry } from "@/src/core";
import type { OrganizationActionV2 as OrganizationAction, OrganizationV2 } from "@/src/core";
import { computeUndoAction, type OrganizationFeedback } from "@/components/chat-organization-interactions";
import type { ArchiveItem } from "./types";

type AnyAction = OrganizationAction | ChatOrganizationAction;
type ActionSnapshot = {
	organization?: ChatOrganization | OrganizationV2;
	folders?: ChatFolder[];
	items?: ArchiveItem[];
	chats?: ArchiveItem[];
};

const isDirectoryKind = (kind: unknown) => kind === "workspace" || kind === "plugin-page";

function hasDirectoryEntries(action: AnyAction): boolean {
	return "entries" in action && Array.isArray(action.entries) && action.entries.some((e: SiblingEntry) => isDirectoryKind(e?.kind));
}

const isDirectoryAction = (action: AnyAction) =>
	("kind" in action && isDirectoryKind(action.kind)) ||
	hasDirectoryEntries(action) ||
	action.action === "reorder-mixed-siblings";

/** POSTs the action; resolves to an error message or the optional response snapshot on success. */
async function postAction(action: AnyAction): Promise<{ error: string; snapshot: null } | { error: null; snapshot: ActionSnapshot | null }> {
	const res = await fetch(isDirectoryAction(action) ? "/api/directory" : "/api/chats/organization", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(action),
	});
	if (res.ok) {
		const snapshot = (await res.json().catch(() => null)) as ActionSnapshot | null;
		return { error: null, snapshot };
	}
	const data = (await res.json().catch(() => ({}))) as { error?: string };
	return { error: data.error || `Action failed (${res.status})`, snapshot: null };
}

export type RestoreTarget = { kind: "chat" | "folder" | "workspace" | "plugin-page"; id: string };

/** Posts organization actions with undo feedback; restores resolve to the shared restore action. */
export function useArchiveActions(args: {
	refresh: () => Promise<void>;
	recordMotion: (action: AnyAction) => void;
	organization: ChatOrganization | OrganizationV2 | null;
	archivedChats: ArchiveItem[];
	applySnapshot?: (snapshot: ActionSnapshot) => boolean;
}) {
	const { refresh, recordMotion, organization, archivedChats, applySnapshot } = args;
	const [feedback, setFeedback] = useState<OrganizationFeedback | null>(null);

	const executeAction = useCallback(
		async (
			action: AnyAction,
			priorState?: { organization: ChatOrganization | OrganizationV2; chats: ArchiveItem[] },
		): Promise<boolean> => {
			const undoPayload = priorState ? computeUndoAction(action, priorState) : null;
			try {
				const result = await postAction(action);
				if (result.error) {
					setFeedback({ type: "error", message: result.error });
					return false;
				}
				recordMotion(action);
				const applied = Boolean(applySnapshot && result.snapshot && applySnapshot(result.snapshot));
				if (!applied) {
					void refresh();
				}
				if (undoPayload) {
					setFeedback({
						type: "success",
						message: undoPayload.description,
						onUndo: () => {
							void executeAction(undoPayload.undoAction);
						},
					});
				}
				return true;
			} catch (err) {
				console.error("Archive action failed:", err);
				setFeedback({ type: "error", message: "Network error. Try again." });
				return false;
			}
		},
		[recordMotion, refresh, applySnapshot],
	);

	const restoreItem = useCallback(
		({ kind, id }: RestoreTarget, extra?: { targetParentId: string | null }) => {
			const prior = organization ? { organization, chats: archivedChats } : undefined;
			void executeAction({ action: "restore", kind, id, ...extra }, prior);
		},
		[organization, archivedChats, executeAction],
	);

	return { executeAction, restoreItem, feedback, dismissFeedback: () => setFeedback(null) };
}
