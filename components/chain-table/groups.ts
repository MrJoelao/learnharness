import { sourceFileLabel } from "@/src/core";
import type { GraphNode, SourceDirectory, TopicOrganization } from "@/src/core";
import type { ChainSort } from "../chain-table";
import { sortGroups } from "./group-sort";

/** A cluster's chains share the conclusion's birth (owner ruling). This
 *  record is assembled per render from the visible chains. */
export interface ClusterGroup {
	key: string;
	birth: string | null;
	label: string | null;
	kind: "chat" | "notes" | null;
	chains: Chain[];
	nodeIds: string[];
	newestCreatedAt: string;
	rawTopicId?: string;
}

import type { Chain } from "./model";

export function buildSourceGroups({ sourceInventoryPending, directory, searching, matchesSource, visibleChains, byId, sourceRecords, sessions, fileSources, sort }: { sourceInventoryPending: boolean; directory: SourceDirectory | undefined; searching: boolean; matchesSource: (birth: string) => boolean; visibleChains: Chain[]; byId: Map<string, GraphNode>; sourceRecords: Map<string, SourceDirectory["sources"][number]>; sessions: Record<string, string>; fileSources: Record<string, string>; sort: ChainSort }) {
	// Session kinds must arrive before provenance-only source rows can render.
	if (sourceInventoryPending) return [];
	const map = new Map<string, ClusterGroup>();
	for (const source of directory?.sources ?? []) {
		if (searching && !matchesSource(source.id)) continue;
		map.set(source.id, { key: source.id, birth: source.id, label: source.label,
			kind: source.kind === "missing" ? null : source.kind, chains: [], nodeIds: [], newestCreatedAt: "" });
	}
	for (const chain of visibleChains) {
		const conclusion = byId.get(chain.conclusion);
		const birth = conclusion?.provenance[0]?.chatId ?? null;
		const key = birth ?? "\0unlabeled";
		let group = map.get(key);
		if (!group) {
			group = sourceGroup(key, birth, sourceRecords, sessions, fileSources);
			map.set(key, group);
		}
		addSourceChain(group, chain, byId);
	}
	const list = [...map.values()];
	// Existing graph groups retain their newest-member date. Inventory-only
	// rows fall back to record dates; a re-import must not redraft old dates.
	for (const group of list) if (!group.newestCreatedAt && group.birth) group.newestCreatedAt = sourceRecords.get(group.birth)?.createdAt ?? "";
	// Sort law (owner ruling: all three columns sortable — consistency):
	// the active column orders BOTH cluster rows and chains within; name
	// is the universal tiebreak (asc). Unlabeled clusters sort last under
	// name-sort (￿ sentinel).
	sortGroups(list, byId, sort, newCollator(), false);
	return list;
}

export function buildTopicGroups({ groupBy, topicOrg, visibleChains, topicByNode, byId, sort }: { groupBy: "sources" | "topics"; topicOrg: TopicOrganization | null | undefined; visibleChains: Chain[]; topicByNode: Map<string, string>; byId: Map<string, GraphNode>; sort: ChainSort }) {
	if (groupBy !== "topics") return [];
	const map = seedTopicGroups(topicOrg, byId);
	const unassigned = emptyGroup("topic-unassigned", "Unassigned");
	for (const chain of visibleChains) {
		const group = findTopicGroup(topicByNode.get(chain.conclusion), chain, topicByNode, map) ?? unassigned;
		addTopicChain(group, chain, byId);
	}
	const list = [...map.values()].filter((g) => g.chains.length > 0 || g.nodeIds.length > 0);
	if (unassigned.chains.length > 0) list.push(unassigned);
	sortGroups(list, byId, sort, newCollator(), true);
	return list;
}

function newCollator() {
	return new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
}

function emptyGroup(key: string, label: string): ClusterGroup {
	return { key, birth: null, label, kind: null, chains: [], nodeIds: [], newestCreatedAt: "" };
}

function seedTopicGroups(topicOrg: TopicOrganization | null | undefined, byId: Map<string, GraphNode>) {
	const map = new Map<string, ClusterGroup>();
	for (const topic of topicOrg?.topics ?? []) {
		const liveMembers = topic.members.filter((m) => byId.has(m));
		if (liveMembers.length === 0 && !topic.overriddenAt) continue;
		map.set(topic.id, { ...emptyGroup(`topic-${topic.id}`, topic.label), nodeIds: liveMembers, rawTopicId: topic.id });
	}
	return map;
}

function addTopicChain(group: ClusterGroup, chain: Chain, byId: Map<string, GraphNode>) {
	group.chains.push(chain);
	for (const id of [...chain.premises, chain.conclusion]) {
		if (byId.has(id) && !group.nodeIds.includes(id)) group.nodeIds.push(id);
		bumpNewest(group, byId.get(id)?.createdAt ?? "");
	}
}

function bumpNewest(group: ClusterGroup, createdAt: string) {
	if (createdAt > group.newestCreatedAt) group.newestCreatedAt = createdAt;
}

function sourceGroup(key: string, birth: string | null, sourceRecords: Map<string, SourceDirectory["sources"][number]>, sessions: Record<string, string>, fileSources: Record<string, string>): ClusterGroup {
	const label = birth === null ? null : (sourceRecords.get(birth)?.label ?? sessions[birth] ?? (fileSources[birth] === undefined ? null : sourceFileLabel(fileSources[birth])));
	const kind = birth === null ? null : sessions[birth] !== undefined ? "chat" : fileSources[birth] !== undefined ? "notes" : null;
	return { key, birth, label, kind, chains: [], nodeIds: [], newestCreatedAt: "" };
}

function findTopicGroup(tid: string | undefined, chain: Chain, topicByNode: Map<string, string>, groups: Map<string, ClusterGroup>) {
	const direct = tid ? groups.get(tid) : undefined;
	if (direct) return direct;
	for (const premise of chain.premises) {
		const id = topicByNode.get(premise);
		if (id && groups.has(id)) return groups.get(id);
	}
	return undefined;
}

function addSourceChain(group: ClusterGroup, chain: Chain, byId: Map<string, GraphNode>) {
	group.chains.push(chain);
	for (const id of [...chain.premises, chain.conclusion]) {
		if (!group.nodeIds.includes(id)) group.nodeIds.push(id);
		bumpNewest(group, byId.get(id)?.createdAt ?? "");
	}
}
