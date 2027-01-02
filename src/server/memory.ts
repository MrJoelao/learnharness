import { emit } from "../core/events.ts";
import { getGraph, graphSnapshot } from "../core/graph.ts";
import {
	buildNodeResolutionIndex,
	buildReviewQueue,
	DEFAULT_REVIEW_BATCH_SIZE,
	evaluateGraphMemory,
	extractChatMemoryObservations,
	recomputeMemoryRecords,
	resolveObservationNodeIds,
} from "../core/memory.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { GraphChain, GraphNode, GraphSnapshot } from "../core/contracts/graph.ts";
import type { CourseReviewCount, MemoryObservation, NodeMemoryRecord, NodeMemoryView, ReviewQueueSummary } from "../core/contracts/memory.ts";
import { stores } from "./stores.ts";

type OrganizationData = Pick<ReturnType<typeof stores.organizationV2Store.read>, "folders" | "placements">;

let cachedRecords: {
	observations: readonly MemoryObservation[];
	nodes: readonly GraphNode[];
	chains: readonly GraphChain[];
	records: Map<string, NodeMemoryRecord>;
} | null = null;

function sameProvenance(
	a: readonly GraphNode["provenance"][number][],
	b: readonly GraphNode["provenance"][number][],
): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i]!.chatId !== b[i]!.chatId || a[i]!.messageId !== b[i]!.messageId) return false;
	}
	return true;
}

function sameGraphTopology(
	prevNodes: readonly GraphNode[],
	nodes: readonly GraphNode[],
	prevChains: readonly GraphChain[],
	chains: readonly GraphChain[],
): boolean {
	if (prevNodes.length !== nodes.length || prevChains.length !== chains.length) return false;
	for (let i = 0; i < nodes.length; i++) {
		const prev = prevNodes[i]!;
		const next = nodes[i]!;
		if (prev.id !== next.id || !sameProvenance(prev.provenance, next.provenance)) return false;
	}
	for (let i = 0; i < chains.length; i++) {
		const prev = prevChains[i]!;
		const next = chains[i]!;
		if (prev.id !== next.id || prev.conclusion !== next.conclusion || prev.premises.length !== next.premises.length) {
			return false;
		}
		for (let j = 0; j < next.premises.length; j++) {
			if (prev.premises[j] !== next.premises[j]) return false;
		}
	}
	return true;
}

export function getMemoryRecords(
	observations: readonly MemoryObservation[],
	nodes: readonly GraphNode[],
	chains: readonly GraphChain[],
): Map<string, NodeMemoryRecord> {
	if (
		cachedRecords &&
		cachedRecords.observations === observations &&
		sameGraphTopology(cachedRecords.nodes, nodes, cachedRecords.chains, chains)
	) {
		return cachedRecords.records;
	}
	const records = recomputeMemoryRecords(observations, nodes, chains);
	cachedRecords = { observations, nodes, chains, records };
	return records;
}

function collectCourseSourceIdsFromOrg(org: OrganizationData, courseId: string): Set<string> {
	const folder = org.folders.find((f) => f.id === courseId && !f.archivedAt);
	if (!folder || !folder.course) return new Set();

	const folderIds = new Set<string>([courseId]);
	let grew = true;
	while (grew) {
		grew = false;
		for (const candidate of org.folders) {
			if (candidate.archivedAt) continue;
			if (candidate.parentId && folderIds.has(candidate.parentId) && !folderIds.has(candidate.id)) {
				folderIds.add(candidate.id);
				grew = true;
			}
		}
	}

	const sourceIds = new Set<string>();
	for (const lesson of folder.course.lessons) {
		sourceIds.add(lesson.chatId);
	}
	for (const source of folder.course.sources) {
		sourceIds.add(source.sourceId);
	}
	for (const [key, placement] of Object.entries(org.placements)) {
		if (placement.archivedAt) continue;
		const chatId = key.startsWith("chat:") ? key.slice("chat:".length) : !key.includes(":") ? key : null;
		if (!chatId) continue;
		if (placement.folderId && folderIds.has(placement.folderId)) {
			sourceIds.add(chatId);
		}
	}
	return sourceIds;
}

