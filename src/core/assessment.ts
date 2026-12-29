import type {
	AssessmentEligibility,
	AssessmentQuestion,
	AssessmentQuestionGrade,
	AssessmentReport,
	AssessmentResponse,
	AssessmentScopeKind,
	ClientColdAssessment,
	ColdAssessmentRecord,
	ColdAssessmentSummary,
} from "./contracts/assessment.ts";
import type { GraphNode } from "./contracts/graph.ts";
import type { MemoryObservation, NodeMemoryView, PracticeMissClass } from "./contracts/memory.ts";

export const COLD_ASSESSMENT_BLIND_SPOT_THRESHOLD = 80;
export const COLD_ASSESSMENT_MIN_COURSE_TOPICS = 2;
export const COLD_ASSESSMENT_MIN_COURSE_NODES = 4;
export const COLD_ASSESSMENT_MIN_CLUSTER_NODES = 2;
export const COLD_ASSESSMENT_DEFAULT_COUNT = 5;
export const COLD_ASSESSMENT_MAX_COUNT = 10;

export interface InterleaveCandidate {
	node: GraphNode;
	topicKey: string;
	topicLabel: string;
	memory?: NodeMemoryView;
	hasOpenBlindSpot?: boolean;
}

export function evaluateAssessmentEligibility(args: {
	scopeKind: AssessmentScopeKind;
	propositionCount: number;
	distinctTopicCount: number;
}): AssessmentEligibility {
	const { scopeKind, propositionCount, distinctTopicCount } = args;
	const minRequired = scopeKind === "course" ? COLD_ASSESSMENT_MIN_COURSE_NODES : COLD_ASSESSMENT_MIN_CLUSTER_NODES;

	const eligible = scopeKind === "course"
		? propositionCount >= 2 && (distinctTopicCount >= COLD_ASSESSMENT_MIN_COURSE_TOPICS || propositionCount >= COLD_ASSESSMENT_MIN_COURSE_NODES)
		: propositionCount >= COLD_ASSESSMENT_MIN_CLUSTER_NODES;

	let reason: string | undefined;
	if (!eligible) {
		if (scopeKind === "course") {
			reason = propositionCount === 0
				? "This course has no covered concepts in the knowledge graph yet. Complete at least 2 lessons or study sessions first."
				: `Need at least ${COLD_ASSESSMENT_MIN_COURSE_TOPICS} distinct covered topics or ${COLD_ASSESSMENT_MIN_COURSE_NODES} concepts in this course's graph (currently ${propositionCount} ${propositionCount === 1 ? "concept" : "concepts"} across ${distinctTopicCount} ${distinctTopicCount === 1 ? "topic" : "topics"}).`;
		} else {
			reason = `Select at least ${minRequired} concepts to run a cold assessment (currently ${propositionCount}).`;
		}
	}

	const maxCount = Math.min(COLD_ASSESSMENT_MAX_COUNT, Math.max(0, propositionCount));
	const suggestedSet = new Set<number>();
	if (maxCount >= 5) suggestedSet.add(5);
	if (maxCount >= 8) suggestedSet.add(8);
	if (suggestedSet.size === 0 && maxCount >= 2) {
		suggestedSet.add(maxCount);
	}
	const suggestedCounts = [...suggestedSet].sort((a, b) => a - b);
	const defaultCount = suggestedCounts.includes(COLD_ASSESSMENT_DEFAULT_COUNT)
		? COLD_ASSESSMENT_DEFAULT_COUNT
		: (suggestedCounts[0] ?? Math.min(COLD_ASSESSMENT_DEFAULT_COUNT, maxCount));

	return {
		eligible,
		...(reason ? { reason } : {}),
		propositionCount,
		distinctTopicCount,
		suggestedCounts,
		defaultCount,
		maxCount,
	};
}

function candidateWeight(c: InterleaveCandidate): number {
	let score = 0;
	if (c.hasOpenBlindSpot) score += 50;
	if (c.memory?.state === "fragile") score += 30;
	else if (c.memory?.state === "decaying") score += 20;
	else if (c.memory?.state === "unverified") score += 10;
	else score += 5;
	score += Math.min(20, c.memory?.priority ?? 0) * 0.2;
	return score;
}

