import { useEffect, useState } from "react";

/** Searches still expand sources/folders by default, but explicit keyboard
 *  or pointer collapses remain effective until the search changes. */
export function useSearchFolds(query: string, onToggleCluster: (id: string) => void) {
	const [searchFolds, setSearchFolds] = useState({ query, ids: new Set<string>() });
	useEffect(() => { setSearchFolds({ query, ids: new Set() }); }, [query]);
	const foldedClusters = searchFolds.query === query ? searchFolds.ids : new Set<string>();
	const toggleCluster = (id: string) => {
		if (!query.trim()) { onToggleCluster(id); return; }
		setSearchFolds((previous) => {
			const ids = new Set(previous.query === query ? previous.ids : []);
			if (ids.has(id)) ids.delete(id); else ids.add(id);
			return { query, ids };
		});
	};
	return { foldedClusters, toggleCluster };
}
