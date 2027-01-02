import type { ChatRecord } from "./contracts/chat.ts";
import type { GraphChain, GraphNode } from "./contracts/graph.ts";
import type {
	AutonomySummary,
	BlindSpotItem,
	BlindSpotsSummary,
	CalibrationBucket,
	CalibrationBucketId,
	CalibrationSummary,
	CalibrationVerdict,
	HintRung,
	MemoryObservation,
	MemorySignalKind,
	MemoryState,
	NodeMemoryRecord,
	NodeMemoryView,
	PracticeMissClass,
	PracticeOutcomeKind,
	ReviewQueueItem,
	ReviewQueueSummary,
	StudyMetacognitionSummary,
} from "./contracts/memory.ts";
import type { LhMessage } from "./native-messages.ts";
import { PRACTICE_CONCLUDE_TOOL, PRACTICE_PROBLEM_TOOL } from "./native-messages/problem-scan.ts";
import { normalizeQuizType, type QuestionAnswerData } from "./question-core.ts";

const MS_PER_DAY = 86_400_000;

export const DECAYING_RETRIEVABILITY_THRESHOLD = 0.72;
export const DEFAULT_REVIEW_BATCH_SIZE = 6;
export const MAX_FIRE_DEPTH = 4;
export const HIGH_CONFIDENCE_ERROR_THRESHOLD = 80;
export const MIN_CALIBRATION_SAMPLES = 5;

const HEAVY_HINT_RUNGS = new Set<string>(["R3", "R4", "R5"]);
const LIGHT_HINT_RUNGS = new Set<string>(["R0", "R1"]);

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

export function classifyObservationSignal(obs: MemoryObservation): Exclude<MemorySignalKind, "implicit_credit" | "premise_failed"> {
	const wrong = !obs.correct || obs.dontKnow === true || obs.outcome === "surrendered" || obs.outcome === "movedOn";
	if (obs.source === "cold_assessment") {
		if (wrong) {
			const highConfidence = obs.dontKnow !== true && typeof obs.confidence === "number" && obs.confidence >= HIGH_CONFIDENCE_ERROR_THRESHOLD;
			return highConfidence ? "high_confidence_error" : "failed";
		}
		if (typeof obs.confidence === "number" && obs.confidence < 50) {
			return "low_confidence";
		}
		if (obs.outcome === "solvedWithHints" || obs.rung === "R2") {
			return "assisted_pass";
		}
		return "autonomous_pass";
	}
	if (obs.source === "teach_back") {
		if (wrong) {
			const highConfidence = obs.dontKnow !== true && typeof obs.confidence === "number" && obs.confidence >= HIGH_CONFIDENCE_ERROR_THRESHOLD;
			return highConfidence ? "high_confidence_error" : "failed";
		}
		if (obs.outcome === "solvedWithHints" || obs.rung === "R2") {
			return "assisted_pass";
		}
		return "autonomous_pass";
	}
	if (wrong) {
		const highConfidence = obs.dontKnow !== true && typeof obs.confidence === "number" && obs.confidence >= HIGH_CONFIDENCE_ERROR_THRESHOLD;
		return highConfidence ? "high_confidence_error" : "failed";
	}
	if (typeof obs.rung === "string" && HEAVY_HINT_RUNGS.has(obs.rung)) {
		return "heavy_hints";
	}
	if (typeof obs.confidence === "number" && obs.confidence < 50) {
		return "low_confidence";
	}
	if (obs.outcome === "solvedWithHints" || obs.rung === "R2") {
		return "assisted_pass";
	}
	return "autonomous_pass";
}

export function computeRetrievability(record: Pick<NodeMemoryRecord, "stabilityDays" | "lastReviewedAt">, nowMs: number): number {
	const lastMs = Date.parse(record.lastReviewedAt);
	if (!Number.isFinite(lastMs)) return 0;
	const elapsedDays = Math.max(0, (nowMs - lastMs) / MS_PER_DAY);
	const stability = Math.max(0.1, record.stabilityDays);
	return clamp(Math.exp(-elapsedDays / stability), 0, 1);
}

function buildChainIndexes(chains: readonly GraphChain[]) {
	const premisesByConclusion = new Map<string, GraphChain[]>();
	const chainsByPremise = new Map<string, GraphChain[]>();
	for (const chain of chains) {
		const byC = premisesByConclusion.get(chain.conclusion) ?? [];
		byC.push(chain);
		premisesByConclusion.set(chain.conclusion, byC);
		for (const premise of chain.premises) {
			const byP = chainsByPremise.get(premise) ?? [];
			byP.push(chain);
			chainsByPremise.set(premise, byP);
		}
	}
	return { premisesByConclusion, chainsByPremise };
}

function clearDestabilizerEntry(
	records: Map<string, NodeMemoryRecord>,
	nodeId: string,
	repairedPremiseId: string,
): void {
	const rec = records.get(nodeId);
	if (!rec?.destabilizedBy?.includes(repairedPremiseId)) return;
	const remaining = rec.destabilizedBy.filter((id) => id !== repairedPremiseId);
	if (remaining.length === 0) {
		if (rec.directReviews === 0 && rec.implicitReviews === 0 && rec.lastSignal === "premise_failed") {
			records.delete(nodeId);
			return;
		}
		const clearedFragile = rec.lastSignal === "premise_failed" ? false : rec.fragile;
		records.set(nodeId, {
			...rec,
			fragile: clearedFragile,
			urgencyBoost: clearedFragile ? rec.urgencyBoost : Math.max(0, rec.urgencyBoost * 0.25),
			destabilizedBy: undefined,
		});
	} else {
		records.set(nodeId, { ...rec, destabilizedBy: remaining });
	}
}