/**
 * Picks `count` candidates interleaved across distinct topics so consecutive
 * questions do not come from the same topic/lesson when >= 2 topics exist.
 * Deterministic when a custom `rng` is supplied (tests).
 */
export function selectInterleavedTargets(
	candidates: readonly InterleaveCandidate[],
	count: number,
	rng: () => number = Math.random,
): InterleaveCandidate[] {
	if (candidates.length === 0 || count <= 0) return [];
	const targetCount = Math.min(count, candidates.length);

	const byTopic = new Map<string, InterleaveCandidate[]>();
	for (const candidate of candidates) {
		const bucket = byTopic.get(candidate.topicKey) ?? [];
		bucket.push(candidate);
		byTopic.set(candidate.topicKey, bucket);
	}

	// Sort each topic bucket by priority with light jitter so repeated runs stay fresh.
	for (const bucket of byTopic.values()) {
		bucket.sort((a, b) => {
			const diff = candidateWeight(b) - candidateWeight(a);
			if (Math.abs(diff) > 5) return diff;
			return rng() - 0.5;
		});
	}

	// Shuffle topic order before round-robin interleaving.
	const topicKeys = [...byTopic.keys()];
	for (let i = topicKeys.length - 1; i > 0; i--) {
		const j = Math.floor(rng() * (i + 1));
		const tmp = topicKeys[i]!;
		topicKeys[i] = topicKeys[j]!;
		topicKeys[j] = tmp;
	}

	const picked: InterleaveCandidate[] = [];
	let lastTopicKey: string | null = null;

	while (picked.length < targetCount) {
		const availableKeys = topicKeys.filter((k) => (byTopic.get(k)?.length ?? 0) > 0);
		if (availableKeys.length === 0) break;

		// Prefer a topic different from the previous question's topic, picking from
		// the topic with the most remaining candidates first (ties broken by shuffled order)
		// to prevent late-stage clustering.
		const nonAdjacent = availableKeys.filter((k) => k !== lastTopicKey);
		const pool = nonAdjacent.length > 0 ? nonAdjacent : availableKeys;
		pool.sort((a, b) => (byTopic.get(b)?.length ?? 0) - (byTopic.get(a)?.length ?? 0));
		const chosenKey = pool[0]!;
		const next = byTopic.get(chosenKey)!.shift()!;
		picked.push(next);
		lastTopicKey = chosenKey;
	}

	return picked;
}

/**
 * Strips all spoiler/grading fields from an in-progress or grading assessment
 * so lesson titles, proposition names, and solutions never reach the client
 * before submission is graded.
 */
export function toClientAssessmentView(record: ColdAssessmentRecord): ClientColdAssessment {
	const revealed = record.status === "graded";
	return {
		id: record.id,
		title: record.title,
		status: record.status,
		scope: {
			kind: record.scope.kind,
			...(record.scope.courseId ? { courseId: record.scope.courseId } : {}),
			...(record.scope.clusterId ? { clusterId: record.scope.clusterId } : {}),
			label: record.scope.label,
			nodeCount: record.scope.nodeIds.length,
			...(revealed ? { nodeIds: record.scope.nodeIds } : {}),
		},
		questionCount: record.questionCount,
		createdAt: record.createdAt,
		startedAt: record.startedAt,
		submittedAt: record.submittedAt,
		elapsedSeconds: record.elapsedSeconds,
		questions: record.questions.map((q) => {
			const widget = q.widget
				? { title: q.widget.title, html: q.widget.html, answerFormat: q.widget.answerFormat }
				: undefined;
			if (!revealed) {
				return {
					id: q.id,
					index: q.index,
					kind: q.kind,
					prompt: q.prompt,
					...(widget ? { widget } : {}),
				};
			}
			return {
				id: q.id,
				index: q.index,
				kind: q.kind,
				prompt: q.prompt,
				...(widget ? { widget } : {}),
				targetNodeIds: q.targetNodeIds,
				revealedTopic: q.revealedTopic,
				revealedPropositions: q.revealedPropositions,
				solutionOutline: q.solutionOutline,
			};
		}),
		responses: record.responses,
		report: revealed ? record.report : null,
		...(revealed && record.clarifications ? { clarifications: record.clarifications } : {}),
	};
}

