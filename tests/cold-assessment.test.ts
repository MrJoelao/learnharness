import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import {
	assessmentToMemoryObservations,
	buildAssessmentReport,
	buildReviewQueue,
	evaluateAssessmentEligibility,
	evaluateGraphMemory,
	recomputeMemoryRecords,
	selectInterleavedTargets,
	summarizeStudyMetacognition,
	toClientAssessmentView,
	type ColdAssessmentRecord,
	type GraphChain,
	type GraphNode,
	type InterleaveCandidate,
	type MemoryObservation,
} from "../src/core/index.ts";
import { createAssessmentStore } from "../src/store/assessments.ts";

function makeNode(id: string, name: string, statement: string): GraphNode {
	return {
		id,
		name,
		aliases: [],
		statement,
		provenance: [{ chatId: `chat_${id}`, messageId: `msg_${id}` }],
		createdAt: "2026-12-20T00:00:00.000Z",
	};
}

describe("Cold Assessment core logic", () => {
	it("enforces eligibility thresholds with clear explanations", () => {
		const emptyCourse = evaluateAssessmentEligibility({
			scopeKind: "course",
			propositionCount: 0,
			distinctTopicCount: 0,
		});
		assert.equal(emptyCourse.eligible, false);
		assert.ok(emptyCourse.reason?.includes("no covered concepts"));

		const tooSmallCourse = evaluateAssessmentEligibility({
			scopeKind: "course",
			propositionCount: 2,
			distinctTopicCount: 1,
		});
		assert.equal(tooSmallCourse.eligible, false);
		assert.ok(tooSmallCourse.reason?.includes("currently 2 concepts across 1 topic"));

		const readyCourse = evaluateAssessmentEligibility({
			scopeKind: "course",
			propositionCount: 6,
			distinctTopicCount: 3,
		});
		assert.equal(readyCourse.eligible, true);
		assert.deepEqual(readyCourse.suggestedCounts, [5]);
		assert.equal(readyCourse.defaultCount, 5);

		const largeCourse = evaluateAssessmentEligibility({
			scopeKind: "course",
			propositionCount: 12,
			distinctTopicCount: 4,
		});
		assert.equal(largeCourse.eligible, true);
		assert.deepEqual(largeCourse.suggestedCounts, [5, 8]);
		assert.equal(largeCourse.defaultCount, 5);

		const singleNode = evaluateAssessmentEligibility({
			scopeKind: "nodes",
			propositionCount: 1,
			distinctTopicCount: 1,
		});
		assert.equal(singleNode.eligible, false);
		assert.ok(singleNode.reason?.includes("Select at least 2 concepts"));
	});

	it("interleaves targets across distinct topics without consecutive repeats", () => {
		const candidates: InterleaveCandidate[] = [
			{ node: makeNode("n1", "Chain rule", "d/dx f(g(x))"), topicKey: "t1", topicLabel: "Derivatives" },
			{ node: makeNode("n2", "Product rule", "d/dx (fg)"), topicKey: "t1", topicLabel: "Derivatives" },
			{ node: makeNode("n3", "Integration by parts", "int u dv"), topicKey: "t2", topicLabel: "Integrals" },
			{ node: makeNode("n4", "u-substitution", "int f(g(x))g'(x)"), topicKey: "t2", topicLabel: "Integrals" },
			{ node: makeNode("n5", "Ratio test", "lim |a_{n+1}/a_n|"), topicKey: "t3", topicLabel: "Series" },
			{ node: makeNode("n6", "Alternating series", "Leibniz test"), topicKey: "t3", topicLabel: "Series" },
		];

		let seed = 42;
		const rng = () => {
			seed = (seed * 1664525 + 1013904223) % 4294967296;
			return seed / 4294967296;
		};

		const picked = selectInterleavedTargets(candidates, 6, rng);
		assert.equal(picked.length, 6);
		for (let i = 1; i < picked.length; i++) {
			assert.notEqual(
				picked[i]!.topicKey,
				picked[i - 1]!.topicKey,
				`Consecutive questions ${i - 1} and ${i} must not share topicKey`,
			);
		}
		const uniqueTopics = new Set(picked.map((p) => p.topicKey));
		assert.equal(uniqueTopics.size, 3);
	});

	it("strips all spoiler fields while in_progress and reveals them once graded", () => {
		const base: ColdAssessmentRecord = {
			id: "assess_test_1",
			title: "Cold assessment: Calculus",
			status: "in_progress",
			scope: { kind: "course", courseId: "c1", label: "Calculus", nodeIds: ["n1", "n2"] },
			questionCount: 1,
			createdAt: "2026-12-29T10:00:00.000Z",
			startedAt: "2026-12-29T10:00:00.000Z",
			submittedAt: null,
			elapsedSeconds: 45,
			questions: [
				{
					id: "q1",
					index: 0,
					kind: "open",
					prompt: "Evaluate the rate of change of sin(x^2) at x = 2.",
					targetNodeIds: ["n1"],
					revealedTopic: "Lesson 3: Chain Rule",
					revealedPropositions: [{ id: "n1", name: "Chain Rule", statement: "d/dx f(g(x)) = f'(g(x))g'(x)" }],
					solutionOutline: "Apply chain rule: 2x cos(x^2) = 4 cos(4).",
				},
			],
			responses: {},
			report: null,
		};

		const hiddenView = toClientAssessmentView(base);
		assert.equal(hiddenView.questions[0]!.revealedTopic, undefined);
		assert.equal(hiddenView.questions[0]!.revealedPropositions, undefined);
		assert.equal(hiddenView.questions[0]!.targetNodeIds, undefined);
		assert.equal(hiddenView.questions[0]!.solutionOutline, undefined);
		assert.equal(hiddenView.scope.nodeIds, undefined);
		assert.equal(hiddenView.scope.nodeCount, 2);

		const gradedView = toClientAssessmentView({
			...base,
			status: "graded",
			submittedAt: "2026-12-29T10:05:00.000Z",
			report: buildAssessmentReport({
				questions: base.questions,
				responses: {
					q1: {
						questionId: "q1",
						answerText: "4 cos(4)",
						thinking: "Composite function derivative",
						confidence: 90,
						dontKnow: false,
						updatedAt: "2026-12-29T10:04:00.000Z",
					},
				},
				rawGrades: [
					{
						questionId: "q1",
						verdict: "correct",
						explanation: "Correctly applied composite differentiation.",
						correctSolution: "4 cos(4)",
						missClass: null,
					},
				],
				openBlindSpotNodeIds: new Set(),
				gradedAt: "2026-12-29T10:05:10.000Z",
			}),
		});
		assert.equal(gradedView.questions[0]!.revealedTopic, "Lesson 3: Chain Rule");
		assert.deepEqual(gradedView.questions[0]!.targetNodeIds, ["n1"]);
		assert.equal(gradedView.questions[0]!.revealedPropositions?.[0]?.name, "Chain Rule");
		assert.ok(gradedView.report);
	});

	it("builds diagnostic reports and integrates with FIRe memory, review queue, and Study Time metacognition", () => {
		const nodes: GraphNode[] = [
			makeNode("n_prereq", "Derivative Definition", "Limit of difference quotient"),
			makeNode("n_chain", "Chain Rule", "Derivative of composite function"),
			makeNode("n_parts", "Integration by Parts", "Integral of u dv"),
			makeNode("n_series", "Ratio Test", "Convergence of series"),
		];
		const chains: GraphChain[] = [
			{ id: "ch_1", premises: ["n_prereq"], conclusion: "n_chain", provenance: [], createdAt: "2026-12-20T00:00:00.000Z" },
		];

		// Prior open blind spot on n_chain (high confidence error earlier)
		const priorObs: MemoryObservation[] = [
			{
				id: "prior:1",
				chatId: "chat_old",
				source: "teach_quiz",
				at: "2026-12-25T10:00:00.000Z",
				nodeIds: ["n_chain"],
				correct: false,
				confidence: 90,
			},
		];

		const record: ColdAssessmentRecord = {
			id: "assess_diag_1",
			title: "Cold assessment: Calculus",
			status: "graded",
			scope: { kind: "course", courseId: "c1", label: "Calculus", nodeIds: ["n_chain", "n_parts", "n_series"] },
			questionCount: 3,
			createdAt: "2026-12-29T10:00:00.000Z",
			startedAt: "2026-12-29T10:00:00.000Z",
			submittedAt: "2026-12-29T10:10:00.000Z",
			elapsedSeconds: 600,
			questions: [
				{
					id: "q1",
					index: 0,
					kind: "open",
					prompt: "Differentiate exp(3x^2).",
					targetNodeIds: ["n_chain"],
					revealedTopic: "Derivatives",
					revealedPropositions: [{ id: "n_chain", name: "Chain Rule", statement: "Derivative of composite function" }],
					solutionOutline: "6x exp(3x^2)",
				},
				{
					id: "q2",
					index: 1,
					kind: "open",
					prompt: "Integrate x * exp(x) dx.",
					targetNodeIds: ["n_parts"],
					revealedTopic: "Integrals",
					revealedPropositions: [{ id: "n_parts", name: "Integration by Parts", statement: "Integral of u dv" }],
					solutionOutline: "(x - 1) exp(x) + C",
				},
				{
					id: "q3",
					index: 2,
					kind: "open",
					prompt: "Determine convergence of sum n! / 2^n.",
					targetNodeIds: ["n_series"],
					revealedTopic: "Series",
					revealedPropositions: [{ id: "n_series", name: "Ratio Test", statement: "Convergence of series" }],
					solutionOutline: "Diverges by ratio test.",
				},
			],
			responses: {
				q1: { questionId: "q1", answerText: "6x exp(3x^2)", thinking: "Outer times inner derivative", confidence: 70, dontKnow: false, updatedAt: "2026-12-29T10:03:00.000Z" },
				q2: { questionId: "q2", answerText: "x^2/2 * exp(x)", thinking: "Integrated factors separately", confidence: 90, dontKnow: false, updatedAt: "2026-12-29T10:06:00.000Z" },
				q3: { questionId: "q3", answerText: "", thinking: "", confidence: null, dontKnow: true, updatedAt: "2026-12-29T10:09:00.000Z" },
			},
			report: null,
		};

		const report = buildAssessmentReport({
			questions: record.questions,
			responses: record.responses,
			rawGrades: [
				{ questionId: "q1", verdict: "correct", explanation: "Solid cold transfer.", correctSolution: "6x exp(3x^2)", missClass: null },
				{ questionId: "q2", verdict: "incorrect", explanation: "Chose wrong method.", correctSolution: "(x - 1) exp(x) + C", missClass: "discrimination" },
				{ questionId: "q3", verdict: "dont_know", explanation: "Marked I don't know.", correctSolution: "Diverges.", missClass: "cue" },
			],
			openBlindSpotNodeIds: new Set(["n_chain"]),
			gradedAt: "2026-12-29T10:10:05.000Z",
		});

		record.report = report;

		assert.equal(report.correctCount, 1);
		assert.equal(report.incorrectCount, 1);
		assert.equal(report.dontKnowCount, 1);
		assert.equal(report.blindSpotCount, 1); // q2 at 90% confidence
		assert.equal(report.repairedBlindSpotCount, 1); // q1 repaired n_chain
		assert.deepEqual(report.failedNodeIds.sort(), ["n_parts", "n_series"]);
		assert.equal(report.grades[1]!.isBlindSpot, true);
		assert.equal(report.grades[0]!.repairedBlindSpot, true);
		assert.equal(report.grades[2]!.isBlindSpot, false); // dontKnow never opens a blind spot

		// Feed into Phase 2 + Phase 3 memory engine
		const coldObs = assessmentToMemoryObservations(record);
		assert.equal(coldObs.length, 3);
		const allObs = [...priorObs, ...coldObs];
		const nowMs = Date.parse("2026-12-29T10:15:00.000Z");
		const memRecords = recomputeMemoryRecords(allObs, nodes, chains);
		const memViews = evaluateGraphMemory(memRecords, nodes, chains, nowMs);

		// n_chain passed cold -> solid, and FIRe propagated implicit credit to n_prereq!
		assert.equal(memViews["n_chain"]!.state, "solid");
		assert.equal(memViews["n_prereq"]!.state, "solid");
		assert.equal(memViews["n_prereq"]!.lastSignal, "implicit_credit");

		// n_parts failed at 90% confidence -> fragile + hypercorrectionRetest in review queue!
		assert.equal(memViews["n_parts"]!.state, "fragile");
		assert.equal(memViews["n_parts"]!.lastSignal, "high_confidence_error");

		const queue = buildReviewQueue(nodes, chains, memViews);
		const partsItem = queue.batch.find((i) => i.id === "n_parts");
		assert.ok(partsItem);
		assert.equal(partsItem.hypercorrectionRetest, true);

		// Study Time metacognition reflects calibration, autonomy, blind spot opened & repaired!
		const metacog = summarizeStudyMetacognition({
			observations: allObs,
			nodes,
			inRange: () => true,
		});
		assert.equal(metacog.calibration.dontKnowExcludedCount, 1);
		assert.equal(metacog.autonomy.autonomousCount, 1);
		const chainBlindSpot = metacog.blindSpots.items.find((b) => b.nodeId === "n_chain");
		const partsBlindSpot = metacog.blindSpots.items.find((b) => b.nodeId === "n_parts");
		assert.equal(chainBlindSpot?.status, "repaired");
		assert.equal(partsBlindSpot?.status, "open");
	});

	it("treats partial cold-assessment verdicts as assisted_pass without false blind spots or premise-failure cascade", () => {
		const nodes: GraphNode[] = [
			makeNode("n_base", "Base Theorem", "Core theorem"),
			makeNode("n_dep", "Derived Corollary", "Follows from Base Theorem"),
		];
		const chains: GraphChain[] = [
			{ id: "ch_dep", premises: ["n_base"], conclusion: "n_dep", provenance: [], createdAt: "2026-12-20T00:00:00.000Z" },
		];
		const record: ColdAssessmentRecord = {
			id: "assess_partial_1",
			title: "Cold assessment: Partial",
			status: "graded",
			scope: { kind: "cluster", clusterId: "cl1", label: "Cluster", nodeIds: ["n_base", "n_dep"] },
			questionCount: 1,
			createdAt: "2026-12-29T10:00:00.000Z",
			startedAt: "2026-12-29T10:00:00.000Z",
			submittedAt: "2026-12-29T10:05:00.000Z",
			elapsedSeconds: 300,
			questions: [
				{
					id: "q1",
					index: 0,
					kind: "open",
					prompt: "Apply the theorem.",
					targetNodeIds: ["n_base"],
					revealedTopic: "Topic",
					revealedPropositions: [{ id: "n_base", name: "Base Theorem", statement: "Core theorem" }],
					solutionOutline: "Full steps.",
				},
			],
			responses: {
				q1: { questionId: "q1", answerText: "Right method, minor slip", thinking: "Used Base Theorem", confidence: 85, dontKnow: false, updatedAt: "2026-12-29T10:04:00.000Z" },
			},
			report: null,
		};

		const report = buildAssessmentReport({
			questions: record.questions,
			responses: record.responses,
			rawGrades: [
				{ questionId: "q1", verdict: "partial", explanation: "Right method, minor algebraic gap.", correctSolution: "Full steps.", missClass: "execution" },
			],
			openBlindSpotNodeIds: new Set(),
			gradedAt: "2026-12-29T10:05:05.000Z",
		});
		record.report = report;

		assert.equal(report.partialCount, 1);
		assert.equal(report.blindSpotCount, 0);
		assert.equal(report.avgConfidencePct, null);
		assert.equal(report.calibrationGapPct, null);
		assert.equal(report.grades[0]!.isBlindSpot, false);
		assert.deepEqual(report.failedNodeIds, ["n_base"]);

		const obs = assessmentToMemoryObservations(record);
		assert.equal(obs.length, 1);
		assert.equal(obs[0]?.correct, true);
		assert.equal(obs[0]?.rung, "R2");
		assert.equal(obs[0]?.confidence, undefined);

		const memRecords = recomputeMemoryRecords(obs, nodes, chains);
		const memViews = evaluateGraphMemory(memRecords, nodes, chains, Date.parse("2026-12-29T10:10:00.000Z"));
		assert.equal(memViews["n_base"]?.lastSignal, "assisted_pass");
		assert.equal(memViews["n_base"]?.state, "solid");
		assert.equal(memViews["n_dep"]?.state, "unverified");

		const metacog = summarizeStudyMetacognition({ observations: obs, nodes, inRange: () => true });
		assert.equal(metacog.autonomy.guidedCount, 1);
		assert.equal(metacog.blindSpots.openCount, 0);
	});

	it("treats a correct cold answer at low confidence (<50%) as fragile without implicit FIRe credit", () => {
		const nodes: GraphNode[] = [
			makeNode("n_base", "Base Theorem", "Core theorem"),
			makeNode("n_dep", "Derived Rule", "Follows from Base Theorem"),
		];
		const chains: GraphChain[] = [
			{ id: "ch1", premises: ["n_base"], conclusion: "n_dep", provenance: [], createdAt: "2026-12-20T00:00:00.000Z" },
		];

		const record: ColdAssessmentRecord = {
			id: "assess_low_conf",
			title: "Cold assessment: Calculus",
			status: "graded",
			scope: { kind: "course", courseId: "course-1", label: "Calculus", nodeIds: ["n_base", "n_dep"] },
			questionCount: 1,
			createdAt: "2026-12-29T10:00:00.000Z",
			startedAt: "2026-12-29T10:00:00.000Z",
			submittedAt: "2026-12-29T10:05:00.000Z",
			elapsedSeconds: 300,
			questions: [
				{
					id: "q1",
					index: 0,
					kind: "open",
					prompt: "Apply the derived rule.",
					targetNodeIds: ["n_dep"],
					revealedTopic: "Topic",
					revealedPropositions: [{ id: "n_dep", name: "Derived Rule", statement: "Follows from Base Theorem" }],
					solutionOutline: "Full steps.",
				},
			],
			responses: {
				q1: { questionId: "q1", answerText: "Lucky guess", thinking: "Not really sure", confidence: 35, dontKnow: false, updatedAt: "2026-12-29T10:04:00.000Z" },
			},
			report: null,
		};

		record.report = buildAssessmentReport({
			questions: record.questions,
			responses: record.responses,
			rawGrades: [
				{ questionId: "q1", verdict: "correct", explanation: "Answer is right.", correctSolution: "Full steps.", missClass: null },
			],
			openBlindSpotNodeIds: new Set(),
			gradedAt: "2026-12-29T10:05:05.000Z",
		});

		const obs = assessmentToMemoryObservations(record);
		const memRecords = recomputeMemoryRecords(obs, nodes, chains);
		const memViews = evaluateGraphMemory(memRecords, nodes, chains, Date.parse("2026-12-29T10:10:00.000Z"));
		assert.equal(memViews["n_dep"]?.lastSignal, "low_confidence");
		assert.equal(memViews["n_dep"]?.state, "fragile");
		assert.equal(memViews["n_base"]?.state, "unverified");
	});

	it("persists and reloads graded assessments read-only via assessmentStore", () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-assess-store-"));
		try {
			const store = createAssessmentStore(tmpDir);
			const rec: ColdAssessmentRecord = {
				id: "assess_store_1",
				title: "Cold assessment: Algebra",
				status: "graded",
				scope: { kind: "cluster", clusterId: "cl1", label: "Algebra", nodeIds: ["n1"] },
				questionCount: 1,
				createdAt: "2026-12-29T12:00:00.000Z",
				startedAt: "2026-12-29T12:00:00.000Z",
				submittedAt: "2026-12-29T12:05:00.000Z",
				elapsedSeconds: 300,
				questions: [
					{
						id: "q1",
						index: 0,
						kind: "open",
						prompt: "Solve x^2 - 5x + 6 = 0.",
						targetNodeIds: ["n1"],
						revealedTopic: "Quadratics",
						revealedPropositions: [{ id: "n1", name: "Factoring", statement: "(x-2)(x-3)=0" }],
						solutionOutline: "x = 2 or x = 3",
					},
				],
				responses: {
					q1: { questionId: "q1", answerText: "2 and 3", thinking: "Factored", confidence: 90, dontKnow: false, updatedAt: "2026-12-29T12:04:00.000Z" },
				},
				report: {
					gradedAt: "2026-12-29T12:05:05.000Z",
					totalQuestions: 1,
					correctCount: 1,
					partialCount: 0,
					incorrectCount: 0,
					dontKnowCount: 0,
					accuracyPct: 100,
					avgConfidencePct: 90,
					calibrationGapPct: -10,
					dominantMissClass: null,
					dominantPatternSummary: "Clean cold transfer across every question in this block.",
					blindSpotCount: 0,
					repairedBlindSpotCount: 0,
					failedNodeIds: [],
					grades: [
						{
							questionId: "q1",
							verdict: "correct",
							score: 1,
							explanation: "Correct.",
							correctSolution: "x = 2 or x = 3",
							missClass: null,
							isBlindSpot: false,
							repairedBlindSpot: false,
						},
					],
				},
			};

			store.save(rec);
			const loaded = store.get("assess_store_1");
			assert.deepEqual(loaded, rec);
			const list = store.list();
			assert.equal(list.length, 1);
			assert.equal(list[0]!.correctCount, 1);
			assert.equal(store.delete("assess_store_1"), true);
			assert.equal(store.get("assess_store_1"), null);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
