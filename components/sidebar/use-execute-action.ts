import { useCallback } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { SidebarItem } from "@/components/use-sidebar-archive";
import { computeUndoAction, type OrganizationFeedback } from "@/components/chat-organization-interactions";
import type {
	ChatFolder,
	ChatOrganization,
	ChatOrganizationAction,
	OrganizationActionV2 as OrganizationAction,
	OrganizationV2,
	SiblingEntry,
} from "@/src/core";
import { isDirectoryKind } from "./paths";

type Action = OrganizationAction | ChatOrganizationAction;
type Organization = ChatOrganization | OrganizationV2;
type PriorState = { organization: Organization; chats: SidebarItem[] };
export type ExecuteAction = (action: Action, priorState?: PriorState) => Promise<boolean>;
type Setter<T> = Dispatch<SetStateAction<T>>;

function hasDirectoryEntries(action: Action): boolean {
	return "entries" in action && Array.isArray(action.entries) && action.entries.some((e: SiblingEntry) => isDirectoryKind(e?.kind));
}

function isWorkspaceOp(action: Action): boolean {
	if ("kind" in action && isDirectoryKind(action.kind)) return true;
	return hasDirectoryEntries(action) || action.action === "reorder-mixed-siblings";
}

async function postAction(action: Action): Promise<Response> {
	return fetch(isWorkspaceOp(action) ? "/api/directory" : "/api/chats/organization", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(action),
	});
}

async function failureMessage(res: Response): Promise<string> {
	const data = (await res.json().catch(() => ({}))) as { error?: string };
	return data.error || `Action failed (${res.status})`;
}

function applyResponse(
	data: { organization?: Organization; folders?: ChatFolder[]; items?: SidebarItem[]; chats?: SidebarItem[] } | null,
	setters: { setOrganization: Setter<Organization | null>; setFolders: Setter<ChatFolder[]>; setChats: Setter<SidebarItem[] | null> },
): boolean {
	if (!data) return false;
	if (data.organization) setters.setOrganization(data.organization);
	if (data.folders) setters.setFolders(data.folders);
	if (data.items) setters.setChats(data.items);
	else if (data.chats) setters.setChats(data.chats);
	return Boolean(data.organization && data.folders && data.items);
}

export function useExecuteAction({
	refresh,
	setOrganization,
	setFolders,
	setChats,
	setFeedback,
	onOrganizationChanged,
}: {
	refresh: () => Promise<void>;
	setOrganization: Setter<Organization | null>;
	setFolders: Setter<ChatFolder[]>;
	setChats: Setter<SidebarItem[] | null>;
	setFeedback: Setter<OrganizationFeedback | null>;
	onOrganizationChanged?: () => void;
}): ExecuteAction {
	const executeAction: ExecuteAction = useCallback(
		async (action, priorState) => {
			const undoPayload = priorState ? computeUndoAction(action, priorState) : null;
			try {
				const res = await postAction(action);
				if (!res.ok) {
					setFeedback({ type: "error", message: await failureMessage(res) });
					return false;
				}
				const appliedFullSnapshot = applyResponse(await res.json().catch(() => null), { setOrganization, setFolders, setChats });
				if (!appliedFullSnapshot) {
					void refresh();
				}
				if (!isWorkspaceOp(action)) {
					onOrganizationChanged?.();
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
				console.error("Organization action failed:", err);
				setFeedback({ type: "error", message: "Network error. Try again." });
				return false;
			}
		},
		[refresh, setOrganization, setFolders, setChats, setFeedback, onOrganizationChanged],
	);
	return executeAction;
}