export function courseNodeIdsFromData(org: OrganizationData, nodes: readonly GraphNode[], courseId: string): Set<string> {
	const sourceIds = collectCourseSourceIdsFromOrg(org, courseId);
	if (sourceIds.size === 0) return new Set();
	const out = new Set<string>();
	for (const node of nodes) {
		if (node.provenance.some((pt) => sourceIds.has(pt.chatId))) {
			out.add(node.id);
		}
	}
	return out;
}

export function indexCourseNodes(
	org: OrganizationData,
	nodes: readonly GraphNode[],
	courseIds: readonly string[],
): ReadonlyMap<string, readonly GraphNode[]> {
	const folderById = new Map<string, (typeof org.folders)[number]>();
	const childrenByParent = new Map<string, string[]>();
	for (const folder of org.folders) {
		if (folder.archivedAt) continue;
		folderById.set(folder.id, folder);
		if (folder.parentId) {
			const list = childrenByParent.get(folder.parentId);
			if (list) list.push(folder.id);
			else childrenByParent.set(folder.parentId, [folder.id]);
		}
	}

	const chatsByFolder = new Map<string, string[]>();
	for (const [key, placement] of Object.entries(org.placements)) {
		if (placement.archivedAt || !placement.folderId) continue;
		const chatId = key.startsWith("chat:") ? key.slice("chat:".length) : !key.includes(":") ? key : null;
		if (!chatId) continue;
		const list = chatsByFolder.get(placement.folderId);
		if (list) list.push(chatId);
		else chatsByFolder.set(placement.folderId, [chatId]);
	}

	const coursesBySourceId = new Map<string, string[]>();
	const nodesByCourse = new Map<string, GraphNode[]>();
	const linkSource = (sourceId: string, courseId: string) => {
		const courses = coursesBySourceId.get(sourceId);
		if (courses) courses.push(courseId);
		else coursesBySourceId.set(sourceId, [courseId]);
	};

	for (const courseId of courseIds) {
		nodesByCourse.set(courseId, []);
		const root = folderById.get(courseId);
		if (!root || !root.course) continue;
		const seenSources = new Set<string>();
		for (const lesson of root.course.lessons) {
			if (!seenSources.has(lesson.chatId)) {
				seenSources.add(lesson.chatId);
				linkSource(lesson.chatId, courseId);
			}
		}
		for (const source of root.course.sources) {
			if (!seenSources.has(source.sourceId)) {
				seenSources.add(source.sourceId);
				linkSource(source.sourceId, courseId);
			}
		}
		const queue = [courseId];
		const visitedFolders = new Set<string>([courseId]);
		for (let i = 0; i < queue.length; i++) {
			const fid = queue[i]!;
			for (const chatId of chatsByFolder.get(fid) ?? []) {
				if (!seenSources.has(chatId)) {
					seenSources.add(chatId);
					linkSource(chatId, courseId);
				}
			}
			for (const childId of childrenByParent.get(fid) ?? []) {
				if (!visitedFolders.has(childId)) {
					visitedFolders.add(childId);
					queue.push(childId);
				}
			}
		}
	}

	for (const node of nodes) {
		const memberships = new Set<string>();
		for (const { chatId } of node.provenance) {
			for (const courseId of coursesBySourceId.get(chatId) ?? []) memberships.add(courseId);
		}
		for (const courseId of memberships) nodesByCourse.get(courseId)?.push(node);
	}
	return nodesByCourse;
}

export function courseNodeIds(courseId: string): Set<string> {
	const org = stores.organizationV2Store.read();
	const { nodes } = getGraph(stores.graphStore);
	return courseNodeIdsFromData(org, nodes, courseId);
}

export function recordChatMemory(chatId: string, record: ChatRecord | null = stores.chatStore.getChat(chatId)): boolean {
	if (!record) return false;
	const { nodes } = getGraph(stores.graphStore);
	const observations = extractChatMemoryObservations(record, nodes);
	if (observations.length === 0) return false;
	const changed = stores.memoryStore.upsertObservations(observations);
	if (changed) emit("memory-changed", {});
	return changed;
}

