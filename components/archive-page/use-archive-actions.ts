import { useCallback, useState } from "react";
import type { ChatOrganization, ChatOrganizationAction, SiblingEntry } from "@/src/core";
import type { OrganizationActionV2 as OrganizationAction, OrganizationV2 } from "@/src/core";
import { computeUndoAction, type OrganizationFeedback } from "@/components/chat-organization-interactions";
import type { ArchiveItem } from "./types";

type AnyAction = OrganizationAction | ChatOrganizationAction;

const isDirectoryKind = (kind: unknown) => kind === "workspace" || kind === "plugin-page";

function hasDirectoryEntries(action: AnyAction): boolean {
	return "entries" in action && Array.isArray(action.entries) && action.entries.some((e: SiblingEntry) => isDirectoryKind(e?.kind));
}

const isDirectoryAction = (action: AnyAction) =>
	("kind" in action && isDirectoryKind(action.kind)) ||
	hasDirectoryEntries(action) ||
	action.action === "reorder-mixed-siblings";

/** POSTs the action; resolves to an error message, or null on success. */
async function postAction(action: AnyAction): Promise<string | null> {
	const res = await fetch(isDirectoryAction(action) ? "/api/directory" : "/api/chats/organization", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(action),
	});
	if (res.ok) return null;
	const data = (await res.json().catch(() => ({}))) as { error?: string };
	return data.error || `Action failed (${res.status})`;
}

export type RestoreTarget = { kind: "chat" | "folder" | "workspace" | "plugin-page"; id: string };

/** Posts organization actions with undo feedback; restores resolve to the shared restore action. */
export function useArchiveActions(args: {
	refresh: () => Promise<void>;
	recordMotion: (action: AnyAction) => void;
	organization: ChatOrganization | OrganizationV2 | null;
	archivedChats: ArchiveItem[];
}) {
	const { refresh, recordMotion, organization, archivedChats } = args;
	const [feedback, setFeedback] = useState<OrganizationFeedback | null>(null);

	const executeAction = useCallback(
		async (
			action: AnyAction,
			priorState?: { organization: ChatOrganization | OrganizationV2; chats: ArchiveItem[] },
		): Promise<boolean> => {
			const undoPayload = priorState ? computeUndoAction(action, priorState) : null;
			try {
				const error = await postAction(action);
				if (error) {
					setFeedback({ type: "error", message: error });
					return false;
				}
				recordMotion(action);
				void refresh();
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
		[recordMotion, refresh],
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
