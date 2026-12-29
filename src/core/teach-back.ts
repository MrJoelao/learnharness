import type { MemoryObservation } from "./contracts/memory.ts";
import type {
	ClientTeachBack,
	TeachBackChainDiagnosis,
	TeachBackChainStatus,
	TeachBackEligibility,
	TeachBackPropositionDiagnosis,
	TeachBackPropositionOutcome,
	TeachBackRecord,
	TeachBackReport,
	TeachBackScopeKind,
	TeachBackSummary,
	TeachBackTargetChain,
	TeachBackTargetProposition,
} from "./contracts/teach-back.ts";

export const TEACH_BACK_MAX_PROBING_TURNS = 4;
export const TEACH_BACK_BLIND_SPOT_CONFIDENCE_THRESHOLD = 80;
export const TEACH_BACK_OVERCONFIDENCE_GAP_THRESHOLD = 20;
export const TEACH_BACK_MIN_PROPOSITIONS = 1;

export function buildTeachBackPrompt(scopeLabel: string): string {
	return `Explain "${scopeLabel}" from scratch to someone who knows the basics but has not seen this topic yet. Focus on how the ideas fit together and why they hold.`;
}

export function evaluateTeachBackEligibility(args: {
	scopeKind: TeachBackScopeKind;
	propositionCount: number;
	chainCount: number;
}): TeachBackEligibility {
	const { scopeKind, propositionCount, chainCount } = args;
	const eligible = propositionCount >= TEACH_BACK_MIN_PROPOSITIONS;
	let reason: string | undefined;
	if (!eligible) {
		if (scopeKind === "lesson") {
			reason = "This lesson does not have extracted concepts in the knowledge graph yet. Continue the lesson or wait for graph extraction before starting a closed-book teach-back.";
		} else if (scopeKind === "course") {
			reason = "This course scope has no extracted concepts in the knowledge graph yet. Complete at least one lesson first.";
		} else if (scopeKind === "cluster") {
			reason = "This topic cluster has no concepts available for a teach-back.";
		} else {
			reason = "Select at least one concept from the knowledge graph to start a teach-back.";
		}
	}
	return {
		eligible,
		...(reason ? { reason } : {}),
		propositionCount,
		chainCount,
	};
}

export function countSkepticalProbes(record: Pick<TeachBackRecord, "probingTurns">): number {
	let count = 0;
	for (const turn of record.probingTurns) {
		if (turn.role === "student") count++;
	}
	return count;
}

/**
 * Strips all spoilers (node IDs, proposition list, proposition count, causal
 * chains, and diagnostic report) while the session is closed-book.
 * Only once `status === "evaluated"` does the book reopen.
 */
export function toClientTeachBackView(record: TeachBackRecord): ClientTeachBack {
	const revealed = record.status === "evaluated";
	return {
		id: record.id,
		title: record.title,
		status: record.status,
		scope: {
			kind: record.scope.kind,
			...(record.scope.chatId ? { chatId: record.scope.chatId } : {}),
			...(record.scope.courseId ? { courseId: record.scope.courseId } : {}),
			...(record.scope.lessonChatIds ? { lessonChatIds: record.scope.lessonChatIds } : {}),
			...(record.scope.clusterId ? { clusterId: record.scope.clusterId } : {}),
			label: record.scope.label,
			...(revealed ? { nodeIds: record.scope.nodeIds } : {}),
		},
		prompt: record.prompt,
		maxProbingTurns: record.maxProbingTurns,
		probingTurnCount: countSkepticalProbes(record),
		createdAt: record.createdAt,
		startedAt: record.startedAt,
		completedAt: record.completedAt,
		elapsedSeconds: record.elapsedSeconds,
		monologue: record.monologue,
		probingTurns: record.probingTurns,
		selfConfidence: record.selfConfidence,
		report: revealed ? record.report : null,
	};
}

