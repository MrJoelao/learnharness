import { randomBytes } from "node:crypto";
import type { PiEngine } from "../agent/models.ts";
import {
	evaluateTeachBackSession,
	generateSkepticalProbe,
} from "../agent/subagents/teach-back.ts";
import { createAssessmentAttemptRunner, recordAssessmentStudyInterval } from "./assessment-attempt.ts";
import type {
	ClientTeachBack,
	TeachBackEligibility,
	TeachBackRecord,
	TeachBackScope,
	TeachBackScopeKind,
	TeachBackSummary,
	TeachBackTargetChain,
	TeachBackTargetProposition,
	TeachBackTurn,
} from "../core/contracts/teach-back.ts";
import { emit } from "../core/events.ts";
import { getGraph, graphSnapshot } from "../core/graph.ts";
import {
	buildTeachBackPrompt,
	buildTeachBackReport,
	countSkepticalProbes,
	evaluateTeachBackEligibility,
	TEACH_BACK_MAX_PROBING_TURNS,
	teachBackToMemoryObservations,
	toClientTeachBackView,
} from "../core/teach-back.ts";
import { courseNodeIdsFromData } from "./memory.ts";
import { stores } from "./stores.ts";

export interface TeachBackScopeQuery {
	chatId?: string;
	courseId?: string;
	lessonChatIds?: readonly string[];
	clusterId?: string;
	nodeIds?: readonly string[];
}

interface ResolvedTeachBackScope {
	scopeKind: TeachBackScopeKind;
	scopeLabel: string;
	chatId?: string;
	courseId?: string;
	lessonChatIds?: string[];
	clusterId?: string;
	propositions: TeachBackTargetProposition[];
	chains: TeachBackTargetChain[];
}

function makeTeachBackId(): string {
	return `tb_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
}

function makeTurnId(): string {
	return `t_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
}

function resolveTeachBackScope(query: TeachBackScopeQuery): ResolvedTeachBackScope {
	const { nodes, chains } = getGraph(stores.graphStore);
	const org = stores.organizationV2Store.read();

	let scopeKind: TeachBackScopeKind = "nodes";
	let scopeLabel = "Selected concepts";
	let allowedIds: Set<string>;
	let lessonChatIds: string[] | undefined;

	if (query.chatId) {
		scopeKind = "lesson";
		const chat = stores.chatStore.getChat(query.chatId);
		scopeLabel = chat?.title?.trim() || "Lesson";
		allowedIds = new Set(
			nodes
				.filter((n) => n.provenance.some((p) => p.chatId === query.chatId))
				.map((n) => n.id),
		);
	} else if (query.courseId) {
		scopeKind = "course";
		const folder = org.folders.find((f) => f.id === query.courseId && !f.archivedAt);
		const selectedLessons = (query.lessonChatIds ?? []).filter((id) => typeof id === "string" && id.trim().length > 0);
		if (selectedLessons.length > 0 && folder?.course) {
			lessonChatIds = [...new Set(selectedLessons)];
			const lessonSet = new Set(lessonChatIds);
			const matchedLessons = folder.course.lessons.filter((l) => lessonSet.has(l.chatId));
			if (matchedLessons.length === 1) {
				scopeLabel = matchedLessons[0]!.title;
			} else if (matchedLessons.length > 1) {
				scopeLabel = `${folder.name} (${matchedLessons.length} lessons)`;
			} else {
				scopeLabel = folder.name;
			}
			allowedIds = new Set(
				nodes
					.filter((n) => n.provenance.some((p) => lessonSet.has(p.chatId)))
					.map((n) => n.id),
			);
		} else {
			scopeLabel = folder?.name ?? "Course";
			allowedIds = courseNodeIdsFromData(org, nodes, query.courseId);
		}
	} else if (query.clusterId) {
		scopeKind = "cluster";
		const snap = graphSnapshot(stores);
		const cluster = snap.clusters.find((c) => c.id === query.clusterId);
		scopeLabel = cluster?.label?.trim() || "Topic cluster";
		allowedIds = new Set(cluster?.members ?? []);
	} else {
		scopeKind = "nodes";
		allowedIds = new Set((query.nodeIds ?? []).filter((id) => typeof id === "string" && id.trim().length > 0));
		if (allowedIds.size === 1) {
			const only = nodes.find((n) => allowedIds.has(n.id));
			if (only?.name) scopeLabel = only.name;
		} else if (allowedIds.size > 1) {
			scopeLabel = `${allowedIds.size} selected concepts`;
		}
	}

	const nodeById = new Map(nodes.map((n) => [n.id, n]));
	const propositions: TeachBackTargetProposition[] = [];
	for (const node of nodes) {
		if (!allowedIds.has(node.id)) continue;
		propositions.push({
			id: node.id,
			name: node.name,
			statement: node.statement,
		});
	}

	const targetChains: TeachBackTargetChain[] = [];
	for (const chain of chains) {
		if (!allowedIds.has(chain.conclusion)) continue;
		if (!chain.premises.every((premiseId) => allowedIds.has(premiseId))) continue;
		const conclusionNode = nodeById.get(chain.conclusion);
		if (!conclusionNode) continue;
		const premiseNames = chain.premises
			.map((id) => nodeById.get(id)?.name)
			.filter((name): name is string => Boolean(name));
		if (premiseNames.length === 0) continue;
		targetChains.push({
			id: chain.id,
			premiseIds: [...chain.premises],
			premiseNames,
			conclusionId: chain.conclusion,
			conclusionName: conclusionNode.name,
			relation: "implies",
		});
	}

	return {
		scopeKind,
		scopeLabel,
		...(query.chatId ? { chatId: query.chatId } : {}),
		...(query.courseId ? { courseId: query.courseId } : {}),
		...(lessonChatIds ? { lessonChatIds } : {}),
		...(query.clusterId ? { clusterId: query.clusterId } : {}),
		propositions,
		chains: targetChains,
	};
}

