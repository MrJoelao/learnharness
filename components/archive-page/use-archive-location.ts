import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { useSafeRouter } from "@/components/use-safe-router";
import type { KindFilter } from "./types";

function useSafeSearchParams() {
	try {
		const sp = useSearchParams();
		if (sp) return sp;
	} catch {
		// fallback
	}
	if (typeof window !== "undefined" && window.location?.search !== undefined) {
		return new URLSearchParams(window.location.search);
	}
	return null;
}

function parseKind(value: string | null | undefined): KindFilter {
	return value === "teach" || value === "practice" ? value : "all";
}

/** URL-derived selection (/archive, ?view=unorganized, ?folder=<id>) and the filters seeded from it. */
export function useArchiveLocation(
	router: ReturnType<typeof useSafeRouter>,
	initial: { searchQuery?: string; kindFilter?: KindFilter },
) {
	const searchParams = useSafeSearchParams();
	const [searchQuery, setSearchQuery] = useState(() => initial.searchQuery ?? searchParams?.get("q") ?? "");
	const [kindFilter, setKindFilter] = useState<KindFilter>(
		() => initial.kindFilter ?? parseKind(searchParams?.get("kind")),
	);

	const [, setLocationKey] = useState(0);
	useEffect(() => {
		const onPopState = () => setLocationKey((k) => k + 1);
		window.addEventListener("popstate", onPopState);
		return () => window.removeEventListener("popstate", onPopState);
	}, []);

	useEffect(() => {
		const onSelectFolder = (e: Event) => {
			const { folderId } = (e as CustomEvent<{ folderId: string | null }>).detail ?? {};
			if (!folderId || folderId === "all") {
				router.push("/archive");
			} else if (folderId === "unorganized") {
				router.push("/archive?view=unorganized");
			} else {
				router.push(`/archive?folder=${folderId}`);
			}
		};
		window.addEventListener("lh:archive-select-folder", onSelectFolder);
		return () => window.removeEventListener("lh:archive-select-folder", onSelectFolder);
	}, [router]);

	return {
		searchQuery,
		setSearchQuery,
		kindFilter,
		setKindFilter,
		currentFolderId: searchParams?.get("folder") ?? null,
		currentView: searchParams?.get("view") ?? null,
	};
}