export function toColdAssessmentSummary(record: ColdAssessmentRecord): ColdAssessmentSummary {
	return {
		id: record.id,
		title: record.title,
		status: record.status,
		scopeKind: record.scope.kind,
		scopeLabel: record.scope.label,
		...(record.scope.courseId ? { courseId: record.scope.courseId } : {}),
		...(record.scope.clusterId ? { clusterId: record.scope.clusterId } : {}),
		questionCount: record.questionCount,
		createdAt: record.createdAt,
		submittedAt: record.submittedAt,
		elapsedSeconds: record.elapsedSeconds,
		correctCount: record.report ? record.report.correctCount : null,
		accuracyPct: record.report ? record.report.accuracyPct : null,
		blindSpotCount: record.report ? record.report.blindSpotCount : null,
	};
}

const MISS_CLASS_DESCRIPTIONS: Record<Exclude<PracticeMissClass, null>, string> = {
	discrimination: "method discrimination (choosing the wrong tool, theorem, or approach without lesson cues)",
	structural: "structural gaps (missing or inverted underlying principles)",
	cue: "cue recognition (missing the feature in the problem that triggers the right concept)",
	execution: "execution slips (right method chosen, error while carrying out the steps)",
	careless: "careless slips (minor arithmetic, sign, or reading mistakes)",
};

export function describeMissPattern(
	missCounts: ReadonlyMap<Exclude<PracticeMissClass, null>, number>,
	totalMissed: number,
): { dominant: PracticeMissClass; summary: string } {
	if (totalMissed === 0) {
		return {
			dominant: null,
			summary: "Clean cold transfer across every question in this block.",
		};
	}

	let dominant: Exclude<PracticeMissClass, null> | null = null;
	let topCount = 0;
	for (const [cls, count] of missCounts) {
		if (count > topCount) {
			topCount = count;
			dominant = cls;
		}
	}

	if (!dominant || topCount === 0) {
		return {
			dominant: null,
			summary: `${totalMissed} ${totalMissed === 1 ? "question needs" : "questions need"} follow-up practice.`,
		};
	}

	const desc = MISS_CLASS_DESCRIPTIONS[dominant];
	if (topCount === 1 && totalMissed > 1) {
		return {
			dominant,
			summary: `Mixed error profile across ${totalMissed} misses; primary signal is ${desc}.`,
		};
	}
	return {
		dominant,
		summary: `${topCount} of ${totalMissed} ${totalMissed === 1 ? "miss was" : "misses were"} ${desc}.`,
	};
}