function removeDestabilizer(
	records: Map<string, NodeMemoryRecord>,
	repairedPremiseId: string,
	chainsByPremise?: ReadonlyMap<string, GraphChain[]>,
): void {
	if (!chainsByPremise) {
		for (const nodeId of records.keys()) {
			clearDestabilizerEntry(records, nodeId, repairedPremiseId);
		}
		return;
	}
	const outgoingRoot = chainsByPremise.get(repairedPremiseId);
	if (!outgoingRoot || outgoingRoot.length === 0) return;
	const visited = new Set<string>([repairedPremiseId]);
	const queue: Array<{ id: string; depth: number }> = [{ id: repairedPremiseId, depth: 0 }];
	for (let head = 0; head < queue.length; head++) {
		const current = queue[head]!;
		if (current.depth >= MAX_FIRE_DEPTH) continue;
		const outgoing = chainsByPremise.get(current.id);
		if (!outgoing) continue;
		for (const chain of outgoing) {
			const dependentId = chain.conclusion;
			if (visited.has(dependentId)) continue;
			visited.add(dependentId);
			clearDestabilizerEntry(records, dependentId, repairedPremiseId);
			queue.push({ id: dependentId, depth: current.depth + 1 });
		}
	}
}

function propagateImplicitCredit(
	records: Map<string, NodeMemoryRecord>,
	sourceNodeId: string,
	at: string,
	strengthMultiplier: number,
	premisesByConclusion: ReadonlyMap<string, GraphChain[]>,
): void {
	const visited = new Set<string>([sourceNodeId]);
	const queue: Array<{ id: string; depth: number; weight: number }> = [{ id: sourceNodeId, depth: 0, weight: strengthMultiplier }];
	while (queue.length > 0) {
		const current = queue.shift()!;
		if (current.depth >= MAX_FIRE_DEPTH) continue;
		const incoming = premisesByConclusion.get(current.id) ?? [];
		for (const chain of incoming) {
			const splitFactor = 1 / Math.sqrt(Math.max(1, chain.premises.length));
			for (const premiseId of chain.premises) {
				if (visited.has(premiseId)) continue;
				visited.add(premiseId);
				const nextWeight = clamp(current.weight * 0.5 * splitFactor, 0.08, 0.55);
				const existing = records.get(premiseId);
				if (!existing) {
					records.set(premiseId, {
						nodeId: premiseId,
						stabilityDays: clamp(2.0 + nextWeight * 4.0, 2.0, 4.5),
						difficulty: 0.3,
						lastReviewedAt: at,
						directReviews: 0,
						implicitReviews: 1,
						fragile: false,
						urgencyBoost: 0,
						lastSignal: "implicit_credit",
					});
				} else {
					const hasDirectFailure =
						existing.fragile &&
						(existing.lastSignal === "high_confidence_error" || existing.lastSignal === "failed");
					const nextStability = clamp(existing.stabilityDays * (1 + nextWeight * 0.85), 0.5, 365);
					const nextUrgency = hasDirectFailure ? existing.urgencyBoost * 0.75 : Math.max(0, existing.urgencyBoost * (1 - nextWeight));
					records.set(premiseId, {
						...existing,
						stabilityDays: nextStability,
						lastReviewedAt: at,
						implicitReviews: existing.implicitReviews + 1,
						fragile: hasDirectFailure ? true : false,
						urgencyBoost: nextUrgency,
						lastSignal: hasDirectFailure ? existing.lastSignal : "implicit_credit",
						destabilizedBy: hasDirectFailure ? existing.destabilizedBy : undefined,
					});
				}
				queue.push({ id: premiseId, depth: current.depth + 1, weight: nextWeight });
			}
		}
	}
}

function propagatePremiseFragility(
	records: Map<string, NodeMemoryRecord>,
	failedPremiseId: string,
	at: string,
	highConfidence: boolean,
	chainsByPremise: ReadonlyMap<string, GraphChain[]>,
): void {
	const visited = new Set<string>([failedPremiseId]);
	const queue: Array<{ id: string; depth: number }> = [{ id: failedPremiseId, depth: 0 }];
	const baseRisk = highConfidence ? 0.85 : 0.6;
	while (queue.length > 0) {
		const current = queue.shift()!;
		if (current.depth >= MAX_FIRE_DEPTH) continue;
		const outgoing = chainsByPremise.get(current.id) ?? [];
		for (const chain of outgoing) {
			const dependentId = chain.conclusion;
			if (visited.has(dependentId)) continue;
			visited.add(dependentId);
			const nextDepth = current.depth + 1;
			const riskWeight = Math.pow(0.65, nextDepth);
			const urgency = clamp(baseRisk * riskWeight, 0.25, 0.9);
			const existing = records.get(dependentId);
			const destabilized = new Set(existing?.destabilizedBy ?? []);
			destabilized.add(failedPremiseId);
			if (!existing) {
				records.set(dependentId, {
					nodeId: dependentId,
					stabilityDays: 0.75,
					difficulty: 0.45,
					lastReviewedAt: at,
					directReviews: 0,
					implicitReviews: 0,
					fragile: true,
					urgencyBoost: urgency,
					lastSignal: "premise_failed",
					destabilizedBy: [...destabilized],
				});
			} else {
				records.set(dependentId, {
					...existing,
					stabilityDays: clamp(existing.stabilityDays * (1 - 0.45 * riskWeight), 0.25, 365),
					fragile: true,
					urgencyBoost: Math.max(existing.urgencyBoost, urgency),
					lastSignal: "premise_failed",
					destabilizedBy: [...destabilized],
				});
			}
			queue.push({ id: dependentId, depth: nextDepth });
		}
	}
}

