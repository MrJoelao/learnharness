import { fuzzyScore, sourceFileLabel } from "@/src/core";
import type { chainsForSelection, GraphNode, SourceDirectory, TopicOrganization } from "@/src/core";

export type Chain = ReturnType<typeof chainsForSelection>[number];
export type SourceRecords = Map<string, SourceDirectory["sources"][number]>;

export const chainMemberIds = (chain: Chain) => [...chain.premises, chain.conclusion];

/** A chain lives where its CONCLUSION was born (owner ruling). */
export const chainBirth = (chain: Chain, byId: Map<string, GraphNode>) => byId.get(chain.conclusion)?.provenance[0]?.chatId ?? null;

export function sourceLabelFor(birth: string, sourceRecords: SourceRecords, sessions: Record<string, string>, fileSources: Record<string, string>) {
	return sourceRecords.get(birth)?.label ?? sessions[birth] ?? (fileSources[birth] === undefined ? null : sourceFileLabel(fileSources[birth]));
}

/** birth → every node id of the chains born there. */
export function sourceMembership(sourceChains: Chain[], byId: Map<string, GraphNode>) {
	const membership = new Map<string, Set<string>>();
	for (const chain of sourceChains) {
		const birth = byId.get(chain.conclusion)?.provenance[0]?.chatId;
		if (!birth) continue;
		const members = membership.get(birth) ?? new Set<string>();
		for (const id of chainMemberIds(chain)) members.add(id);
		membership.set(birth, members);
	}
	return membership;
}

/** Best member score of a chain (its source name counts as score 0), or null. */
function bestScore(chain: Chain, byId: Map<string, GraphNode>, query: string, matchesSource: (birth: string) => boolean) {
	const birth = byId.get(chain.conclusion)?.provenance[0]?.chatId;
	let best: number | null = birth && matchesSource(birth) ? 0 : null;
	for (const id of chainMemberIds(chain)) {
		const node = byId.get(id);
		const s = node ? fuzzyScore(query, node.name, node.statement, ...node.aliases) : null;
		if (s !== null && (best === null || s > best)) best = s;
	}
	return best;
}

/** The fuzzy filter: a chain is visible when ANY member matches on name,
 *  aliases, or statement; chains rank by best member score. */
export function searchChains(sourceChains: Chain[], byId: Map<string, GraphNode>, query: string, matchesSource: (birth: string) => boolean) {
	return sourceChains
		.map((chain) => ({ chain, best: bestScore(chain, byId, query, matchesSource) }))
		.filter((r): r is { chain: Chain; best: number } => r.best !== null)
		.sort((a, b) => b.best - a.best || (a.chain.id < b.chain.id ? -1 : 1))
		.map(({ chain }) => chain);
}

export function topicIndex(topicOrg: TopicOrganization | null | undefined, byId: Map<string, GraphNode>) {
	const topicByNode = new Map<string, string>();
	const topicLabelById = new Map<string, string>();
	for (const t of topicOrg?.topics ?? []) {
		topicLabelById.set(t.id, t.label);
		for (const m of t.members) {
			if (byId.has(m)) topicByNode.set(m, t.id);
		}
	}
	return { topicByNode, topicLabelById };
}

export function chainTopicLabel(chain: Chain, topicByNode: Map<string, string>, topicLabelById: Map<string, string>) {
	for (const id of [chain.conclusion, ...chain.premises]) {
		const tid = topicByNode.get(id);
		if (tid) return topicLabelById.get(tid) ?? null;
	}
	return null;
}