export function toTeachBackSummary(record: TeachBackRecord): TeachBackSummary {
	const report = record.status === "evaluated" ? record.report : null;
	return {
		id: record.id,
		title: record.title,
		status: record.status,
		scopeKind: record.scope.kind,
		scopeLabel: record.scope.label,
		...(record.scope.chatId ? { chatId: record.scope.chatId } : {}),
		...(record.scope.courseId ? { courseId: record.scope.courseId } : {}),
		...(record.scope.clusterId ? { clusterId: record.scope.clusterId } : {}),
		createdAt: record.createdAt,
		completedAt: record.completedAt,
		elapsedSeconds: record.elapsedSeconds,
		totalPropositions: report ? report.totalPropositions : null,
		autonomousCount: report ? report.autonomousCount : null,
		promptedCount: report ? report.promptedCount : null,
		gapCount: report ? report.omittedCount + report.inaccurateCount : null,
		scorePct: report ? report.scorePct : null,
	};
}

export interface RawTeachBackPropositionEval {
	nodeId: string;
	outcome: TeachBackPropositionOutcome;
	evidence: string;
	learnerSaid?: string;
	whatActuallyHolds?: string;
}

export interface RawTeachBackChainEval {
	chainId: string;
	status: TeachBackChainStatus;
	breakPoint?: string;
	note: string;
}

export function buildTeachBackReport(args: {
	targetPropositions: readonly TeachBackTargetProposition[];
	targetChains: readonly TeachBackTargetChain[];
	rawPropositions: readonly RawTeachBackPropositionEval[];
	rawChains: readonly RawTeachBackChainEval[];
	solidPoint: string;
	mainGap: string;
	summary: string;
	selfConfidence: number | null;
	evaluatedAt: string;
}): TeachBackReport {
	const propById = new Map(args.rawPropositions.map((p) => [p.nodeId, p]));
	const chainById = new Map(args.rawChains.map((c) => [c.chainId, c]));

	let autonomousCount = 0;
	let promptedCount = 0;
	let omittedCount = 0;
	let inaccurateCount = 0;
	const gapNodeIds: string[] = [];

	const propositions: TeachBackPropositionDiagnosis[] = args.targetPropositions.map((target) => {
		const raw = propById.get(target.id);
		const outcome: TeachBackPropositionOutcome = raw?.outcome ?? "omitted";
		if (outcome === "autonomous") autonomousCount++;
		else if (outcome === "prompted") promptedCount++;
		else if (outcome === "inaccurate") {
			inaccurateCount++;
			gapNodeIds.push(target.id);
		} else {
			omittedCount++;
			gapNodeIds.push(target.id);
		}

		const learnerSaid = raw?.learnerSaid?.trim();
		const whatActuallyHolds = raw?.whatActuallyHolds?.trim();

		return {
			nodeId: target.id,
			name: target.name,
			statement: target.statement,
			outcome,
			evidence: raw?.evidence?.trim() || (outcome === "omitted" ? "Not mentioned during free recall or probing." : ""),
			...(outcome === "inaccurate" && learnerSaid ? { learnerSaid } : {}),
			...(outcome === "inaccurate" ? { whatActuallyHolds: whatActuallyHolds || target.statement } : {}),
		};
	});

	const chains: TeachBackChainDiagnosis[] = args.targetChains.map((target) => {
		const raw = chainById.get(target.id);
		const status: TeachBackChainStatus = raw?.status ?? "omitted";
		const breakPoint = raw?.breakPoint?.trim();
		return {
			chainId: target.id,
			premiseNames: target.premiseNames,
			conclusionName: target.conclusionName,
			relation: target.relation,
			status,
			...(breakPoint && (status === "partial" || status === "broken") ? { breakPoint } : {}),
			note: raw?.note?.trim() || (status === "omitted" ? "Causal link was not articulated." : ""),
		};
	});

	const totalPropositions = propositions.length;
	const weightedScore = autonomousCount + promptedCount * 0.5;
	const scorePct = totalPropositions > 0 ? Math.round((weightedScore / totalPropositions) * 100) : 0;
	const autonomousPct = totalPropositions > 0 ? Math.round((autonomousCount / totalPropositions) * 100) : 0;

	const selfConfidencePct =
		typeof args.selfConfidence === "number" && Number.isFinite(args.selfConfidence)
			? Math.max(0, Math.min(100, Math.round(args.selfConfidence)))
			: null;

	const calibrationGapPct =
		selfConfidencePct !== null ? Math.round((selfConfidencePct - scorePct) * 10) / 10 : null;

	const isOverconfidentBlindSpot =
		selfConfidencePct !== null &&
		selfConfidencePct >= TEACH_BACK_BLIND_SPOT_CONFIDENCE_THRESHOLD &&
		(inaccurateCount > 0 ||
			(omittedCount > 0 &&
				calibrationGapPct !== null &&
				calibrationGapPct >= TEACH_BACK_OVERCONFIDENCE_GAP_THRESHOLD));

	return {
		evaluatedAt: args.evaluatedAt,
		totalPropositions,
		autonomousCount,
		promptedCount,
		omittedCount,
		inaccurateCount,
		scorePct,
		autonomousPct,
		selfConfidencePct,
		calibrationGapPct,
		isOverconfidentBlindSpot,
		solidPoint: args.solidPoint.trim(),
		mainGap: args.mainGap.trim(),
		summary: args.summary.trim(),
		propositions,
		chains,
		gapNodeIds,
	};
}