export function applyMemoryObservation(
	records: Map<string, NodeMemoryRecord>,
	obs: MemoryObservation,
	chains: readonly GraphChain[],
	resolvedNodeIds?: readonly string[],
	chainIndexes?: ReturnType<typeof buildChainIndexes>,
): void {
	const targets = [...new Set(resolvedNodeIds ?? obs.nodeIds)].filter(Boolean);
	if (targets.length === 0) return;

	const signal = classifyObservationSignal(obs);
	const atMs = Date.parse(obs.at);
	const safeAt = Number.isFinite(atMs) ? obs.at : new Date().toISOString();
	const { premisesByConclusion, chainsByPremise } = chainIndexes ?? buildChainIndexes(chains);

	for (const nodeId of targets) {
		const prev = records.get(nodeId);
		const prevReviews = (prev?.directReviews ?? 0) + (prev?.implicitReviews ?? 0);
		const prevStability = prev?.stabilityDays ?? 1.0;
		const prevDifficulty = prev?.difficulty ?? 0.3;
		const prevRetrievability = prev && Number.isFinite(atMs) ? computeRetrievability(prev, atMs) : 1;

		if (signal === "autonomous_pass") {
			const coldBonus = obs.source === "cold_assessment" || obs.source === "teach_back" ? 1.2 : 1.0;
			const highConfBonus = (typeof obs.confidence === "number" && obs.confidence >= 90) || obs.rung === "R0" || obs.rung === null ? 1.15 : 1.0;
			const spacingBonus = prev ? clamp(1.15 + (1 - prevRetrievability) * 0.9, 1.15, 2.0) : 1.0;
			const growth = clamp((2.1 - 0.7 * prevDifficulty) * spacingBonus * highConfBonus * coldBonus, 1.35, 3.4);
			const nextStability = prevReviews === 0
				? clamp(3.0 * highConfBonus * coldBonus, 3.0, 5.5)
				: clamp(prevStability * growth, 2.0, 365);
			records.set(nodeId, {
				nodeId,
				stabilityDays: nextStability,
				difficulty: clamp(prevDifficulty - 0.06, 0.1, 1.0),
				lastReviewedAt: safeAt,
				directReviews: (prev?.directReviews ?? 0) + 1,
				implicitReviews: prev?.implicitReviews ?? 0,
				fragile: false,
				urgencyBoost: 0,
				lastSignal: "autonomous_pass",
			});
			removeDestabilizer(records, nodeId, chainsByPremise);
			propagateImplicitCredit(records, nodeId, safeAt, obs.source === "cold_assessment" || obs.source === "teach_back" ? 1.15 : 1.0, premisesByConclusion);
		} else if (signal === "assisted_pass") {
			const nextStability = prevReviews === 0 ? 1.75 : clamp(prevStability * 1.25, 1.5, 180);
			records.set(nodeId, {
				nodeId,
				stabilityDays: nextStability,
				difficulty: clamp(prevDifficulty + 0.02, 0.1, 1.0),
				lastReviewedAt: safeAt,
				directReviews: (prev?.directReviews ?? 0) + 1,
				implicitReviews: prev?.implicitReviews ?? 0,
				fragile: false,
				urgencyBoost: Math.max(0, (prev?.urgencyBoost ?? 0) * 0.3),
				lastSignal: "assisted_pass",
			});
			removeDestabilizer(records, nodeId, chainsByPremise);
			propagateImplicitCredit(records, nodeId, safeAt, 0.5, premisesByConclusion);
		} else if (signal === "heavy_hints" || signal === "low_confidence") {
			const nextStability = prevReviews === 0 ? 0.75 : clamp(Math.min(prevStability, 1.25), 0.5, 1.5);
			records.set(nodeId, {
				nodeId,
				stabilityDays: nextStability,
				difficulty: clamp(prevDifficulty + 0.08, 0.1, 1.0),
				lastReviewedAt: safeAt,
				directReviews: (prev?.directReviews ?? 0) + 1,
				implicitReviews: prev?.implicitReviews ?? 0,
				fragile: true,
				urgencyBoost: Math.max(prev?.urgencyBoost ?? 0, 0.45),
				lastSignal: signal,
				destabilizedBy: prev?.destabilizedBy,
			});
		} else {
			const highConfidence = signal === "high_confidence_error";
			const deepMiss = obs.missClass === "structural" || obs.missClass === "discrimination";
			const nextStability = prevReviews === 0 ? 0.35 : clamp(prevStability * 0.35, 0.25, 2.0);
			records.set(nodeId, {
				nodeId,
				stabilityDays: nextStability,
				difficulty: clamp(prevDifficulty + (highConfidence ? 0.2 : deepMiss ? 0.18 : 0.14), 0.1, 1.0),
				lastReviewedAt: safeAt,
				directReviews: (prev?.directReviews ?? 0) + 1,
				implicitReviews: prev?.implicitReviews ?? 0,
				fragile: true,
				urgencyBoost: highConfidence ? 1.0 : Math.max(prev?.urgencyBoost ?? 0, deepMiss ? 0.85 : 0.7),
				lastSignal: signal,
				destabilizedBy: prev?.destabilizedBy,
			});
			propagatePremiseFragility(records, nodeId, safeAt, highConfidence || deepMiss, chainsByPremise);
		}
	}
}

