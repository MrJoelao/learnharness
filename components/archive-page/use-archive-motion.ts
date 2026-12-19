import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { ChatFolder, ChatOrganizationAction } from "@/src/core";
import type { OrganizationActionV2 as OrganizationAction } from "@/src/core";
import type { ArchiveItem } from "./types";

type RowMotion = { kind: "exit"; row: HTMLElement; clone: HTMLElement } | { kind: "return" };

const prefersReducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const findRow = (page: HTMLElement, testId: string) =>
	page.querySelector<HTMLElement>(`[data-testid="${CSS.escape(testId)}"]`);

const canAnimate = (page: HTMLElement) => !prefersReducedMotion() && typeof page.animate === "function";

/** A fixed, inert copy of a row that can fade out after the real row has left the DOM. */
function cloneRowForExit(row: HTMLElement): HTMLElement {
	const { top, left, width, height } = row.getBoundingClientRect();
	const clone = row.cloneNode(true) as HTMLElement;
	clone.removeAttribute("data-testid");
	clone.removeAttribute("id");
	clone.querySelectorAll("[id], [data-testid]").forEach(element => { element.removeAttribute("id"); element.removeAttribute("data-testid"); });
	clone.setAttribute("aria-hidden", "true");
	clone.inert = true;
	Object.assign(clone.style, { position: "fixed", top: `${top}px`, left: `${left}px`, width: `${width}px`, height: `${height}px`, margin: "0", zIndex: "50", pointerEvents: "none" });
	return clone;
}

function playExit(
	page: HTMLElement,
	testId: string,
	motion: { row: HTMLElement; clone: HTMLElement },
	active: Map<string, Animation>,
	timing: { duration: number; easing: string },
) {
	const { clone } = motion;
	if (page.contains(motion.row) || typeof clone.animate !== "function") return;
	page.append(clone);
	const animation = clone.animate([
		{ opacity: 1, transform: "none" },
		{ opacity: 0, transform: "translateY(-4px)" },
	], { ...timing, fill: "forwards" });
	active.set(testId, animation);
	const clear = () => {
		clone.remove();
		if (active.get(testId) === animation) active.delete(testId);
	};
	void animation.finished.then(clear, clear);
}

function playMotion(
	page: HTMLElement,
	testId: string,
	motion: RowMotion,
	active: Map<string, Animation>,
	timing: { duration: number; easing: string },
) {
	if (motion.kind === "exit") {
		playExit(page, testId, motion, active, timing);
		return;
	}
	active.get(testId)?.cancel();
	findRow(page, testId)?.animate?.([
		{ opacity: 0, transform: "translateY(4px)" },
		{ opacity: 1, transform: "none" },
	], timing);
}

/** Plays the queued motions whose row has now reached its destination list. */
function settleMotions(
	page: HTMLElement,
	pending: Map<string, RowMotion>,
	active: Map<string, Animation>,
	isArchived: (testId: string) => boolean,
) {
	if (!pending.size) return;
	const duration = Number.parseFloat(getComputedStyle(page).getPropertyValue("--lh-duration")) * 1.2;
	const timing = { duration, easing: getComputedStyle(page).getPropertyValue("--lh-ease").trim() };
	const animate = !prefersReducedMotion() && duration > 0;
	for (const [testId, motion] of pending) {
		if (isArchived(testId) !== (motion.kind === "return")) continue;
		pending.delete(testId);
		if (animate) playMotion(page, testId, motion, active, timing);
	}
}

/** Queues the motion for a restore/archive action so it plays once the lists update. */
function recordRowMotion(page: HTMLElement, pending: Map<string, RowMotion>, action: OrganizationAction | ChatOrganizationAction) {
	if (!canAnimate(page) || (action.action !== "restore" && action.action !== "archive")) return;
	const testId = `archive-${action.kind === "folder" ? "folder" : "chat"}-${action.id}`;
	if (action.action === "archive") {
		pending.set(testId, { kind: "return" });
		return;
	}
	const row = findRow(page, testId);
	if (row) pending.set(testId, { kind: "exit", row, clone: cloneRowForExit(row) });
}

/** Fade rows in/out when they move between the archive and the active tree. */
export function useArchiveMotion(archivedFolders: ChatFolder[], archivedChats: ArchiveItem[]) {
	const pageRef = useRef<HTMLElement>(null);
	const pending = useRef(new Map<string, RowMotion>());
	const exitingRows = useRef(new Map<string, Animation>());

	useLayoutEffect(() => {
		const page = pageRef.current;
		if (page) settleMotions(page, pending.current, exitingRows.current, (testId) =>
			archivedFolders.some(folder => `archive-folder-${folder.id}` === testId)
			|| archivedChats.some(chat => `archive-chat-${chat.id}` === testId));
	}, [archivedChats, archivedFolders]);

	useEffect(() => {
		const active = exitingRows.current;
		return () => active.forEach(animation => animation.cancel());
	}, []);

	const recordMotion = useCallback((action: OrganizationAction | ChatOrganizationAction) => {
		if (pageRef.current) recordRowMotion(pageRef.current, pending.current, action);
	}, []);

	return { pageRef, recordMotion };
}