/**
 * Converts an evaluated Teach-Back record into Phase 2 (FIRe memory) and
 * Phase 3 (metacognitive calibration / blind spots) observations:
 * - autonomous -> strong autonomous pass (with implicit chain credit)
 * - prompted   -> intermediate assisted pass (still fragile)
 * - omitted    -> miss ("cue"), triggers fragile state & review queue
 * - inaccurate -> miss ("structural"), triggers fragile state & review queue
 * If the learner reported high self-confidence (>= 80%) on omitted/inaccurate
 * propositions, those observations also feed the blind-spot / hypercorrection loop.
 */
export function teachBackToMemoryObservations(record: TeachBackRecord): MemoryObservation[] {
	if (record.status !== "evaluated" || !record.report) return [];
	const at = record.report.evaluatedAt || record.completedAt || record.createdAt;
	const confidence =
		typeof record.selfConfidence === "number" && Number.isFinite(record.selfConfidence)
			? Math.max(0, Math.min(100, Math.round(record.selfConfidence)))
			: undefined;

	const observations: MemoryObservation[] = [];
	const chatId = record.scope.chatId ?? record.id;

	for (const prop of record.report.propositions) {
		if (prop.outcome === "autonomous") {
			observations.push({
				id: `teachback:${record.id}:${prop.nodeId}`,
				chatId,
				source: "teach_back",
				at,
				nodeIds: [prop.nodeId],
				correct: true,
				rung: "R0",
				missClass: null,
			});
		} else if (prop.outcome === "prompted") {
			observations.push({
				id: `teachback:${record.id}:${prop.nodeId}`,
				chatId,
				source: "teach_back",
				at,
				nodeIds: [prop.nodeId],
				correct: true,
				rung: "R2",
				outcome: "solvedWithHints",
				missClass: null,
			});
		} else {
			const isInaccurate = prop.outcome === "inaccurate";
			const omitShowsOverconfidence =
				record.report.calibrationGapPct !== null &&
				record.report.calibrationGapPct >= TEACH_BACK_OVERCONFIDENCE_GAP_THRESHOLD;
			const attachConfidence = confidence !== undefined && (isInaccurate || omitShowsOverconfidence);
			observations.push({
				id: `teachback:${record.id}:${prop.nodeId}`,
				chatId,
				source: "teach_back",
				at,
				nodeIds: [prop.nodeId],
				correct: false,
				rung: "R0",
				...(attachConfidence ? { confidence } : {}),
				missClass: isInaccurate ? "structural" : "cue",
			});
		}
	}

	return observations;
}