export interface NodeResolutionIndex {
	liveIds: ReadonlySet<string>;
	nodeIdsByAnchor: ReadonlyMap<string, readonly string[]>;
}

export function buildNodeResolutionIndex(nodes: readonly GraphNode[]): NodeResolutionIndex {
	const liveIds = new Set<string>();
	const byAnchor = new Map<string, string[]>();
	for (const node of nodes) {
		liveIds.add(node.id);
		for (const pt of node.provenance) {
			if (!pt.messageId) continue;
			const key = `${pt.chatId}\0${pt.messageId}`;
			const bucket = byAnchor.get(key);
			if (bucket) {
				if (bucket[bucket.length - 1] !== node.id) bucket.push(node.id);
			} else {
				byAnchor.set(key, [node.id]);
			}
		}
	}
	return { liveIds, nodeIdsByAnchor: byAnchor };
}

export function resolveObservationNodeIds(
	obs: MemoryObservation,
	nodes: readonly GraphNode[],
	index?: NodeResolutionIndex,
): string[] {
	const idx = index ?? buildNodeResolutionIndex(nodes);
	const resolved = new Set<string>();
	for (const id of obs.nodeIds) {
		if (idx.liveIds.has(id)) resolved.add(id);
	}
	if (obs.anchorMessageIds && obs.anchorMessageIds.length > 0) {
		for (const anchorId of obs.anchorMessageIds) {
			const matched = idx.nodeIdsByAnchor.get(`${obs.chatId}\0${anchorId}`);
			if (!matched) continue;
			for (const nodeId of matched) resolved.add(nodeId);
		}
	}
	return [...resolved];
}

export function recomputeMemoryRecords(
	observations: readonly MemoryObservation[],
	nodes: readonly GraphNode[],
	chains: readonly GraphChain[],
): Map<string, NodeMemoryRecord> {
	const records = new Map<string, NodeMemoryRecord>();
	const sorted = [...observations].sort((a, b) => {
		const ta = Date.parse(a.at);
		const tb = Date.parse(b.at);
		if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
		return a.id.localeCompare(b.id);
	});
	const nodeIndex = buildNodeResolutionIndex(nodes);
	const liveChains = chains.filter(
		(c) => nodeIndex.liveIds.has(c.conclusion) && c.premises.every((p) => nodeIndex.liveIds.has(p)),
	);
	const chainIndexes = buildChainIndexes(liveChains);
	for (const obs of sorted) {
		const targets = resolveObservationNodeIds(obs, nodes, nodeIndex);
		if (targets.length === 0) continue;
		applyMemoryObservation(records, obs, liveChains, targets, chainIndexes);
	}
	return records;
}

export function evaluateNodeMemory(
	record: NodeMemoryRecord | undefined,
	nowMs: number,
	isPrerequisite = false,
): NodeMemoryView {
	if (!record) {
		return {
			state: "unverified",
			retrievability: null,
			stabilityDays: null,
			priority: 0,
			lastReviewedAt: null,
			lastSignal: null,
		};
	}
	const retrievability = computeRetrievability(record, nowMs);
	let state: MemoryState;
	if (record.fragile) {
		state = "fragile";
	} else if (retrievability < DECAYING_RETRIEVABILITY_THRESHOLD) {
		state = "decaying";
	} else {
		state = "solid";
	}

	let priority = 0;
	if (state === "fragile") {
		const highConfBonus = record.lastSignal === "high_confidence_error" ? 40 : 0;
		const prereqBonus = isPrerequisite ? 20 : 0;
		priority = 60 + highConfBonus + prereqBonus + record.urgencyBoost * 25 + (1 - retrievability) * 15;
	} else if (state === "decaying") {
		const prereqBonus = isPrerequisite ? 10 : 0;
		priority = 20 + prereqBonus + (1 - retrievability) * 45 + record.urgencyBoost * 10;
	}

	return {
		state,
		retrievability: Math.round(retrievability * 1000) / 1000,
		stabilityDays: Math.round(record.stabilityDays * 100) / 100,
		priority: Math.round(priority * 100) / 100,
		lastReviewedAt: record.lastReviewedAt,
		lastSignal: record.lastSignal,
		...(record.destabilizedBy?.length ? { destabilizedBy: record.destabilizedBy } : {}),
	};
}

