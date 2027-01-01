import { randomBytes } from "node:crypto";
import {
	assessmentToMemoryObservations,
	buildAssessmentReport,
	COLD_ASSESSMENT_DEFAULT_COUNT,
	COLD_ASSESSMENT_MAX_COUNT,
	evaluateAssessmentEligibility,
	selectInterleavedTargets,
	toClientAssessmentView,
	type InterleaveCandidate,
} from "../core/assessment.ts";
import type {
	AssessmentClarificationMessage,
	AssessmentEligibility,
	AssessmentQuestion,
	AssessmentResponse,
	AssessmentScope,
	AssessmentScopeKind,
	ClientColdAssessment,
	ColdAssessmentRecord,
	ColdAssessmentSummary,
} from "../core/contracts/assessment.ts";
import type { GraphNode, GraphSnapshot } from "../core/contracts/graph.ts";
import type { StudyInterval } from "../core/contracts/study.ts";
import { emit } from "../core/events.ts";
import { getGraph, graphSnapshot } from "../core/graph.ts";
import { summarizeStudyMetacognition } from "../core/memory.ts";
import {
	clarifyColdAssessmentQuestion,
	generateColdAssessmentQuestions,
	gradeColdAssessmentSubmission,
} from "../agent/subagents/cold-assessment.ts";
import type { PiEngine } from "../agent/models.ts";
import { courseNodeIdsFromData, graphMemorySnapshot } from "./memory.ts";
import { stores } from "./stores.ts";

type OrganizationData = Pick<ReturnType<typeof stores.organizationV2Store.read>, "folders" | "placements">;

export interface AssessmentScopeContext {
	graph?: GraphSnapshot;
	courseNodes?: readonly GraphNode[];
	organization?: OrganizationData;
	chatTitleById?: ReadonlyMap<string, string>;
	lessonTitleByChatId?: ReadonlyMap<string, string>;
	clusterByNodeId?: ReadonlyMap<string, { id: string; label: string }>;
}

export interface AssessmentScopeQuery {
	courseId?: string;
	clusterId?: string;
	nodeIds?: readonly string[];
}

interface ResolvedScopeCandidates {
	scopeKind: AssessmentScopeKind;
	scopeLabel: string;
	courseId?: string;
	clusterId?: string;
	candidates: InterleaveCandidate[];
	distinctTopicCount: number;
}

