import type { Dispatch, KeyboardEvent as ReactKeyboardEvent, SetStateAction } from "react";
import type { SidebarItem } from "@/components/use-sidebar-archive";
import type { useSafeRouter } from "@/components/use-safe-router";
import { pluginPagePath } from "./paths";

type Router = ReturnType<typeof useSafeRouter>;
type SetKbdIndex = Dispatch<SetStateAction<number | null>>;

function stepKbdIndex(i: number | null, dir: 1 | -1, n: number): number {
	return i === null || i >= n ? (dir === 1 ? 0 : n - 1) : (i + dir + n) % n;
}

/** Key handler for the search input: Escape clears/blurs, arrows move the highlight, Enter opens it. */
export function useSearchKeyDown(
	{ query, setQuery, shown }: { query: string; setQuery: (q: string) => void; shown: SidebarItem[] | null },
	kbdIndex: number | null,
	setKbdIndex: SetKbdIndex,
	router: Router,
	selectChat: (id: string) => void,
) {
	return (e: ReactKeyboardEvent<HTMLInputElement>) => {
		if (e.key === "Escape") {
			e.stopPropagation();
			if (query) {
				setQuery("");
				setKbdIndex(null);
			} else {
				e.currentTarget.blur();
			}
			return;
		}
		if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
		const n = shown?.length ?? 0;
		if (n === 0) return;
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			const dir = e.key === "ArrowDown" ? 1 : -1;
			setKbdIndex((i) => stepKbdIndex(i, dir, n));
			return;
		}
		if (e.key === "Enter") {
			const target = shown![kbdIndex !== null && kbdIndex < n ? kbdIndex : 0];
			if (!target) return;
			e.preventDefault();
			if (target.kind === "plugin-page") router.push(pluginPagePath(target));
			else if (target.kind === "workspace") router.push(`/workspaces/${target.id}`);
			else selectChat(target.id);
			setKbdIndex(null);
			e.currentTarget.blur();
		}
	};
}