export function reconcileMemoryForGraph(): boolean {
	const { nodes } = getGraph(stores.graphStore);
	const observations = stores.memoryStore.readObservations();
	if (observations.length === 0) return false;
	const nodeIndex = buildNodeResolutionIndex(nodes);
	const updated = observations.map((obs) => {
		if (!obs.anchorMessageIds?.length) return obs;
		const resolved = resolveObservationNodeIds(obs, nodes, nodeIndex);
		return { ...obs, nodeIds: resolved };
	});
	const changed = stores.memoryStore.upsertObservations(updated);
	if (changed) emit("memory-changed", {});
	return changed;
}

export function resetMemoryProfile(): void {
	cachedRecords = null;
	stores.memoryStore.clear();
	emit("memory-changed", {});
}

export function graphMemorySnapshot(
	nowMs: number = Date.now(),
	{ nodes, chains } = getGraph(stores.graphStore),
): Record<string, NodeMemoryView> {
	const observations = stores.memoryStore.readObservations();
	const records = getMemoryRecords(observations, nodes, chains);
	return evaluateGraphMemory(records, nodes, chains, nowMs);
}

export function reviewQueueSnapshot(options: {
	courseId?: string;
	clusterId?: string;
	nodeIds?: readonly string[];
	maxItems?: number;
	nowMs?: number;
	graph?: GraphSnapshot;
	organization?: OrganizationData;
	courseNodes?: readonly GraphNode[];
	prerequisiteIds?: ReadonlySet<string>;
} = {}): ReviewQueueSummary {
	const nowMs = options.nowMs ?? Date.now();
	const { nodes, chains } = options.graph
		? { nodes: options.graph.propositions, chains: options.graph.chains }
		: getGraph(stores.graphStore);
	const memoryById = options.graph?.memory ?? graphMemorySnapshot(nowMs, { nodes, chains });

	let allowedNodeIds: Set<string> | undefined;
	if (options.courseId) {
		const org = options.organization ?? stores.organizationV2Store.read();
		if (!options.courseNodes) allowedNodeIds = courseNodeIdsFromData(org, nodes, options.courseId);
	} else if (options.clusterId) {
		const snap = options.graph ?? graphSnapshot(stores);
		const cluster = snap.clusters.find((c) => c.id === options.clusterId);
		allowedNodeIds = new Set(cluster?.members ?? []);
	} else if (options.nodeIds && options.nodeIds.length > 0) {
		allowedNodeIds = new Set(options.nodeIds);
	}

	return buildReviewQueue(options.courseId ? options.courseNodes ?? nodes : nodes, chains, memoryById, {
		allowedNodeIds,
		prerequisiteIds: options.prerequisiteIds,
		maxItems: options.maxItems ?? DEFAULT_REVIEW_BATCH_SIZE,
	});
}

export function courseReviewCounts(nowMs: number = Date.now()): CourseReviewCount[] {
	const org = stores.organizationV2Store.read();
	const courses = org.folders.filter((f) => !f.archivedAt && f.course);
	if (courses.length === 0) return [];

	const { nodes, chains } = getGraph(stores.graphStore);
	const observations = stores.memoryStore.readObservations();
	const records = getMemoryRecords(observations, nodes, chains);
	const memoryById = evaluateGraphMemory(records, nodes, chains, nowMs);

	const nodesByCourse = indexCourseNodes(org, nodes, courses.map((c) => c.id));
	const prerequisiteIds = new Set(chains.flatMap((c) => c.premises));

	return courses.map((courseFolder) => {
		const courseNodes = nodesByCourse.get(courseFolder.id) ?? [];
		const summary = buildReviewQueue(courseNodes, chains, memoryById, { prerequisiteIds });
		return {
			courseId: courseFolder.id,
			totalDue: summary.totalDue,
			fragileCount: summary.fragileCount,
			decayingCount: summary.decayingCount,
		};
	});
}
