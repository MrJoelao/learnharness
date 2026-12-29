import type { ChatRecord } from "./contracts/chat.ts";
import type { GraphChain, GraphNode } from "./contracts/graph.ts";
import type {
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
} from "./contracts/memory.ts";
import type { LhMessage } from "./native-messages.ts";
import { PRACTICE_CONCLUDE_TOOL, PRACTICE_PROBLEM_TOOL } from "./native-messages/problem-scan.ts";
import type { QuestionAnswerData } from "./question-core.ts";

const MS_PER_DAY = 86_400_000;

export const DECAYING_RETRIEVABILITY_THRESHOLD = 0.72;
export const DEFAULT_REVIEW_BATCH_SIZE = 6;
export const MAX_FIRE_DEPTH = 4;

const HEAVY_HINT_RUNGS = new Set<string>(["R3", "R4", "R5"]);
const LIGHT_HINT_RUNGS = new Set<string>(["R0", "R1"]);

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

export function classifyObservationSignal(obs: MemoryObservation): Exclude<MemorySignalKind, "implicit_credit" | "premise_failed"> {
	const wrong = !obs.correct || obs.dontKnow === true || obs.outcome === "surrendered" || obs.outcome === "movedOn";
	if (wrong) {
		const highConfidence = typeof obs.confidence === "number" && obs.confidence >= 70;
		const deepMiss = obs.missClass === "structural" || obs.missClass === "discrimination";
		return highConfidence || deepMiss ? "high_confidence_error" : "failed";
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

function removeDestabilizer(records: Map<string, NodeMemoryRecord>, repairedPremiseId: string): void {
	for (const [nodeId, rec] of records) {
		if (!rec.destabilizedBy?.includes(repairedPremiseId)) continue;
		const remaining = rec.destabilizedBy.filter((id) => id !== repairedPremiseId);
		if (remaining.length === 0) {
			if (rec.directReviews === 0 && rec.implicitReviews === 0 && rec.lastSignal === "premise_failed") {
				records.delete(nodeId);
				continue;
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
					const hasSevereDirectError = existing.fragile && existing.lastSignal === "high_confidence_error";
					const nextStability = clamp(existing.stabilityDays * (1 + nextWeight * 0.85), 0.5, 365);
					const nextUrgency = hasSevereDirectError ? existing.urgencyBoost * 0.75 : Math.max(0, existing.urgencyBoost * (1 - nextWeight));
					records.set(premiseId, {
						...existing,
						stabilityDays: nextStability,
						lastReviewedAt: at,
						implicitReviews: existing.implicitReviews + 1,
						fragile: hasSevereDirectError ? true : false,
						urgencyBoost: nextUrgency,
						lastSignal: hasSevereDirectError ? existing.lastSignal : "implicit_credit",
						destabilizedBy: hasSevereDirectError ? existing.destabilizedBy : undefined,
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
): void {
	const targets = [...new Set(resolvedNodeIds ?? obs.nodeIds)].filter(Boolean);
	if (targets.length === 0) return;

	const signal = classifyObservationSignal(obs);
	const atMs = Date.parse(obs.at);
	const safeAt = Number.isFinite(atMs) ? obs.at : new Date().toISOString();
	const { premisesByConclusion, chainsByPremise } = buildChainIndexes(chains);

	for (const nodeId of targets) {
		const prev = records.get(nodeId);
		const prevReviews = (prev?.directReviews ?? 0) + (prev?.implicitReviews ?? 0);
		const prevStability = prev?.stabilityDays ?? 1.0;
		const prevDifficulty = prev?.difficulty ?? 0.3;
		const prevRetrievability = prev && Number.isFinite(atMs) ? computeRetrievability(prev, atMs) : 1;

		if (signal === "autonomous_pass") {
			const highConfBonus = (typeof obs.confidence === "number" && obs.confidence >= 90) || obs.rung === "R0" || obs.rung === null ? 1.15 : 1.0;
			const spacingBonus = prev ? clamp(1.15 + (1 - prevRetrievability) * 0.9, 1.15, 2.0) : 1.0;
			const growth = clamp((2.1 - 0.7 * prevDifficulty) * spacingBonus * highConfBonus, 1.35, 3.0);
			const nextStability = prevReviews === 0
				? clamp(3.0 * highConfBonus, 3.0, 4.5)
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
			removeDestabilizer(records, nodeId);
			propagateImplicitCredit(records, nodeId, safeAt, 1.0, premisesByConclusion);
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
			removeDestabilizer(records, nodeId);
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
			const nextStability = prevReviews === 0 ? 0.35 : clamp(prevStability * 0.35, 0.25, 2.0);
			records.set(nodeId, {
				nodeId,
				stabilityDays: nextStability,
				difficulty: clamp(prevDifficulty + (highConfidence ? 0.2 : 0.14), 0.1, 1.0),
				lastReviewedAt: safeAt,
				directReviews: (prev?.directReviews ?? 0) + 1,
				implicitReviews: prev?.implicitReviews ?? 0,
				fragile: true,
				urgencyBoost: highConfidence ? 1.0 : Math.max(prev?.urgencyBoost ?? 0, 0.7),
				lastSignal: signal,
				destabilizedBy: prev?.destabilizedBy,
			});
			propagatePremiseFragility(records, nodeId, safeAt, highConfidence, chainsByPremise);
		}
	}
}

export function resolveObservationNodeIds(
	obs: MemoryObservation,
	nodes: readonly GraphNode[],
): string[] {
	const liveIds = new Set(nodes.map((n) => n.id));
	const resolved = new Set<string>();
	for (const id of obs.nodeIds) {
		if (liveIds.has(id)) resolved.add(id);
	}
	if (obs.anchorMessageIds && obs.anchorMessageIds.length > 0) {
		const anchors = new Set(obs.anchorMessageIds);
		for (const node of nodes) {
			for (const pt of node.provenance) {
				if (pt.chatId !== obs.chatId) continue;
				if (pt.messageId && anchors.has(pt.messageId)) {
					resolved.add(node.id);
					break;
				}
			}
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
	const liveIds = new Set(nodes.map((n) => n.id));
	const liveChains = chains.filter((c) => liveIds.has(c.conclusion) && c.premises.every((p) => liveIds.has(p)));
	for (const obs of sorted) {
		const targets = resolveObservationNodeIds(obs, nodes);
		if (targets.length === 0) continue;
		applyMemoryObservation(records, obs, liveChains, targets);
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
		maxItems?: number;
	} = {},
): ReviewQueueSummary {
	const maxItems = Math.max(1, options.maxItems ?? DEFAULT_REVIEW_BATCH_SIZE);
	const prerequisiteIds = new Set<string>();
	for (const chain of chains) {
		for (const premise of chain.premises) prerequisiteIds.add(premise);
	}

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

	const questionCalls = new Map<
		string,
		{ toolName: string; messageId: string; precedingTeacherIds: string[] }
	>();
	let recentTeacherMessageIds: string[] = [];
	let activeProblemTargets: string[] = [];

	for (const message of messages) {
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
					const anchorIds = [...new Set([...recentTeacherMessageIds, message.id])];
					questionCalls.set(block.id, {
						toolName: block.name,
						messageId: message.id,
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

			if (call.toolName === "quiz") {
				source = "teach_quiz";
				if (dontKnow) {
					correct = false;
				} else if (typeof details.correct === "boolean") {
					correct = details.correct;
					if (typeof details.confidence === "number" && Number.isFinite(details.confidence)) {
						confidence = clamp(details.confidence, 0, 100);
					}
				} else {
					continue;
				}
			} else if (call.toolName === "widget_check") {
				source = "teach_widget";
				if (dontKnow) {
					correct = false;
				} else if (typeof details.correct === "boolean") {
					correct = details.correct;
				} else if (details.widget) {
					correct = true;
				} else {
					continue;
				}
			} else {
				source = "teach_explain";
				if (dontKnow) {
					correct = false;
				} else if (typeof details.text === "string" && details.text.trim().length > 0) {
					correct = true;
				} else {
					continue;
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
			obs.nodeIds = resolveObservationNodeIds(obs, nodes);
			observations.push(obs);
			recentTeacherMessageIds = [];
		}
	}

	return observations;
}

export function isLightHintRung(rung: HintRung | undefined): boolean {
	return rung === undefined || rung === null || LIGHT_HINT_RUNGS.has(rung);
}
