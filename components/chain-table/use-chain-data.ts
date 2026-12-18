import { useCallback, useMemo } from "react";
import { chainsForSelection, chainSourceDirectory } from "@/src/core";
import type { GraphChain, GraphNode, SourceDirectory, TopicOrganization } from "@/src/core";
import { sourceNameMatches } from "../source-folder-tree";
import type { ChainSort } from "../chain-table";
import { buildSourceGroups, buildTopicGroups } from "./groups";
import { chainBirth, chainTopicLabel, searchChains, sourceLabelFor, sourceMembership, topicIndex, type Chain } from "./model";

interface SourceDataInput {
	nodes: GraphNode[];
	storedChains: GraphChain[];
	sessions: Record<string, string>;
	fileSources: Record<string, string>;
	query: string;
	sort: ChainSort;
	fullDirectory: SourceDirectory | undefined;
	sourceInventoryPending: boolean;
}

/** Everything the SOURCES grouping derives from props: lookup maps, the
 *  chains that survive the practice-source + fuzzy filters, and the groups. */
export function useSourceData({ nodes, storedChains, sessions, fileSources, query, sort, fullDirectory, sourceInventoryPending }: SourceDataInput) {
	const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
	const directory = useMemo(() => fullDirectory && chainSourceDirectory(fullDirectory), [fullDirectory]);
	const hiddenSourceIds = useMemo(() => new Set(fullDirectory?.sources.filter((s) => s.chatKind === "practice").map((s) => s.id)), [fullDirectory]);
	const sourceRecords = useMemo(() => new Map(directory?.sources.map((s) => [s.id, s])), [directory]);
	const matchesSource = useCallback((birth: string) => sourceNameMatches(directory, birth, sourceLabelFor(birth, sourceRecords, sessions, fileSources), query),
	[directory, sourceRecords, sessions, fileSources, query]);
	const chains = useMemo(() => chainsForSelection(nodes, storedChains), [nodes, storedChains]);
	// Filter source groups, not global nodes: shared premises remain visible
	// in teaching/notes groups. Keep the graph-wide header and pick set intact.
	const sourceChains = useMemo(() => chains.filter((chain) =>
		!hiddenSourceIds.has(byId.get(chain.conclusion)?.provenance[0]?.chatId ?? "")), [chains, byId, hiddenSourceIds]);
	const searching = query.trim() !== "";
	const allSourceNodes = useMemo(() => sourceMembership(sourceChains, byId), [sourceChains, byId]);
	const visibleChains = useMemo(
		() => (searching ? searchChains(sourceChains, byId, query, matchesSource) : sourceChains),
		[sourceChains, byId, query, searching, matchesSource],
	);
	// Group the visible chains by their CONCLUSION's birth (owner ruling).
	// Unlabeled births (provenance gone / never named) form one honest
	// muted group, sorted last under name-sort.
	const groups = useMemo(() => buildSourceGroups({ sourceInventoryPending, directory, searching, matchesSource, visibleChains, byId, sourceRecords, sessions, fileSources, sort }), [visibleChains, byId, sessions, fileSources, sort, directory, sourceRecords, searching, matchesSource, sourceInventoryPending]);
	return { byId, directory, sourceRecords, chains, searching, allSourceNodes, visibleChains, groups };
}

interface TopicDataInput {
	groupBy: "sources" | "topics";
	topicOrg: TopicOrganization | null | undefined;
	visibleChains: Chain[];
	byId: Map<string, GraphNode>;
	sort: ChainSort;
	sourceRecords: Map<string, SourceDirectory["sources"][number]>;
	sessions: Record<string, string>;
	fileSources: Record<string, string>;
}

/** The TOPICS grouping plus the per-chain badge labels both modes show. */
export function useTopicData({ groupBy, topicOrg, visibleChains, byId, sort, sourceRecords, sessions, fileSources }: TopicDataInput) {
	const { topicByNode, topicLabelById } = useMemo(() => topicIndex(topicOrg, byId), [topicOrg, byId]);
	const topicLabelOf = useCallback((chain: Chain) => chainTopicLabel(chain, topicByNode, topicLabelById), [topicByNode, topicLabelById]);
	const sourceLabelOf = useCallback((chain: Chain) => {
		const birth = chainBirth(chain, byId);
		return birth ? sourceLabelFor(birth, sourceRecords, sessions, fileSources) : null;
	}, [byId, sourceRecords, sessions, fileSources]);
	const topicGroups = useMemo(() => buildTopicGroups({ groupBy, topicOrg, visibleChains, topicByNode, byId, sort }), [groupBy, topicOrg, visibleChains, topicByNode, byId, sort]);
	return { topicLabelOf, sourceLabelOf, topicGroups };
}
