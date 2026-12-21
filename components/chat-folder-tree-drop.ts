import { useCallback, useLayoutEffect, useRef, type DragEvent, type RefObject } from "react";
import { canMoveFolderV2, type ChatFolder, type ChatOrganization, type OrganizationV2, type SiblingEntry } from "@/src/core";
import {
	CHAT_DRAG_TYPE,
	calculateDropPosition,
	type DraggedItemPayload,
	type DropPosition,
} from "@/components/chat-organization-interactions";
import { byOrder, itemKindOf, type TreeItem } from "@/components/chat-folder-tree-model";

export type DragKind = DraggedItemPayload["kind"];
export type MoveArgs = [kind: DragKind, id: string, targetParentId: string | null, targetOrder?: number];
export type ReorderArgs = [parentId: string | null, kind: DragKind, ids: string[], entries?: SiblingEntry[]];

export type DropAction = { type: "move"; args: MoveArgs } | { type: "reorder"; args: ReorderArgs };

export interface TreeDndHandlers {
	onMoveItem?: (...args: MoveArgs) => void;
	onReorderSiblings?: (...args: ReorderArgs) => void;
}

export interface DropContext {
	payload: DraggedItemPayload;
	position: DropPosition;
	folders: ChatFolder[];
	items: TreeItem[];
	organization?: ChatOrganization | OrganizationV2 | null;
}

export const move = (...args: MoveArgs): DropAction => ({ type: "move", args });

export function canDropFolder({ payload, organization }: DropContext, targetParent: string | null): boolean {
	return payload.kind !== "folder" || !organization || canMoveFolderV2(organization, payload.id, targetParent);
}

/** Splice `id` before or after `anchorIdx` in `remaining`; returns the new list and the insert index. */
function insertAround<T>(remaining: T[], anchorIdx: number, position: DropPosition, entry: T) {
	const insertIdx = position === "before" ? anchorIdx : anchorIdx + 1;
	return { insertIdx, list: [...remaining.slice(0, insertIdx), entry, ...remaining.slice(insertIdx)] };
}

function planFolderSiblingDrop(ctx: DropContext, folder: ChatFolder): DropAction | null {
	const { payload, position, folders } = ctx;
	const parentId = folder.parentId;
	if (!canDropFolder(ctx, parentId)) return null;
	const remainingIds = folders
		.filter((f) => f.parentId === parentId)
		.sort(byOrder)
		.map((s) => s.id)
		.filter((id) => id !== payload.id);
	const { insertIdx, list } = insertAround(remainingIds, remainingIds.indexOf(folder.id), position, payload.id);
	if (payload.parentId !== parentId) return move("folder", payload.id, parentId, insertIdx);
	return { type: "reorder", args: [parentId, "folder", list] };
}

export function planFolderDrop(ctx: DropContext, folder: ChatFolder): DropAction | null {
	const { payload, position } = ctx;
	if (position === "inside") return canDropFolder(ctx, folder.id) ? move(payload.kind, payload.id, folder.id) : null;
	// Chat or workspace dropped before/after a folder -> place inside that folder
	if (payload.kind !== "folder") return move(payload.kind, payload.id, folder.id);
	return planFolderSiblingDrop(ctx, folder);
}

export function planItemDrop({ payload, position, items }: DropContext, item: TreeItem): DropAction {
	const parentId = item.folderId;
	const siblings = items.filter((c) => c.folderId === parentId).sort(byOrder);
	const remaining = siblings.filter((s) => s.id !== payload.id);
	const dragged = siblings.find((s) => s.id === payload.id) ?? { kind: payload.kind, id: payload.id };
	const { insertIdx, list } = insertAround<{ id: string }>(
		remaining,
		remaining.findIndex((s) => s.id === item.id),
		position,
		dragged,
	);
	if (payload.parentId !== parentId) return move(payload.kind, payload.id, parentId, insertIdx);
	const entries: SiblingEntry[] = list.map((i) => ({ kind: itemKindOf(i), id: i.id }));
	return { type: "reorder", args: [parentId, payload.kind, list.map((i) => i.id), entries] };
}

function parseDragPayload(raw: string): DraggedItemPayload | null {
	try {
		return JSON.parse(raw) as DraggedItemPayload;
	} catch {
		return null;
	}
}

/** Claims a tree drag event; false when it carries no tree payload. */
export function acceptDrag(e: DragEvent): boolean {
	if (!e.dataTransfer.types.includes(CHAT_DRAG_TYPE)) return false;
	e.preventDefault();
	e.stopPropagation();
	return true;
}

/** Reads the dragged payload from a drop event, claiming the event when one is present. */
export function readDrop(e: DragEvent): DraggedItemPayload | null {
	const raw = e.dataTransfer.getData(CHAT_DRAG_TYPE);
	if (!raw) return null;
	e.preventDefault();
	e.stopPropagation();
	return parseDragPayload(raw);
}

export function dropPositionIn(e: DragEvent<HTMLDivElement>, kind: Parameters<typeof calculateDropPosition>[2]) {
	const rect = e.currentTarget.getBoundingClientRect();
	return calculateDropPosition(e.clientY - rect.top, rect.height, kind);
}

const prefersReducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

function rowTops(tree: HTMLElement): Map<HTMLElement, number> {
	const rows = tree.querySelectorAll<HTMLElement>("[data-chat-drag-row], [data-folder-id]");
	const treeTop = tree.getBoundingClientRect().top;
	return new Map(Array.from(rows, (row) => [row, row.getBoundingClientRect().top - treeTop]));
}

/** FLIP-animates rows from their captured tops to where they are now; returns a canceller. */
function animateRowsFrom(tree: HTMLElement, positions: Map<HTMLElement, number>): (() => void) | undefined {
	const style = getComputedStyle(tree);
	const duration = Number.parseFloat(style.getPropertyValue("--lh-duration")) * 1.2;
	if (!(duration > 0)) return undefined;
	const easing = style.getPropertyValue("--lh-ease").trim();
	const treeTop = tree.getBoundingClientRect().top;
	const animations = Array.from(positions)
		.map(([row, top]) => ({ row, delta: tree.contains(row) ? top - (row.getBoundingClientRect().top - treeTop) : 0 }))
		.filter(({ row, delta }) => delta && typeof row.animate === "function")
		.map(({ row, delta }) => row.animate([{ transform: `translateY(${delta}px)` }, { transform: "none" }], { duration, easing }));
	return () => animations.forEach((animation) => animation.cancel());
}

/** Captures row positions before a drop so the re-render can animate rows into place. */
export function useDropAnimation(treeRef: RefObject<HTMLDivElement | null>, items: TreeItem[], folders: ChatFolder[]) {
	const positions = useRef<Map<HTMLElement, number> | null>(null);

	useLayoutEffect(() => {
		const captured = positions.current;
		positions.current = null;
		const tree = treeRef.current;
		if (!captured || !tree || prefersReducedMotion()) return undefined;
		return animateRowsFrom(tree, captured);
	}, [treeRef, items, folders]);

	return useCallback(() => {
		const tree = treeRef.current;
		if (tree && !prefersReducedMotion()) positions.current = rowTops(tree);
	}, [treeRef]);
}