function makeAssessmentId(): string {
	return `assess_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
}

function resolveScopeCandidates(
	query: AssessmentScopeQuery,
	options: { includeMemory?: boolean; context?: AssessmentScopeContext } = {},
): ResolvedScopeCandidates {
	const includeMemory = options.includeMemory ?? true;
	const ctx = options.context;
	const snap = ctx?.graph ?? graphSnapshot(stores);
	const nodes = snap.propositions;
	const chains = snap.chains;

	let memoryById: ReturnType<typeof graphMemorySnapshot> = {};
	let openBlindSpotIds: ReadonlySet<string> = new Set();
	if (includeMemory) {
		const observations = stores.memoryStore.readObservations();
		memoryById = snap.memory ?? graphMemorySnapshot(Date.now(), { nodes, chains });
		const metacog = summarizeStudyMetacognition({
			observations,
			nodes,
			inRange: () => true,
		});
		openBlindSpotIds = new Set(
			metacog.blindSpots.items.filter((item) => item.status === "open").map((item) => item.nodeId),
		);
	}

	let clusterByNodeId = ctx?.clusterByNodeId;
	if (!clusterByNodeId) {
		const map = new Map<string, { id: string; label: string }>();
		for (const cluster of snap.clusters) {
			const label = cluster.label?.trim() || "Topic cluster";
			for (const memberId of cluster.members) {
				map.set(memberId, { id: cluster.id, label });
			}
		}
		clusterByNodeId = map;
	}

	const org = ctx?.organization ?? stores.organizationV2Store.read();
	let lessonTitleByChatId = ctx?.lessonTitleByChatId;
	if (!lessonTitleByChatId) {
		const map = new Map<string, string>();
		for (const folder of org.folders) {
			if (folder.archivedAt || !folder.course) continue;
			for (const lesson of folder.course.lessons) {
				map.set(lesson.chatId, lesson.title);
			}
		}
		lessonTitleByChatId = map;
	}

	let chatTitleById = ctx?.chatTitleById;
	if (!chatTitleById) {
		const map = new Map<string, string>();
		for (const summary of stores.chatStore.listChats()) {
			map.set(summary.id, summary.title);
		}
		chatTitleById = map;
	}

	let scopeKind: AssessmentScopeKind = "nodes";
	let scopeLabel = "Selected concepts";
	let allowedIds: Set<string> | undefined;
	let scopedNodes: readonly GraphNode[] = nodes;

	if (query.courseId) {
		scopeKind = "course";
		const folder = org.folders.find((f) => f.id === query.courseId && !f.archivedAt);
		scopeLabel = folder?.name ?? "Course";
		if (ctx?.courseNodes) scopedNodes = ctx.courseNodes;
		else allowedIds = courseNodeIdsFromData(org, nodes, query.courseId);
	} else if (query.clusterId) {
		scopeKind = "cluster";
		const cluster = snap.clusters.find((c) => c.id === query.clusterId);
		scopeLabel = cluster?.label?.trim() || "Topic cluster";
		allowedIds = new Set(cluster?.members ?? []);
	} else {
		scopeKind = "nodes";
		allowedIds = new Set((query.nodeIds ?? []).filter((id) => typeof id === "string" && id.length > 0));
	}

	const candidates: InterleaveCandidate[] = [];
	const topicKeys = new Set<string>();

	for (const node of scopedNodes) {
		if (allowedIds && !allowedIds.has(node.id)) continue;

		// Determine the most meaningful hidden topic/lesson label for interleaving & post-exam reveal.
		let topicKey: string | null = null;
		let topicLabel: string | null = null;

		if (query.courseId) {
			for (const pt of node.provenance) {
				const lessonTitle = lessonTitleByChatId.get(pt.chatId);
				if (lessonTitle) {
					topicKey = `lesson:${pt.chatId}`;
					topicLabel = lessonTitle;
					break;
				}
			}
		}

		if (!topicKey) {
			const cluster = clusterByNodeId.get(node.id);
			if (cluster) {
				topicKey = `cluster:${cluster.id}`;
				topicLabel = cluster.label;
			}
		}

		if (!topicKey && node.provenance.length > 0) {
			const firstChatId = node.provenance[0]!.chatId;
			topicKey = `source:${firstChatId}`;
			topicLabel = chatTitleById.get(firstChatId) ?? "Covered session";
		}

		const finalKey = topicKey ?? `node:${node.id}`;
		const finalLabel = topicLabel ?? "Course concepts";
		topicKeys.add(finalKey);

		candidates.push({
			node,
			topicKey: finalKey,
			topicLabel: finalLabel,
			memory: memoryById[node.id],
			hasOpenBlindSpot: openBlindSpotIds.has(node.id),
		});
	}

	return {
		scopeKind,
		scopeLabel,
		...(query.courseId ? { courseId: query.courseId } : {}),
		...(query.clusterId ? { clusterId: query.clusterId } : {}),
		candidates,
		distinctTopicCount: topicKeys.size,
	};
}

export function checkAssessmentEligibility(
	query: AssessmentScopeQuery,
	all: readonly ColdAssessmentSummary[] = stores.assessmentStore.list(),
	context?: AssessmentScopeContext,
): {
	scopeLabel: string;
	eligibility: AssessmentEligibility;
	recent: ColdAssessmentSummary[];
} {
	const resolved = resolveScopeCandidates(query, { includeMemory: false, context });
	const eligibility = evaluateAssessmentEligibility({
		scopeKind: resolved.scopeKind,
		propositionCount: resolved.candidates.length,
		distinctTopicCount: resolved.distinctTopicCount,
	});
	const recent = query.courseId
		? all.filter((a) => a.courseId === query.courseId).slice(0, 5)
		: query.clusterId
			? all.filter((a) => a.clusterId === query.clusterId).slice(0, 5)
			: all.slice(0, 5);

	return { scopeLabel: resolved.scopeLabel, eligibility, recent };
}

export function listAssessments(filter?: { courseId?: string }): ColdAssessmentSummary[] {
	const all = stores.assessmentStore.list();
	if (filter?.courseId) {
		return all.filter((item) => item.courseId === filter.courseId);
	}
	return all;
}

export function getAssessmentForClient(id: string): ClientColdAssessment | null {
	const record = stores.assessmentStore.get(id);
	if (!record) return null;
	return toClientAssessmentView(record);
}

export function deleteAssessment(id: string): boolean {
	const deleted = stores.assessmentStore.delete(id);
	if (deleted) emit("assessments-changed", { assessmentId: id });
	return deleted;
}

export async function createColdAssessment(
	input: AssessmentScopeQuery & {
		questionCount?: number;
		title?: string;
	},
	deps?: { engine?: PiEngine; signal?: AbortSignal; rng?: () => number },
): Promise<ClientColdAssessment> {
	const resolved = resolveScopeCandidates(input);
	const eligibility = evaluateAssessmentEligibility({
		scopeKind: resolved.scopeKind,
		propositionCount: resolved.candidates.length,
		distinctTopicCount: resolved.distinctTopicCount,
	});
	if (!eligibility.eligible) {
		throw new Error(eligibility.reason ?? "Not enough covered concepts for a cold assessment.");
	}

	const requestedCount = typeof input.questionCount === "number" && Number.isFinite(input.questionCount)
		? Math.round(input.questionCount)
		: eligibility.defaultCount || COLD_ASSESSMENT_DEFAULT_COUNT;
	const questionCount = Math.max(2, Math.min(COLD_ASSESSMENT_MAX_COUNT, eligibility.maxCount, requestedCount));

	const selected = selectInterleavedTargets(resolved.candidates, questionCount, deps?.rng);
	const generationTargets = selected.map((candidate, index) => ({
		index,
		topicLabel: candidate.topicLabel,
		propositions: [{
			id: candidate.node.id,
			name: candidate.node.name,
			statement: candidate.node.statement,
		}],
	}));

	const generated = await generateColdAssessmentQuestions({
		scopeLabel: resolved.scopeLabel,
		targets: generationTargets,
		engine: deps?.engine,
		signal: deps?.signal,
	});

	const questions: AssessmentQuestion[] = generated.map((g, idx) => {
		const target = selected[g.index] ?? selected[idx]!;
		return {
			id: `q${idx + 1}`,
			index: idx,
			kind: g.kind,
			prompt: g.prompt.trim(),
			...(g.kind === "widget_check" && g.widget ? { widget: g.widget } : {}),
			targetNodeIds: [target.node.id],
			revealedTopic: target.topicLabel,
			revealedPropositions: [{
				id: target.node.id,
				name: target.node.name,
				statement: target.node.statement,
			}],
			solutionOutline: g.solutionOutline.trim(),
		};
	});

	const now = new Date().toISOString();
	const scope: AssessmentScope = {
		kind: resolved.scopeKind,
		...(resolved.courseId ? { courseId: resolved.courseId } : {}),
		...(resolved.clusterId ? { clusterId: resolved.clusterId } : {}),
		label: resolved.scopeLabel,
		nodeIds: [...new Set(selected.map((c) => c.node.id))],
	};

	const record: ColdAssessmentRecord = {
		id: makeAssessmentId(),
		title: input.title?.trim() || `Cold assessment: ${resolved.scopeLabel}`,
		status: "in_progress",
		scope,
		questionCount: questions.length,
		createdAt: now,
		startedAt: now,
		submittedAt: null,
		elapsedSeconds: 0,
		questions,
		responses: {},
		report: null,
	};

	stores.assessmentStore.save(record);
	emit("assessments-changed", { assessmentId: record.id });
	return toClientAssessmentView(record);
}

function sanitizeResponsePatch(
	existing: Record<string, AssessmentResponse>,
	incoming: Record<string, Partial<AssessmentResponse>> | undefined,
	validQuestionIds: ReadonlySet<string>,
	nowIso: string,
): Record<string, AssessmentResponse> {
	if (!incoming) return existing;
	const next: Record<string, AssessmentResponse> = { ...existing };
	for (const [qId, patch] of Object.entries(incoming)) {
		if (!validQuestionIds.has(qId) || !patch || typeof patch !== "object") continue;
		const prev = next[qId];
		const dontKnow = typeof patch.dontKnow === "boolean" ? patch.dontKnow : (prev?.dontKnow ?? false);
		const rawConf = patch.confidence !== undefined ? patch.confidence : (prev?.confidence ?? null);
		const confidence = dontKnow
			? null
			: (typeof rawConf === "number" && Number.isFinite(rawConf) ? Math.max(0, Math.min(100, Math.round(rawConf))) : null);
		next[qId] = {
			questionId: qId,
			answerText: typeof patch.answerText === "string" ? patch.answerText : (prev?.answerText ?? ""),
			...(patch.widgetAnswer !== undefined ? { widgetAnswer: patch.widgetAnswer } : prev?.widgetAnswer ? { widgetAnswer: prev.widgetAnswer } : {}),
			thinking: typeof patch.thinking === "string" ? patch.thinking : (prev?.thinking ?? ""),
			confidence,
			dontKnow,
			updatedAt: nowIso,
		};
	}
	return next;
}

export function saveAssessmentDraft(
	id: string,
	patch: {
		responses?: Record<string, Partial<AssessmentResponse>>;
		elapsedSeconds?: number;
	},
): ClientColdAssessment | null {
	const record = stores.assessmentStore.get(id);
	if (!record) return null;
	if (record.status !== "in_progress") {
		throw new Error("Assessment has already been submitted and is read-only.");
	}
	const validIds = new Set(record.questions.map((q) => q.id));
	const nowIso = new Date().toISOString();
	const updated: ColdAssessmentRecord = {
		...record,
		responses: sanitizeResponsePatch(record.responses, patch.responses, validIds, nowIso),
		elapsedSeconds: typeof patch.elapsedSeconds === "number" && Number.isFinite(patch.elapsedSeconds)
			? Math.max(record.elapsedSeconds, Math.round(patch.elapsedSeconds))
			: record.elapsedSeconds,
	};
	stores.assessmentStore.save(updated);
	return toClientAssessmentView(updated);
}

const activeAttempts = new Map<string, Promise<ClientColdAssessment>>();

export async function submitColdAssessment(
	id: string,
	input: {
		responses?: Record<string, Partial<AssessmentResponse>>;
		elapsedSeconds?: number;
	} = {},
	deps?: { engine?: PiEngine; signal?: AbortSignal },
): Promise<ClientColdAssessment> {
	const active = activeAttempts.get(id);
	if (active) return active;

	const attempt = Promise.resolve().then(() => gradeAssessmentAttempt(id, input, deps));
	activeAttempts.set(id, attempt);
	try {
		return await attempt;
	} finally {
		activeAttempts.delete(id);
	}
}

async function gradeAssessmentAttempt(
	id: string,
	input: {
		responses?: Record<string, Partial<AssessmentResponse>>;
		elapsedSeconds?: number;
	},
	deps?: { engine?: PiEngine; signal?: AbortSignal },
): Promise<ClientColdAssessment> {
	const record = stores.assessmentStore.get(id);
	if (!record) throw new Error("Assessment not found.");
	if (record.status === "graded") {
		return toClientAssessmentView(record);
	}

	const validIds = new Set(record.questions.map((q) => q.id));
	const nowIso = new Date().toISOString();
	const finalResponses = sanitizeResponsePatch(record.responses, input.responses, validIds, nowIso);
	const elapsedSeconds = typeof input.elapsedSeconds === "number" && Number.isFinite(input.elapsedSeconds)
		? Math.max(record.elapsedSeconds, Math.round(input.elapsedSeconds))
		: record.elapsedSeconds;

	const gradingRecord: ColdAssessmentRecord = {
		...record,
		status: "grading",
		submittedAt: nowIso,
		elapsedSeconds,
		responses: finalResponses,
	};
	try {
		stores.assessmentStore.save(gradingRecord);
		emit("assessments-changed", { assessmentId: id });

		// Snapshot currently open blind spots BEFORE recording this assessment's observations
		// so we can accurately flag repaired blind spots in the diagnostic report.
		const { nodes } = getGraph(stores.graphStore);
		const priorObs = stores.memoryStore.readObservations();
		const priorMetacog = summarizeStudyMetacognition({
			observations: priorObs,
			nodes,
			inRange: () => true,
		});
		const openBlindSpotNodeIds = new Set(
			priorMetacog.blindSpots.items.filter((item) => item.status === "open").map((item) => item.nodeId),
		);
		const rawGrades = await gradeColdAssessmentSubmission({
			questions: gradingRecord.questions,
			responses: gradingRecord.responses,
			engine: deps?.engine,
			signal: deps?.signal,
		});

		const gradedAt = new Date().toISOString();
		const report = buildAssessmentReport({
			questions: gradingRecord.questions,
			responses: gradingRecord.responses,
			rawGrades,
			openBlindSpotNodeIds,
			gradedAt,
		});

		const gradedRecord: ColdAssessmentRecord = {
			...gradingRecord,
			status: "graded",
			report,
		};

		stores.assessmentStore.save(gradedRecord);

		// Integrate with Phase 2 (FIRe memory) and Phase 3 (Study Time metacognitive radar).
		const memoryObservations = assessmentToMemoryObservations(gradedRecord);
		if (memoryObservations.length > 0) {
			const changed = stores.memoryStore.upsertObservations(memoryObservations);
			if (changed) emit("memory-changed", {});
		}

		// Record the elapsed Cold Assessment duration in Study Time.
		const durationSeconds = Math.max(0, gradedRecord.elapsedSeconds);
		if (durationSeconds > 0) {
			const endMs = Date.parse(gradedAt);
			const startedMs = Date.parse(gradedRecord.startedAt);
			const computedStartMs = Number.isFinite(startedMs)
				? Math.max(startedMs, endMs - durationSeconds * 1000)
				: endMs - durationSeconds * 1000;
			if (Number.isFinite(endMs) && Number.isFinite(computedStartMs) && endMs > computedStartMs) {
				const interval: StudyInterval = {
					v: 1,
					chatId: gradedRecord.id,
					start: new Date(computedStartMs).toISOString(),
					end: gradedAt,
					endReason: "stop",
				};
				stores.studyStore.appendIntervals([interval]);
			}
		}
		emit("assessments-changed", { assessmentId: id });

		return toClientAssessmentView(gradedRecord);
	} catch (err) {
		if (stores.assessmentStore.get(id)?.status !== "grading") throw err;
		// Revert to in_progress on grading failure so the learner does not lose their answers.
		const reverted: ColdAssessmentRecord = {
			...gradingRecord,
			status: "in_progress",
			submittedAt: null,
		};
		stores.assessmentStore.save(reverted);
		emit("assessments-changed", { assessmentId: id });
		throw err;
	}
}

export async function clarifyAssessmentQuestion(
	id: string,
	questionId: string,
	message: string,
	deps?: { engine?: PiEngine; signal?: AbortSignal },
): Promise<AssessmentClarificationMessage[]> {
	const trimmed = message.trim();
	if (!trimmed) throw new Error("Clarification message cannot be empty.");

	const record = stores.assessmentStore.get(id);
	if (!record) throw new Error("Assessment not found.");
	if (record.status !== "graded") {
		throw new Error("Clarifications are only available after the assessment has been submitted and graded.");
	}

	const question = record.questions.find((q) => q.id === questionId);
	if (!question) throw new Error("Question not found.");

	const grade = record.report?.grades.find((g) => g.questionId === questionId);
	const existing = record.clarifications?.[questionId] ?? [];

	const reply = await clarifyColdAssessmentQuestion({
		question,
		response: record.responses[questionId],
		grade,
		history: existing,
		userMessage: trimmed,
		engine: deps?.engine,
		signal: deps?.signal,
	});

	const now = new Date().toISOString();
	const updatedThread: AssessmentClarificationMessage[] = [
		...existing,
		{ role: "user", text: trimmed, at: now },
		{ role: "assistant", text: reply, at: new Date().toISOString() },
	];

	const updatedRecord: ColdAssessmentRecord = {
		...record,
		clarifications: {
			...(record.clarifications ?? {}),
			[questionId]: updatedThread,
		},
	};
	stores.assessmentStore.save(updatedRecord);
	emit("assessments-changed", { assessmentId: id });
	return updatedThread;
}
