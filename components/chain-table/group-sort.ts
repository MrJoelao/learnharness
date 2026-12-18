import type { GraphNode } from "@/src/core";
import type { ChainSort } from "../chain-table";
import type { ClusterGroup } from "./groups";
import type { Chain } from "./model";

interface SortKeys<T> {
	name: (item: T) => string;
	size: (item: T) => number;
	date: (item: T) => string;
}

/** One comparator for clusters and chains alike: the active column orders,
 *  name is the universal tiebreak (ascending unless name is the active column). */
function sortComparator<T>(sort: ChainSort, collator: Intl.Collator, keys: SortKeys<T>) {
	const byName = (a: T, b: T) => collator.compare(keys.name(a), keys.name(b)) * (sort.col === "name" ? sort.dir : 1);
	const bySize = (a: T, b: T) => (sort.dir === -1 ? keys.size(b) - keys.size(a) : keys.size(a) - keys.size(b));
	const byDate = (a: T, b: T) => (sort.dir === -1 ? keys.date(b).localeCompare(keys.date(a)) : keys.date(a).localeCompare(keys.date(b)));
	if (sort.col === "created") return (a: T, b: T) => byDate(a, b) || byName(a, b);
	if (sort.col === "props") return (a: T, b: T) => bySize(a, b) || byName(a, b);
	return byName;
}

export function sortGroups(list: ClusterGroup[], byId: Map<string, GraphNode>, sort: ChainSort, collator: Intl.Collator, topics: boolean) {
	list.sort(sortComparator<ClusterGroup>(sort, collator, {
		name: (g) => (g.key === "topic-unassigned" && topics ? "\uffff" : (g.label ?? "\uffff")),
		size: (g) => g.nodeIds.length,
		date: (g) => g.newestCreatedAt,
	}));
	const compareChains = sortComparator<Chain>(sort, collator, {
		name: (chain) => byId.get(chain.conclusion)?.name ?? chain.conclusion,
		size: (chain) => chain.premises.length + 1,
		date: (chain) => byId.get(chain.conclusion)?.createdAt ?? "",
	});
	for (const group of list) group.chains.sort(compareChains);
}
