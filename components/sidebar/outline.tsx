import type { KeyboardEvent } from "react";
import { cn } from "@/lib/utils";

export function OutlineGuide({ indent, last, active, trunk = false }: {
	indent: number;
	last: boolean;
	active: boolean;
	trunk?: boolean;
}) {
	if (trunk && last) return null;
	return (
		<span
			aria-hidden="true"
			data-outline-guide={trunk ? "trunk" : last ? "elbow" : "branch"}
			data-outline-active={active || undefined}
			style={{ left: indent - 10 }}
			className={cn(
				"pointer-events-none absolute z-1",
				active ? "border-primary/55" : "border-muted-foreground/30",
				trunk ? "inset-y-0 border-l" : "top-0 h-1/2 w-1.5 border-b",
				!trunk && last && "border-l",
			)}
		/>
	);
}

const branchSelector = "[data-folder-id], button[aria-expanded]";
const rowSelector = `${branchSelector}, [data-session-id], [data-workspace-id], [data-plugin-page-id]`;

export function handleOutlineKeyDown(event: KeyboardEvent<HTMLDivElement>) {
	const row = event.target;
	if (!(row instanceof Element) || !row.matches(rowSelector) || event.defaultPrevented) return;
	if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
		event.preventDefault();
		row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
		return;
	}
	if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;

	const children = row.matches(branchSelector)
		? row.closest("[data-outline-node]")?.querySelector(":scope > [data-outline-children]:not([inert])")
		: null;
	let next: HTMLElement | null | undefined;
	switch (event.key) {
		case "ArrowUp":
		case "ArrowDown": {
			const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(rowSelector))
				.filter((candidate) => !candidate.closest("[inert]"));
			const index = rows.findIndex((candidate) => candidate === row);
			next = rows[index + (event.key === "ArrowUp" ? -1 : 1)];
			break;
		}
		case "ArrowRight":
			next = children?.querySelector<HTMLElement>(rowSelector);
			break;
		case "ArrowLeft":
			next = row.closest("[data-outline-children]")?.parentElement?.querySelector<HTMLElement>(rowSelector);
			break;
		default:
			return;
	}

	event.preventDefault();
	next?.focus();
}