export function checkTeachBackEligibility(query: TeachBackScopeQuery): {
	scopeLabel: string;
	eligibility: TeachBackEligibility;
	recent: TeachBackSummary[];
} {
	const resolved = resolveTeachBackScope(query);
	const eligibility = evaluateTeachBackEligibility({
		scopeKind: resolved.scopeKind,
		propositionCount: resolved.propositions.length,
		chainCount: resolved.chains.length,
	});
	const all = stores.teachBackStore.list();
	const recent = query.chatId
		? all.filter((item) => item.chatId === query.chatId).slice(0, 5)
		: query.courseId
			? all.filter((item) => item.courseId === query.courseId).slice(0, 5)
			: query.clusterId
				? all.filter((item) => item.clusterId === query.clusterId).slice(0, 5)
				: all.slice(0, 5);

	return { scopeLabel: resolved.scopeLabel, eligibility, recent };
}

export function listTeachBacks(filter?: { chatId?: string; courseId?: string }): TeachBackSummary[] {
	const all = stores.teachBackStore.list();
	if (filter?.chatId) return all.filter((item) => item.chatId === filter.chatId);
	if (filter?.courseId) return all.filter((item) => item.courseId === filter.courseId);
	return all;
}

export function getTeachBackForClient(id: string): ClientTeachBack | null {
	const record = stores.teachBackStore.get(id);
	if (!record) return null;
	return toClientTeachBackView(record);
}

export function deleteTeachBack(id: string): boolean {
	const deleted = stores.teachBackStore.delete(id);
	if (deleted) emit("teach-backs-changed", { teachBackId: id });
	return deleted;
}