export function evaluateGraphMemory(
	records: ReadonlyMap<string, NodeMemoryRecord>,
	nodes: readonly GraphNode[],
	chains: readonly GraphChain[],
	nowMs: number = Date.now(),
): Record<string, NodeMemoryView> {
	const prerequisiteIds = new Set<string>();
	for (const chain of chains) {
		for (const premise of chain.premises) prerequisiteIds.add(premise);
	}
	const out: Record<string, NodeMemoryView> = {};
	for (const node of nodes) {
		out[node.id] = evaluateNodeMemory(records.get(node.id), nowMs, prerequisiteIds.has(node.id));
	}
	return out;
}

export function buildReviewQueue(
	nodes: readonly GraphNode[],
	chains: readonly GraphChain[],
	memoryById: Readonly<Record<string, NodeMemoryView>>,
	options: {
		allowedNodeIds?: ReadonlySet<string>;
		prerequisiteIds?: ReadonlySet<string>;
		maxItems?: number;
	} = {},
): ReviewQueueSummary {
	const maxItems = Math.max(1, options.maxItems ?? DEFAULT_REVIEW_BATCH_SIZE);
	const prerequisiteIds = options.prerequisiteIds ?? new Set(chains.flatMap((chain) => chain.premises));

	const items: ReviewQueueItem[] = [];
	let fragileCount = 0;
	let decayingCount = 0;

	for (const node of nodes) {
		if (options.allowedNodeIds && !options.allowedNodeIds.has(node.id)) continue;
		const view = memoryById[node.id];
		if (!view || (view.state !== "fragile" && view.state !== "decaying")) continue;
		if (view.state === "fragile") fragileCount++;
		else decayingCount++;
		items.push({
			id: node.id,
			name: node.name,
			statement: node.statement,
			state: view.state,
			retrievability: view.retrievability,
			priority: view.priority,
			lastSignal: view.lastSignal,
			isPrerequisite: prerequisiteIds.has(node.id),
			hypercorrectionRetest: view.state === "fragile" && view.lastSignal === "high_confidence_error",
		});
	}

	items.sort((a, b) => {
		if (b.priority !== a.priority) return b.priority - a.priority;
		const ra = a.retrievability ?? 0;
		const rb = b.retrievability ?? 0;
		if (ra !== rb) return ra - rb;
		return a.name.localeCompare(b.name);
	});

	return {
		totalDue: items.length,
		fragileCount,
		decayingCount,
		batchSize: maxItems,
		batch: items.slice(0, maxItems),
	};
}

