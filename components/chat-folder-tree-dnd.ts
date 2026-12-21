import { useState, type DragEvent, type RefObject } from "react";
import { canMoveFolderV2, type ChatFolder } from "@/src/core";
import {
	CHAT_DRAG_TYPE,
	setChatDragGhost,
	type DraggedItemPayload,
	type DropTargetState,
} from "@/components/chat-organization-interactions";
import { itemKindOf, type TreeItem } from "@/components/chat-folder-tree-model";
import {
	acceptDrag,
	dropPositionIn,
	move,
	planFolderDrop,
	planItemDrop,
	readDrop,
	useDropAnimation,
	type DragKind,
	type DropAction,
	type DropContext,
	type TreeDndHandlers,
} from "@/components/chat-folder-tree-drop";

export interface RowDragProps {
	onDragStart: (e: DragEvent<HTMLDivElement>) => void;
	onDragEnd: () => void;
	onDragOver: (e: DragEvent<HTMLDivElement>) => void;
	onDragLeave: (e: DragEvent<HTMLDivElement>) => void;
	onDrop: (e: DragEvent<HTMLDivElement>) => void;
}

interface DndEnv {
	folders: ChatFolder[];
	items: TreeItem[];
	organization: DropContext["organization"];
	draggedItem: DraggedItemPayload | null;
	dropTarget: DropTargetState | null;
	setDraggedItem: (payload: DraggedItemPayload | null) => void;
	setDropTarget: (target: DropTargetState | null) => void;
	run: (action: DropAction | null) => void;
}

const finishDrag = (env: DndEnv) => {
	env.setDropTarget(null);
	env.setDraggedItem(null);
};

const rejectDrop = (env: DndEnv, e: DragEvent) => {
	e.dataTransfer.dropEffect = "none";
	env.setDropTarget(null);
};

const startDrag = (env: DndEnv, kind: DragKind, id: string, parentId: string | null, title: string) => (e: DragEvent) => {
	const payload: DraggedItemPayload = { kind, id, parentId };
	env.setDraggedItem(payload);
	e.dataTransfer.setData(CHAT_DRAG_TYPE, JSON.stringify(payload));
	e.dataTransfer.effectAllowed = "move";
	setChatDragGhost(e, title, (e.currentTarget as HTMLElement).querySelector("svg"));
};

const leaveTarget = (env: DndEnv, id: string) => (e: DragEvent<HTMLDivElement>) => {
	if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
	if (env.dropTarget?.id === id) env.setDropTarget(null);
};

function folderDragOver(env: DndEnv, e: DragEvent<HTMLDivElement>, folder: ChatFolder) {
	if (!acceptDrag(e)) return;
	const position = dropPositionIn(e, "folder");
	const { draggedItem, organization } = env;
	if (draggedItem?.kind === "folder") {
		const targetParent = position === "inside" ? folder.id : folder.parentId;
		const valid = organization
			? canMoveFolderV2(organization, draggedItem.id, targetParent)
			: folder.id !== draggedItem.id;
		if (!valid) return rejectDrop(env, e);
	}
	e.dataTransfer.dropEffect = "move";
	env.setDropTarget({ id: folder.id, kind: "folder", position });
}

function folderDrop(env: DndEnv, e: DragEvent<HTMLDivElement>, folder: ChatFolder) {
	const payload = readDrop(e);
	if (!payload) return;
	const target = env.dropTarget;
	finishDrag(env);
	if (target?.id !== folder.id) return;
	env.run(planFolderDrop({ payload, position: target.position, ...env }, folder));
}

function itemDragOver(env: DndEnv, e: DragEvent<HTMLDivElement>, item: TreeItem) {
	if (!acceptDrag(e)) return;
	// Folders cannot be dropped onto items
	if (env.draggedItem?.kind === "folder") return rejectDrop(env, e);
	const kind = itemKindOf(item);
	e.dataTransfer.dropEffect = "move";
	env.setDropTarget({ id: item.id, kind, position: dropPositionIn(e, kind) });
}

function itemDrop(env: DndEnv, e: DragEvent<HTMLDivElement>, item: TreeItem) {
	const payload = readDrop(e);
	if (!payload || payload.kind === "folder") return;
	const target = env.dropTarget;
	finishDrag(env);
	if (target?.id !== item.id) return;
	env.run(planItemDrop({ payload, position: target.position, ...env }, item));
}

const folderDnd = (env: DndEnv, folder: ChatFolder): RowDragProps => ({
	onDragStart: startDrag(env, "folder", folder.id, folder.parentId, folder.name),
	onDragEnd: () => finishDrag(env),
	onDragOver: (e) => folderDragOver(env, e, folder),
	onDragLeave: leaveTarget(env, folder.id),
	onDrop: (e) => folderDrop(env, e, folder),
});

const itemDnd = (env: DndEnv, item: TreeItem): RowDragProps => ({
	onDragStart: startDrag(env, itemKindOf(item), item.id, item.folderId, item.title),
	onDragEnd: () => finishDrag(env),
	onDragOver: (e) => itemDragOver(env, e, item),
	onDragLeave: leaveTarget(env, item.id),
	onDrop: (e) => itemDrop(env, e, item),
});

const rootDnd = (env: DndEnv) => ({
	onDragOver: (e: DragEvent<HTMLDivElement>) => {
		if (!acceptDrag(e)) return;
		e.dataTransfer.dropEffect = "move";
		env.setDropTarget({ id: "root", kind: "root", position: "root" });
	},
	onDragLeave: () => {
		if (env.dropTarget?.id === "root") env.setDropTarget(null);
	},
	onDrop: (e: DragEvent<HTMLDivElement>) => {
		const payload = readDrop(e);
		if (!payload) return;
		finishDrag(env);
		env.run(move(payload.kind, payload.id, null));
	},
});

/** Drag-and-drop state for the folder tree plus per-row handler props. */
export function useTreeDnd(
	{ folders, items, organization, onMoveItem, onReorderSiblings }: TreeDndHandlers & Pick<DndEnv, "folders" | "items" | "organization">,
	treeRef: RefObject<HTMLDivElement | null>,
) {
	const [draggedItem, setDraggedItem] = useState<DraggedItemPayload | null>(null);
	const [dropTarget, setDropTarget] = useState<DropTargetState | null>(null);
	const captureDropPositions = useDropAnimation(treeRef, items, folders);

	const run = (action: DropAction | null) => {
		if (action?.type === "move" && onMoveItem) {
			captureDropPositions();
			onMoveItem(...action.args);
		}
		if (action?.type === "reorder" && onReorderSiblings) {
			captureDropPositions();
			onReorderSiblings(...action.args);
		}
	};

	const env: DndEnv = { folders, items, organization, draggedItem, dropTarget, setDraggedItem, setDropTarget, run };
	return {
		draggedItem,
		dropTarget,
		folderDnd: (folder: ChatFolder) => folderDnd(env, folder),
		itemDnd: (item: TreeItem) => itemDnd(env, item),
		rootDnd: rootDnd(env),
	};
}

export type TreeDnd = ReturnType<typeof useTreeDnd>;