export function createTeachBack(input: TeachBackScopeQuery & { title?: string }): ClientTeachBack {
	const resolved = resolveTeachBackScope(input);
	const eligibility = evaluateTeachBackEligibility({
		scopeKind: resolved.scopeKind,
		propositionCount: resolved.propositions.length,
		chainCount: resolved.chains.length,
	});
	if (!eligibility.eligible) {
		throw new Error(eligibility.reason ?? "Not enough concepts in the knowledge graph for a teach-back.");
	}

	const now = new Date().toISOString();
	const scope: TeachBackScope = {
		kind: resolved.scopeKind,
		...(resolved.chatId ? { chatId: resolved.chatId } : {}),
		...(resolved.courseId ? { courseId: resolved.courseId } : {}),
		...(resolved.lessonChatIds ? { lessonChatIds: resolved.lessonChatIds } : {}),
		...(resolved.clusterId ? { clusterId: resolved.clusterId } : {}),
		label: resolved.scopeLabel,
		nodeIds: resolved.propositions.map((p) => p.id),
	};

	const record: TeachBackRecord = {
		id: makeTeachBackId(),
		title: input.title?.trim() || `Teach-back: ${resolved.scopeLabel}`,
		status: "free_recall",
		scope,
		prompt: buildTeachBackPrompt(resolved.scopeLabel),
		maxProbingTurns: TEACH_BACK_MAX_PROBING_TURNS,
		createdAt: now,
		startedAt: now,
		completedAt: null,
		elapsedSeconds: 0,
		targetPropositions: resolved.propositions,
		targetChains: resolved.chains,
		monologue: "",
		probingTurns: [],
		selfConfidence: null,
		report: null,
	};

	stores.teachBackStore.save(record);
	emit("teach-backs-changed", { teachBackId: record.id });
	return toClientTeachBackView(record);
}

export function saveTeachBackDraft(
	id: string,
	patch: { monologue?: string; elapsedSeconds?: number },
): ClientTeachBack | null {
	const record = stores.teachBackStore.get(id);
	if (!record) return null;
	if (record.status === "evaluated" || record.status === "evaluating") {
		throw new Error("Teach-back has already been evaluated and is read-only.");
	}
	const updated: TeachBackRecord = {
		...record,
		monologue: typeof patch.monologue === "string" && record.status === "free_recall"
			? patch.monologue
			: record.monologue,
		elapsedSeconds: typeof patch.elapsedSeconds === "number" && Number.isFinite(patch.elapsedSeconds)
			? Math.max(record.elapsedSeconds, Math.round(patch.elapsedSeconds))
			: record.elapsedSeconds,
	};
	stores.teachBackStore.save(updated);
	return toClientTeachBackView(updated);
}

const activeTeachBackOps = new Set<string>();

export async function submitTeachBackMonologue(
	id: string,
	input: { monologue: string; elapsedSeconds?: number },
	deps?: { engine?: PiEngine; signal?: AbortSignal },
): Promise<ClientTeachBack> {
	if (activeTeachBackOps.has(id)) {
		throw new Error("A reply is already being processed for this explain-back session.");
	}
	activeTeachBackOps.add(id);
	try {
		const record = stores.teachBackStore.get(id);
		if (!record) throw new Error("Teach-back session not found.");
		if (record.status !== "free_recall") {
			throw new Error("Initial explanation has already been submitted.");
		}

		const monologue = input.monologue.trim();
		if (!monologue) {
			throw new Error("Explanation cannot be empty.");
		}

		const elapsedSeconds = typeof input.elapsedSeconds === "number" && Number.isFinite(input.elapsedSeconds)
			? Math.max(record.elapsedSeconds, Math.round(input.elapsedSeconds))
			: record.elapsedSeconds;

		const probe = await generateSkepticalProbe({
			scopeLabel: record.scope.label,
			targetPropositions: record.targetPropositions,
			targetChains: record.targetChains,
			monologue,
			probingTurns: [],
			maxProbingTurns: record.maxProbingTurns,
			engine: deps?.engine,
			signal: deps?.signal,
		});

		const latest = stores.teachBackStore.get(id);
		if (!latest) throw new Error("Teach-back session not found.");
		if (latest.status !== "free_recall") {
			throw new Error("Initial explanation has already been submitted.");
		}

		const now = new Date().toISOString();
		const studentTurn: TeachBackTurn = {
			id: makeTurnId(),
			role: "student",
			text: probe.message,
			at: now,
		};

		const updated: TeachBackRecord = {
			...latest,
			status: probe.done ? "ready_to_evaluate" : "probing",
			monologue,
			elapsedSeconds: Math.max(latest.elapsedSeconds, elapsedSeconds),
			probingTurns: [studentTurn],
		};

		stores.teachBackStore.save(updated);
		emit("teach-backs-changed", { teachBackId: id });
		return toClientTeachBackView(updated);
	} finally {
		activeTeachBackOps.delete(id);
	}
}