export function buildAssessmentReport(args: {
	questions: readonly AssessmentQuestion[];
	responses: Readonly<Record<string, AssessmentResponse>>;
	rawGrades: ReadonlyArray<{
		questionId: string;
		verdict: AssessmentQuestionGrade["verdict"];
		explanation: string;
		correctSolution: string;
		missClass: PracticeMissClass;
	}>;
	openBlindSpotNodeIds: ReadonlySet<string>;
	gradedAt: string;
}): AssessmentReport {
	const gradeByQ = new Map(args.rawGrades.map((g) => [g.questionId, g]));

	let correctCount = 0;
	let partialCount = 0;
	let incorrectCount = 0;
	let dontKnowCount = 0;

	let confCount = 0;
	let confSum = 0;
	let confCorrectSum = 0;

	let blindSpotCount = 0;
	let repairedBlindSpotCount = 0;
	const failedNodeIds = new Set<string>();
	const missCounts = new Map<Exclude<PracticeMissClass, null>, number>();

	const grades: AssessmentQuestionGrade[] = args.questions.map((q) => {
		const resp = args.responses[q.id];
		const raw = gradeByQ.get(q.id);
		const isBlank = !resp || (resp.dontKnow !== true && resp.answerText.trim() === "" && !resp.widgetAnswer && resp.thinking.trim() === "");
		const dontKnow = resp?.dontKnow === true || isBlank || raw?.verdict === "dont_know";
		const verdict: AssessmentQuestionGrade["verdict"] = dontKnow ? "dont_know" : (raw?.verdict ?? "incorrect");
		const score = verdict === "correct" ? 1 : verdict === "partial" ? 0.5 : 0;

		if (verdict === "correct") correctCount++;
		else if (verdict === "partial") partialCount++;
		else if (verdict === "dont_know") dontKnowCount++;
		else incorrectCount++;

		const confidence = !dontKnow && verdict !== "partial" && typeof resp?.confidence === "number" && Number.isFinite(resp.confidence)
			? Math.max(0, Math.min(100, resp.confidence))
			: null;

		if (confidence !== null) {
			confCount++;
			confSum += confidence;
			if (verdict === "correct") confCorrectSum++;
		}

		const isWrong = verdict !== "correct";
		const isBlindSpot = verdict === "incorrect" && confidence !== null && confidence >= COLD_ASSESSMENT_BLIND_SPOT_THRESHOLD;
		const repairedBlindSpot = verdict === "correct" && q.targetNodeIds.some((id) => args.openBlindSpotNodeIds.has(id));

		if (isBlindSpot) blindSpotCount++;
		if (repairedBlindSpot) repairedBlindSpotCount++;
		if (isWrong) {
			for (const nodeId of q.targetNodeIds) failedNodeIds.add(nodeId);
		}

		const missClass: PracticeMissClass = verdict === "correct" ? null : (raw?.missClass ?? null);
		if (isWrong && missClass) {
			missCounts.set(missClass, (missCounts.get(missClass) ?? 0) + 1);
		}

		return {
			questionId: q.id,
			verdict,
			score,
			explanation: raw?.explanation?.trim() || (dontKnow ? "Marked as “I don't know”." : "No explanation returned."),
			correctSolution: raw?.correctSolution?.trim() || q.solutionOutline,
			missClass,
			isBlindSpot,
			repairedBlindSpot,
		};
	});

	const totalQuestions = args.questions.length;
	const accuracyPct = totalQuestions > 0 ? Math.round((correctCount / totalQuestions) * 100) : 0;
	const avgConfidencePct = confCount > 0 ? Math.round((confSum / confCount) * 10) / 10 : null;
	const ratedAccuracyPct = confCount > 0 ? (confCorrectSum / confCount) * 100 : null;
	const calibrationGapPct = avgConfidencePct !== null && ratedAccuracyPct !== null
		? Math.round((avgConfidencePct - ratedAccuracyPct) * 10) / 10
		: null;

	const totalMissed = totalQuestions - correctCount;
	const { dominant: dominantMissClass, summary: dominantPatternSummary } = describeMissPattern(missCounts, totalMissed);

	return {
		gradedAt: args.gradedAt,
		totalQuestions,
		correctCount,
		partialCount,
		incorrectCount,
		dontKnowCount,
		accuracyPct,
		avgConfidencePct,
		calibrationGapPct,
		dominantMissClass,
		dominantPatternSummary,
		blindSpotCount,
		repairedBlindSpotCount,
		failedNodeIds: [...failedNodeIds],
		grades,
	};
}

export function assessmentToMemoryObservations(record: ColdAssessmentRecord): MemoryObservation[] {
	if (record.status !== "graded" || !record.report) return [];
	const gradeByQ = new Map(record.report.grades.map((g) => [g.questionId, g]));
	const at = record.report.gradedAt || record.submittedAt || record.createdAt;
	const observations: MemoryObservation[] = [];

	for (const q of record.questions) {
		if (q.targetNodeIds.length === 0) continue;
		const grade = gradeByQ.get(q.id);
		if (!grade) continue;
		const resp = record.responses[q.id];
		const dontKnow = resp?.dontKnow === true || grade.verdict === "dont_know";
		const isPartial = grade.verdict === "partial";
		const confidence = !dontKnow && !isPartial && typeof resp?.confidence === "number" && Number.isFinite(resp.confidence)
			? Math.max(0, Math.min(100, resp.confidence))
			: undefined;

		observations.push({
			id: `cold:${record.id}:${q.id}`,
			chatId: record.id,
			source: "cold_assessment",
			at,
			nodeIds: [...new Set(q.targetNodeIds)],
			correct: grade.verdict === "correct" || isPartial,
			...(dontKnow ? { dontKnow: true } : {}),
			...(confidence !== undefined ? { confidence } : {}),
			rung: isPartial ? "R2" : "R0",
			...(isPartial ? { outcome: "solvedWithHints" as const } : {}),
			missClass: grade.missClass,
		});
	}

	return observations;
}
