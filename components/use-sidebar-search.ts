import { useCallback, useEffect, useMemo, useState } from "react";
import { fuzzyScore, type ChatDirectoryItem, type PluginPageDirectoryEntry, type WorkspaceDirectoryEntry } from "@/src/core";

type SidebarItem = ChatDirectoryItem | WorkspaceDirectoryEntry | PluginPageDirectoryEntry;

/** The three-way kind filter (practice sessions, owner 2026-10-04):
 *  Teaching / All / Practice — a client-side filter over the same
 *  snapshot, persisted in localStorage, defaulting to All. */
export type SessionKindFilter = "teach" | "all" | "practice";
const KIND_FILTER_KEY = "lh:session-kind-filter";

export function useSidebarSearch(activeChats: SidebarItem[]) {
	const [query, setQuery] = useState("");
	const [kindFilter, setKindFilter] = useState<SessionKindFilter>("all");

	useEffect(() => {
		const stored = window.localStorage.getItem(KIND_FILTER_KEY);
		if (stored === "teach" || stored === "all" || stored === "practice") setKindFilter(stored);
	}, []);
	const setFilter = useCallback((f: SessionKindFilter) => {
		setKindFilter(f);
		window.localStorage.setItem(KIND_FILTER_KEY, f);
	}, []);

	/* FUZZY: subsequence match ranked by fuzzyScore over ACTIVE chats & workspaces */
	const shown = useMemo(() => {
		const q = query.trim();
		let list = activeChats;
		if (list && kindFilter !== "all") {
			list = list.filter((c) => c.kind === "workspace" || c.kind === "plugin-page" || (("kind" in c && c.kind ? c.kind : "teach") === kindFilter));
		}
		if (!list) return list ?? null;
		if (!q) return list;
		return list
			.map((c) => ({ c, score: fuzzyScore(q, c.title) }))
			.filter((r): r is { c: SidebarItem; score: number } => r.score !== null)
			.sort((a, b) => b.score - a.score)
			.map((r) => r.c);
	}, [activeChats, query, kindFilter]);

	return { query, setQuery, kindFilter, setFilter, shown };
}