export async function replyTeachBackProbe(
	id: string,
	input: { text: string; dontKnow?: boolean; elapsedSeconds?: number },
	deps?: { engine?: PiEngine; signal?: AbortSignal },
): Promise<ClientTeachBack> {
	if (activeTeachBackOps.has(id)) {
		throw new Error("A reply is already being processed for this explain-back session.");
	}
	activeTeachBackOps.add(id);
	try {
		const record = stores.teachBackStore.get(id);
		if (!record) throw new Error("Teach-back session not found.");
		if (record.status !== "probing") {
			throw new Error("This teach-back session is not currently in probing mode.");
		}

		const dontKnow = input.dontKnow === true;
		const text = dontKnow ? (input.text?.trim() || "I don't know.") : input.text.trim();
		if (!text) {
			throw new Error("Reply cannot be empty.");
		}

		const elapsedSeconds = typeof input.elapsedSeconds === "number" && Number.isFinite(input.elapsedSeconds)
			? Math.max(record.elapsedSeconds, Math.round(input.elapsedSeconds))
			: record.elapsedSeconds;

		const learnerTurn: TeachBackTurn = {
			id: makeTurnId(),
			role: "learner",
			text,
			...(dontKnow ? { dontKnow: true } : {}),
			at: new Date().toISOString(),
		};

		const turnsWithLearner = [...record.probingTurns, learnerTurn];
		const probesAsked = countSkepticalProbes({ probingTurns: turnsWithLearner });

		if (probesAsked >= record.maxProbingTurns) {
			const updated: TeachBackRecord = {
				...record,
				status: "ready_to_evaluate",
				elapsedSeconds,
				probingTurns: turnsWithLearner,
			};
			stores.teachBackStore.save(updated);
			emit("teach-backs-changed", { teachBackId: id });
			return toClientTeachBackView(updated);
		}

		const nextProbe = await generateSkepticalProbe({
			scopeLabel: record.scope.label,
			targetPropositions: record.targetPropositions,
			targetChains: record.targetChains,
			monologue: record.monologue,
			probingTurns: turnsWithLearner,
			maxProbingTurns: record.maxProbingTurns,
			engine: deps?.engine,
			signal: deps?.signal,
		});

		const latest = stores.teachBackStore.get(id);
		if (!latest) throw new Error("Teach-back session not found.");
		if (latest.status !== "probing") {
			throw new Error("This teach-back session is not currently in probing mode.");
		}

		const studentTurn: TeachBackTurn = {
			id: makeTurnId(),
			role: "student",
			text: nextProbe.message,
			at: new Date().toISOString(),
		};

		const updated: TeachBackRecord = {
			...latest,
			status: nextProbe.done ? "ready_to_evaluate" : "probing",
			elapsedSeconds: Math.max(latest.elapsedSeconds, elapsedSeconds),
			probingTurns: [...turnsWithLearner, studentTurn],
		};

		stores.teachBackStore.save(updated);
		emit("teach-backs-changed", { teachBackId: id });
		return toClientTeachBackView(updated);
	} finally {
		activeTeachBackOps.delete(id);
	}
}