function asObject(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function parseHintRung(value: unknown): HintRung {
	if (value === "R0" || value === "R1" || value === "R2" || value === "R3" || value === "R4" || value === "R5") {
		return value;
	}
	return null;
}

function parsePracticeOutcome(value: unknown): PracticeOutcomeKind | null {
	if (value === "solved" || value === "solvedWithHints" || value === "movedOn" || value === "surrendered") {
		return value;
	}
	return null;
}

function parseMissClass(value: unknown): PracticeMissClass {
	if (
		value === "cue" ||
		value === "discrimination" ||
		value === "execution" ||
		value === "careless" ||
		value === "structural"
	) {
		return value;
	}
	return null;
}

function isoFromMessage(message: LhMessage, fallbackIso: string): string {
	const ts = (message as { timestamp?: unknown }).timestamp;
	if (typeof ts === "number" && Number.isFinite(ts) && ts > 0) {
		return new Date(ts).toISOString();
	}
	return fallbackIso;
}

const TEACH_QUESTION_TOOLS = new Set(["quiz", "explain", "widget_check"]);

export function extractChatMemoryObservations(
	record: Pick<ChatRecord, "id" | "kind" | "messages" | "updatedAt">,
	nodes: readonly GraphNode[],
): MemoryObservation[] {
	const observations: MemoryObservation[] = [];
	const messages = record.messages ?? [];
	const fallbackAt = record.updatedAt || new Date().toISOString();
	let nodeIndex: NodeResolutionIndex | null = null;

	const questionCalls = new Map<
		string,
		{ toolName: string; messageId: string; planNodeId: string | null; precedingTeacherIds: string[] }
	>();
	let recentTeacherMessageIds: string[] = [];
	let activeProblemTargets: string[] = [];

	function inferOutcomeFromNextAssistantTurn(afterIndex: number, planNodeId: string | null): boolean | null {
		if (!planNodeId) return null;
		for (let i = afterIndex + 1; i < messages.length; i++) {
			const next = messages[i]!;
			if (next.role === "user") return null;
			if (next.role !== "assistant") continue;
			if (next.stopReason === "aborted" || next.stopReason === "error") continue;

			const questionArgs: Array<{ type: ReturnType<typeof normalizeQuizType>; nodeId: string | null }> = [];
			let hasProse = false;
			for (const block of next.content) {
				if (block.type === "text" && block.text.trim().length > 0) {
					hasProse = true;
				} else if (block.type === "toolCall") {
					if (block.name === "send_to_user") {
						hasProse = true;
					} else if (TEACH_QUESTION_TOOLS.has(block.name)) {
						const args = asObject(block.arguments);
						const rawNodeId = typeof args?.nodeId === "string" && args.nodeId.trim().length > 0 ? args.nodeId.trim() : null;
						questionArgs.push({ type: normalizeQuizType(args?.type), nodeId: rawNodeId });
					}
				}
			}

			if (questionArgs.length > 0) {
				if (questionArgs.some((q) => q.type !== "predict" && q.nodeId === planNodeId)) {
					return false;
				}
				if (questionArgs.some((q) => q.nodeId !== null && q.nodeId !== planNodeId)) {
					return true;
				}
				return null;
			}
			if (hasProse) return true;
			return null;
		}
		return null;
	}

	for (let msgIndex = 0; msgIndex < messages.length; msgIndex++) {
		const message = messages[msgIndex]!;
		if (message.role === "assistant") {
			if (message.stopReason === "aborted" || message.stopReason === "error") continue;
			const hasProse = message.content.some(
				(block) =>
					(block.type === "text" && block.text.trim().length > 0) ||
					(block.type === "toolCall" && block.name === "send_to_user"),
			);
			if (hasProse) {
				recentTeacherMessageIds.push(message.id);
				if (recentTeacherMessageIds.length > 6) {
					recentTeacherMessageIds = recentTeacherMessageIds.slice(-6);
				}
			}

			for (const block of message.content) {
				if (block.type !== "toolCall") continue;

				if (TEACH_QUESTION_TOOLS.has(block.name)) {
					const args = asObject(block.arguments);
					if (normalizeQuizType(args?.type) === "predict") continue;
					const planNodeId = typeof args?.nodeId === "string" && args.nodeId.trim().length > 0 ? args.nodeId.trim() : null;
					const anchorIds = [...new Set([...recentTeacherMessageIds, message.id])];
					questionCalls.set(block.id, {
						toolName: block.name,
						messageId: message.id,
						planNodeId,
						precedingTeacherIds: anchorIds,
					});
				} else if (block.name === PRACTICE_PROBLEM_TOOL) {
					const args = asObject(block.arguments);
					const rawTarget = args?.target;
					activeProblemTargets = Array.isArray(rawTarget)
						? rawTarget.filter((t): t is string => typeof t === "string" && t.length > 0)
						: [];
				} else if (block.name === PRACTICE_CONCLUDE_TOOL) {
					if (message.provider === "synthetic" && message.model === "synthetic-conclude") {
						activeProblemTargets = [];
						continue;
					}
					const args = asObject(block.arguments);
					const outcome = parsePracticeOutcome(args?.outcome);
					if (!outcome) {
						activeProblemTargets = [];
						continue;
					}
					if (activeProblemTargets.length > 0) {
						const rung = parseHintRung(args?.rung);
						const missClass = parseMissClass(args?.missClass);
						const retest = args?.retest === true;
						const correct = outcome === "solved" || outcome === "solvedWithHints";
						const obs: MemoryObservation = {
							id: `${record.id}:${block.id}`,
							chatId: record.id,
							source: "practice_conclude",
							at: isoFromMessage(message, fallbackAt),
							nodeIds: [...new Set(activeProblemTargets)],
							correct,
							rung,
							outcome,
							missClass,
							retest,
						};
						observations.push(obs);
					}
					activeProblemTargets = [];
				}
			}
		} else if (message.role === "toolResult") {
			const call = questionCalls.get(message.toolCallId);
			if (!call) continue;
			const details = asObject(message.details) as Partial<QuestionAnswerData> | null;
			if (!details || details.dismissed === true) continue;

			const at = typeof details.answeredAt === "string" && Number.isFinite(Date.parse(details.answeredAt))
				? details.answeredAt
				: isoFromMessage(message, fallbackAt);

			const dontKnow = details.dontKnow === true;
			let source: MemoryObservation["source"];
			let correct: boolean;
			let confidence: number | undefined;

			if (!dontKnow && typeof details.confidence === "number" && Number.isFinite(details.confidence)) {
				confidence = clamp(details.confidence, 0, 100);
			}

			if (call.toolName === "quiz") {
				source = "teach_quiz";
				if (dontKnow) {
					correct = false;
				} else if (typeof details.correct === "boolean") {
					correct = details.correct;
				} else {
					continue;
				}
			} else if (call.toolName === "widget_check") {
				source = "teach_widget";
				if (dontKnow) {
					correct = false;
				} else if (typeof details.correct === "boolean") {
					correct = details.correct;
				} else {
					const inferred = inferOutcomeFromNextAssistantTurn(msgIndex, call.planNodeId);
					if (inferred === null) continue;
					correct = inferred;
				}
			} else {
				source = "teach_explain";
				if (dontKnow) {
					correct = false;
				} else if (typeof details.correct === "boolean") {
					correct = details.correct;
				} else {
					const inferred = inferOutcomeFromNextAssistantTurn(msgIndex, call.planNodeId);
					if (inferred === null) continue;
					correct = inferred;
				}
			}

			const anchorMessageIds = call.precedingTeacherIds;
			const obs: MemoryObservation = {
				id: `${record.id}:${message.toolCallId}`,
				chatId: record.id,
				source,
				at,
				nodeIds: [],
				anchorMessageIds,
				correct,
				...(dontKnow ? { dontKnow: true } : {}),
				...(confidence !== undefined ? { confidence } : {}),
			};
			nodeIndex ??= buildNodeResolutionIndex(nodes);
			obs.nodeIds = resolveObservationNodeIds(obs, nodes, nodeIndex);
			observations.push(obs);
			recentTeacherMessageIds = [];
		}
	}

	return observations;
}

export function isLightHintRung(rung: HintRung | undefined): boolean {
	return rung === undefined || rung === null || LIGHT_HINT_RUNGS.has(rung);
}

const CALIBRATION_BUCKET_DEFS: ReadonlyArray<{
	id: CalibrationBucketId;
	label: string;
	minConfidence: number;
	maxConfidence: number;
}> = [
	{ id: "low", label: "Low (0–49%)", minConfidence: 0, maxConfidence: 49 },
	{ id: "medium", label: "Medium (50–69%)", minConfidence: 50, maxConfidence: 69 },
	{ id: "high", label: "High (70–79%)", minConfidence: 70, maxConfidence: 79 },
	{ id: "certain", label: "Very sure (80–100%)", minConfidence: 80, maxConfidence: 100 },
];

function summarizeCalibration(inRange: readonly MemoryObservation[]): CalibrationSummary {
	const accum = CALIBRATION_BUCKET_DEFS.map((def) => ({
		...def,
		count: 0,
		confSum: 0,
		correctSum: 0,
	}));
	let dontKnowExcludedCount = 0;
	let sampleCount = 0;
	let totalConf = 0;
	let totalCorrect = 0;

	for (const obs of inRange) {
		if (obs.source === "teach_back") continue;
		if (obs.dontKnow === true) {
			dontKnowExcludedCount++;
			continue;
		}
		if (typeof obs.confidence !== "number" || !Number.isFinite(obs.confidence)) continue;
		const conf = clamp(obs.confidence, 0, 100);
		const isRight = obs.correct && obs.outcome !== "surrendered" && obs.outcome !== "movedOn";
		const bucket = accum.find((b) => conf >= b.minConfidence && conf <= b.maxConfidence) ?? accum[accum.length - 1]!;
		bucket.count++;
		bucket.confSum += conf;
		if (isRight) bucket.correctSum++;
		sampleCount++;
		totalConf += conf;
		if (isRight) totalCorrect++;
	}

	const buckets: CalibrationBucket[] = accum.map((b) => ({
		id: b.id,
		label: b.label,
		minConfidence: b.minConfidence,
		maxConfidence: b.maxConfidence,
		count: b.count,
		avgConfidence: b.count > 0 ? Math.round((b.confSum / b.count) * 10) / 10 : null,
		accuracy: b.count > 0 ? Math.round(((b.correctSum / b.count) * 100) * 10) / 10 : null,
	}));

	if (sampleCount < MIN_CALIBRATION_SAMPLES) {
		const remaining = MIN_CALIBRATION_SAMPLES - sampleCount;
		return {
			sampleCount,
			minSamplesRequired: MIN_CALIBRATION_SAMPLES,
			dontKnowExcludedCount,
			calibrationBias: null,
			expectedCalibrationError: null,
			verdict: "insufficient_data",
			summaryText: `Answer ${remaining} more confidence-rated ${remaining === 1 ? "check" : "checks"} in this period to see your calibration curve.`,
			buckets,
		};
	}

	const avgConfidence = totalConf / sampleCount;
	const avgAccuracy = (totalCorrect / sampleCount) * 100;
	const calibrationBias = Math.round((avgConfidence - avgAccuracy) * 10) / 10;

	let weightedAbsError = 0;
	for (const b of buckets) {
		if (b.count > 0 && b.avgConfidence !== null && b.accuracy !== null) {
			weightedAbsError += b.count * Math.abs(b.avgConfidence - b.accuracy);
		}
	}
	const expectedCalibrationError = Math.round((weightedAbsError / sampleCount) * 10) / 10;

	let verdict: CalibrationVerdict;
	if (calibrationBias >= 8) verdict = "overconfident";
	else if (calibrationBias <= -8) verdict = "underconfident";
	else verdict = "well_calibrated";

	let summaryText: string;
	if (verdict === "overconfident") {
		const certain = buckets.find((b) => b.id === "certain");
		const high = buckets.find((b) => b.id === "high");
		if (certain && certain.count >= 2 && certain.accuracy !== null && certain.avgConfidence !== null && certain.accuracy < certain.avgConfidence) {
			summaryText = `Overestimating certainty: when you rate 80–100% sure, you answer right ${Math.round(certain.accuracy)}% of the time.`;
		} else {
			const combinedCount = (high?.count ?? 0) + (certain?.count ?? 0);
			const combinedCorrect =
				(high && high.accuracy !== null ? (high.accuracy / 100) * high.count : 0) +
				(certain && certain.accuracy !== null ? (certain.accuracy / 100) * certain.count : 0);
			if (combinedCount >= 2) {
				summaryText = `Overestimating certainty: when you rate 70–100% sure, you answer right ${Math.round((combinedCorrect / combinedCount) * 100)}% of the time.`;
			} else {
				summaryText = `Overestimating certainty: stated confidence averages ${Math.round(avgConfidence)}% vs ${Math.round(avgAccuracy)}% actual accuracy.`;
			}
		}
	} else if (verdict === "underconfident") {
		summaryText = `Underestimating what you know: you answer right ${Math.round(avgAccuracy)}% of the time while averaging ${Math.round(avgConfidence)}% confidence.`;
	} else {
		summaryText = `Well calibrated: stated confidence (${Math.round(avgConfidence)}%) closely tracks actual accuracy (${Math.round(avgAccuracy)}%).`;
	}

	return {
		sampleCount,
		minSamplesRequired: MIN_CALIBRATION_SAMPLES,
		dontKnowExcludedCount,
		calibrationBias,
		expectedCalibrationError,
		verdict,
		summaryText,
		buckets,
	};
}

function summarizeAutonomy(inRange: readonly MemoryObservation[]): AutonomySummary {
	let autonomousCount = 0;
	let guidedCount = 0;
	let hintDependentCount = 0;

	for (const obs of inRange) {
		const wrong = !obs.correct || obs.dontKnow === true || obs.outcome === "surrendered" || obs.outcome === "movedOn";
		if (wrong || (typeof obs.rung === "string" && HEAVY_HINT_RUNGS.has(obs.rung))) {
			hintDependentCount++;
		} else if (obs.rung === "R2" || obs.outcome === "solvedWithHints") {
			guidedCount++;
		} else {
			autonomousCount++;
		}
	}

	const totalChecks = autonomousCount + guidedCount + hintDependentCount;
	if (totalChecks === 0) {
		return {
			totalChecks: 0,
			autonomousCount: 0,
			guidedCount: 0,
			hintDependentCount: 0,
			autonomousRate: null,
			guidedRate: null,
			hintDependentRate: null,
		};
	}

	return {
		totalChecks,
		autonomousCount,
		guidedCount,
		hintDependentCount,
		autonomousRate: Math.round((autonomousCount / totalChecks) * 100),
		guidedRate: Math.round((guidedCount / totalChecks) * 100),
		hintDependentRate: Math.round((hintDependentCount / totalChecks) * 100),
	};
}

function summarizeBlindSpots(
	allObservations: readonly MemoryObservation[],
	nodes: readonly GraphNode[],
	inRange: (iso: string) => boolean,
): BlindSpotsSummary {
	const nodeById = new Map(nodes.map((n) => [n.id, n]));
	const sorted = [...allObservations].sort((a, b) => {
		const ta = Date.parse(a.at);
		const tb = Date.parse(b.at);
		if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
		return a.id.localeCompare(b.id);
	});

	const nodeIndex = buildNodeResolutionIndex(nodes);
	const byNode = new Map<
		string,
		{ occurredAt: string; occurredMs: number; confidence: number | null; repairedAt: string | null }
	>();
	let unlinkedOpenCount = 0;

	for (const obs of sorted) {
		const signal = classifyObservationSignal(obs);
		const resolved = resolveObservationNodeIds(obs, nodes, nodeIndex);
		const obsMs = Date.parse(obs.at);

		if (signal === "high_confidence_error") {
			if (!inRange(obs.at)) continue;
			if (resolved.length === 0) {
				unlinkedOpenCount++;
				continue;
			}
			const confidence = typeof obs.confidence === "number" && Number.isFinite(obs.confidence)
				? Math.round(clamp(obs.confidence, 0, 100))
				: null;
			for (const nodeId of resolved) {
				byNode.set(nodeId, {
					occurredAt: obs.at,
					occurredMs: Number.isFinite(obsMs) ? obsMs : 0,
					confidence,
					repairedAt: null,
				});
			}
		} else if (signal === "autonomous_pass") {
			for (const nodeId of resolved) {
				const entry = byNode.get(nodeId);
				if (!entry) continue;
				if (!Number.isFinite(obsMs) || obsMs >= entry.occurredMs) {
					if (entry.repairedAt === null) {
						entry.repairedAt = obs.at;
					}
				}
			}
		}
	}

	const items: BlindSpotItem[] = [];
	let repairedCount = 0;
	let openCount = unlinkedOpenCount;

	for (const [nodeId, entry] of byNode) {
		const node = nodeById.get(nodeId);
		if (!node) continue;
		const status = entry.repairedAt !== null ? "repaired" : "open";
		if (status === "repaired") repairedCount++;
		else openCount++;
		items.push({
			nodeId,
			name: node.name,
			statement: node.statement,
			occurredAt: entry.occurredAt,
			confidence: entry.confidence,
			status,
			repairedAt: entry.repairedAt,
		});
	}

	items.sort((a, b) => {
		if (a.status !== b.status) return a.status === "open" ? -1 : 1;
		return Date.parse(b.occurredAt) - Date.parse(a.occurredAt) || a.name.localeCompare(b.name);
	});

	return {
		totalCount: repairedCount + openCount,
		repairedCount,
		openCount,
		items,
	};
}

export function summarizeStudyMetacognition(args: {
	observations: readonly MemoryObservation[];
	nodes: readonly GraphNode[];
	inRange: (iso: string) => boolean;
}): StudyMetacognitionSummary {
	const inRangeObs = args.observations.filter((obs) => args.inRange(obs.at));
	return {
		calibration: summarizeCalibration(inRangeObs),
		autonomy: summarizeAutonomy(inRangeObs),
		blindSpots: summarizeBlindSpots(args.observations, args.nodes, args.inRange),
	};
}