export async function editTeachBackProbeTurn(
	id: string,
	input: { turnId: string; text: string; elapsedSeconds?: number },
	deps?: { engine?: PiEngine; signal?: AbortSignal },
): Promise<ClientTeachBack> {
	if (activeTeachBackOps.has(id)) {
		throw new Error("A reply is already being processed for this explain-back session.");
	}
	activeTeachBackOps.add(id);
	try {
		const record = stores.teachBackStore.get(id);
		if (!record) throw new Error("Teach-back session not found.");
		if (record.status !== "probing") {
			throw new Error("This teach-back session is not currently in probing mode.");
		}

		const text = input.text.trim();
		if (!text) {
			throw new Error("Reply cannot be empty.");
		}

		const turnIdx = record.probingTurns.findIndex((t) => t.id === input.turnId && t.role === "learner");
		if (turnIdx < 0) {
			throw new Error("Reply turn not found.");
		}

		const elapsedSeconds = typeof input.elapsedSeconds === "number" && Number.isFinite(input.elapsedSeconds)
			? Math.max(record.elapsedSeconds, Math.round(input.elapsedSeconds))
			: record.elapsedSeconds;

		const editedTurn: TeachBackTurn = {
			id: input.turnId,
			role: "learner",
			text,
			at: new Date().toISOString(),
		};

		const turnsWithLearner = [...record.probingTurns.slice(0, turnIdx), editedTurn];
		const probesAsked = countSkepticalProbes({ probingTurns: turnsWithLearner });

		if (probesAsked >= record.maxProbingTurns) {
			const updated: TeachBackRecord = {
				...record,
				status: "ready_to_evaluate",
				elapsedSeconds,
				probingTurns: turnsWithLearner,
			};
			stores.teachBackStore.save(updated);
			emit("teach-backs-changed", { teachBackId: id });
			return toClientTeachBackView(updated);
		}

		const nextProbe = await generateSkepticalProbe({
			scopeLabel: record.scope.label,
			targetPropositions: record.targetPropositions,
			targetChains: record.targetChains,
			monologue: record.monologue,
			probingTurns: turnsWithLearner,
			maxProbingTurns: record.maxProbingTurns,
			engine: deps?.engine,
			signal: deps?.signal,
		});

		const latest = stores.teachBackStore.get(id);
		if (!latest) throw new Error("Teach-back session not found.");
		if (latest.status !== "probing") {
			throw new Error("This teach-back session is not currently in probing mode.");
		}

		const studentTurn: TeachBackTurn = {
			id: makeTurnId(),
			role: "student",
			text: nextProbe.message,
			at: new Date().toISOString(),
		};

		const updated: TeachBackRecord = {
			...latest,
			status: nextProbe.done ? "ready_to_evaluate" : "probing",
			elapsedSeconds: Math.max(latest.elapsedSeconds, elapsedSeconds),
			probingTurns: [...turnsWithLearner, studentTurn],
		};

		stores.teachBackStore.save(updated);
		emit("teach-backs-changed", { teachBackId: id });
		return toClientTeachBackView(updated);
	} finally {
		activeTeachBackOps.delete(id);
	}
}

export function deleteTeachBackProbeTurn(
	id: string,
	input: { turnId: string; elapsedSeconds?: number },
): ClientTeachBack {
	if (activeTeachBackOps.has(id)) {
		throw new Error("A reply is already being processed for this explain-back session.");
	}
	const record = stores.teachBackStore.get(id);
	if (!record) throw new Error("Teach-back session not found.");
	if (record.status !== "probing") {
		throw new Error("This teach-back session is not currently in probing mode.");
	}

	const turnIdx = record.probingTurns.findIndex((t) => t.id === input.turnId && t.role === "learner");
	if (turnIdx < 0) {
		throw new Error("Reply turn not found.");
	}

	const elapsedSeconds = typeof input.elapsedSeconds === "number" && Number.isFinite(input.elapsedSeconds)
		? Math.max(record.elapsedSeconds, Math.round(input.elapsedSeconds))
		: record.elapsedSeconds;

	const updated: TeachBackRecord = {
		...record,
		elapsedSeconds,
		probingTurns: record.probingTurns.slice(0, turnIdx),
	};

	stores.teachBackStore.save(updated);
	emit("teach-backs-changed", { teachBackId: id });
	return toClientTeachBackView(updated);
}

export function finishTeachBackProbing(
	id: string,
	input: { monologue?: string; elapsedSeconds?: number } = {},
): ClientTeachBack {
	const record = stores.teachBackStore.get(id);
	if (!record) throw new Error("Teach-back session not found.");
	if (record.status === "evaluated" || record.status === "evaluating") {
		return toClientTeachBackView(record);
	}

	const monologue = record.status === "free_recall" && typeof input.monologue === "string"
		? input.monologue.trim()
		: record.monologue;
	if (!monologue) {
		throw new Error("Write or dictate your explanation before finishing.");
	}

	const elapsedSeconds = typeof input.elapsedSeconds === "number" && Number.isFinite(input.elapsedSeconds)
		? Math.max(record.elapsedSeconds, Math.round(input.elapsedSeconds))
		: record.elapsedSeconds;

	const updated: TeachBackRecord = {
		...record,
		status: "ready_to_evaluate",
		monologue,
		elapsedSeconds,
	};
	stores.teachBackStore.save(updated);
	emit("teach-backs-changed", { teachBackId: id });
	return toClientTeachBackView(updated);
}

const runAttempt = createAssessmentAttemptRunner<ClientTeachBack>();

export async function evaluateTeachBack(
	id: string,
	input: { selfConfidence?: number | null; elapsedSeconds?: number } = {},
	deps?: { engine?: PiEngine; signal?: AbortSignal },
): Promise<ClientTeachBack> {
	return runAttempt(id, deps?.signal, (signal) => evaluateTeachBackAttempt(id, input, { ...deps, signal }));
}

async function evaluateTeachBackAttempt(
	id: string,
	input: { selfConfidence?: number | null; elapsedSeconds?: number },
	deps?: { engine?: PiEngine; signal?: AbortSignal },
): Promise<ClientTeachBack> {
	const record = stores.teachBackStore.get(id);
	if (!record) throw new Error("Teach-back session not found.");
	if (record.status === "evaluated") {
		return toClientTeachBackView(record);
	}
	if (record.status === "evaluating" && record.report) return finalizeAttempt(record);
	if (!record.monologue.trim()) {
		throw new Error("Explanation cannot be empty before evaluation.");
	}

	const prevStatus = record.status;
	const selfConfidence =
		typeof input.selfConfidence === "number" && Number.isFinite(input.selfConfidence)
			? Math.max(0, Math.min(100, Math.round(input.selfConfidence)))
			: null;
	const elapsedSeconds = typeof input.elapsedSeconds === "number" && Number.isFinite(input.elapsedSeconds)
		? Math.max(record.elapsedSeconds, Math.round(input.elapsedSeconds))
		: record.elapsedSeconds;

	const evaluatingRecord: TeachBackRecord = {
		...record,
		status: "evaluating",
		selfConfidence,
		elapsedSeconds,
	};
	try {
		stores.teachBackStore.save(evaluatingRecord);
		emit("teach-backs-changed", { teachBackId: id });
		const rawEval = await evaluateTeachBackSession({
			scopeLabel: evaluatingRecord.scope.label,
			targetPropositions: evaluatingRecord.targetPropositions,
			targetChains: evaluatingRecord.targetChains,
			monologue: evaluatingRecord.monologue,
			probingTurns: evaluatingRecord.probingTurns,
			engine: deps?.engine,
			signal: deps?.signal,
		});

		deps?.signal?.throwIfAborted();
		if (stores.teachBackStore.get(id)?.status !== "evaluating") throw new Error("Teach-back session not found.");

		const evaluatedAt = new Date().toISOString();
		const report = buildTeachBackReport({
			targetPropositions: evaluatingRecord.targetPropositions,
			targetChains: evaluatingRecord.targetChains,
			rawPropositions: rawEval.propositions,
			rawChains: rawEval.chains,
			solidPoint: rawEval.solidPoint,
			mainGap: rawEval.mainGap,
			summary: rawEval.summary,
			selfConfidence,
			evaluatedAt,
		});

		const pending = { ...evaluatingRecord, report };
		stores.teachBackStore.save(pending);
		return finalizeAttempt(pending);
	} catch (err) {
		const current = stores.teachBackStore.get(id);
		if (current?.status !== "evaluating" || current.report) throw err;
		const reverted: TeachBackRecord = {
			...evaluatingRecord,
			status: prevStatus === "evaluating" ? "ready_to_evaluate" : prevStatus,
		};
		stores.teachBackStore.save(reverted);
		emit("teach-backs-changed", { teachBackId: id });
		throw err;
	}
}

function finalizeAttempt(record: TeachBackRecord): ClientTeachBack {
	const report = record.report;
	if (!report) throw new Error("Missing assessment report.");
	const completed: TeachBackRecord = { ...record, status: "evaluated", completedAt: report.evaluatedAt };
	const observations = teachBackToMemoryObservations(completed);
	if (observations.length && stores.memoryStore.upsertObservations(observations)) emit("memory-changed", {});
	recordAssessmentStudyInterval(record.scope.chatId ?? record.id, record.startedAt, report.evaluatedAt, record.elapsedSeconds);
	stores.teachBackStore.save(completed);
	emit("teach-backs-changed", { teachBackId: record.id });
	return toClientTeachBackView(completed);
}
