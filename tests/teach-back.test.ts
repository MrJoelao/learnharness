import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import type {
	GraphChain,
	GraphNode,
	TeachBackRecord,
} from "../src/core/index.ts";
import {
	buildReviewQueue,
	buildTeachBackPrompt,
	buildTeachBackReport,
	evaluateGraphMemory,
	evaluateTeachBackEligibility,
	recomputeMemoryRecords,
	summarizeStudyMetacognition,
	TEACH_BACK_MAX_PROBING_TURNS,
	teachBackToMemoryObservations,
	toClientTeachBackView,
} from "../src/core/index.ts";
import { createTeachBackStore } from "../src/store/teach-backs.ts";

function makeNode(id: string, name: string, statement: string): GraphNode {
	return {
		id,
		name,
		aliases: [],
		statement,
		provenance: [{ chatId: "chat_1", messageId: "m1" }],
		createdAt: "2026-12-29T09:00:00.000Z",
	};
}

function makeChain(id: string, premises: string[], conclusion: string): GraphChain {
	return {
		id,
		premises,
		conclusion,
		provenance: [{ chatId: "chat_1", messageId: "m1" }],
		createdAt: "2026-12-29T09:00:00.000Z",
	};
}

function makeRecord(overrides: Partial<TeachBackRecord> = {}): TeachBackRecord {
	return {
		id: "tb_test_1",
		title: "Teach-back: Bayes Theorem",
		status: "free_recall",
		scope: {
			kind: "lesson",
			chatId: "chat_1",
			label: "Bayes Theorem",
			nodeIds: ["n1", "n2", "n3", "n4"],
		},
		prompt: buildTeachBackPrompt("Bayes Theorem"),
		maxProbingTurns: TEACH_BACK_MAX_PROBING_TURNS,
		createdAt: "2026-12-29T10:00:00.000Z",
		startedAt: "2026-12-29T10:00:00.000Z",
		completedAt: null,
		elapsedSeconds: 180,
		targetPropositions: [
			{ id: "n1", name: "Prior probability", statement: "Initial belief P(H) before observing evidence." },
			{ id: "n2", name: "Likelihood", statement: "Probability P(E|H) of observing evidence under hypothesis H." },
			{ id: "n3", name: "Marginal evidence", statement: "Normalizing factor P(E) across all hypotheses." },
			{ id: "n4", name: "Posterior update", statement: "P(H|E) = P(E|H) P(H) / P(E)." },
		],
		targetChains: [
			{
				id: "arg_1",
				premiseIds: ["n1", "n2"],
				premiseNames: ["Prior probability", "Likelihood"],
				conclusionId: "n4",
				conclusionName: "Posterior update",
				relation: "implies",
			},
		],
		monologue: "You start from a prior belief and update it using how likely the evidence is.",
		probingTurns: [],
		selfConfidence: null,
		report: null,
		...overrides,
	};
}

describe("Teach-Back eligibility guardrails", () => {
	it("rejects empty lesson, course, cluster, and node scopes with clear reasons", () => {
		const lesson = evaluateTeachBackEligibility({ scopeKind: "lesson", propositionCount: 0, chainCount: 0 });
		assert.equal(lesson.eligible, false);
		assert.ok(lesson.reason?.includes("knowledge graph"));

		const course = evaluateTeachBackEligibility({ scopeKind: "course", propositionCount: 0, chainCount: 0 });
		assert.equal(course.eligible, false);
		assert.ok(course.reason?.includes("Complete at least one lesson"));

		const cluster = evaluateTeachBackEligibility({ scopeKind: "cluster", propositionCount: 0, chainCount: 0 });
		assert.equal(cluster.eligible, false);

		const nodes = evaluateTeachBackEligibility({ scopeKind: "nodes", propositionCount: 0, chainCount: 0 });
		assert.equal(nodes.eligible, false);
	});

	it("allows starting once at least 1 proposition exists", () => {
		const res = evaluateTeachBackEligibility({ scopeKind: "lesson", propositionCount: 2, chainCount: 1 });
		assert.equal(res.eligible, true);
		assert.equal(res.reason, undefined);
	});
});

describe("Teach-Back zero-spoiler client projection", () => {
	it("strips nodeIds, targetPropositions, targetChains, and report while closed-book", () => {
		for (const status of ["free_recall", "probing", "ready_to_evaluate", "evaluating"] as const) {
			const record = makeRecord({ status });
			const view = toClientTeachBackView(record);
			assert.equal(view.scope.nodeIds, undefined);
			assert.equal(view.report, null);
			assert.equal("targetPropositions" in view, false);
			assert.equal("targetChains" in view, false);
			assert.equal(view.scope.label, "Bayes Theorem");
		}
	});

	it("reveals nodeIds and report once status is evaluated", () => {
		const report = buildTeachBackReport({
			targetPropositions: makeRecord().targetPropositions,
			targetChains: makeRecord().targetChains,
			rawPropositions: [
				{ nodeId: "n1", outcome: "autonomous", evidence: "Explained clearly in monologue." },
				{ nodeId: "n2", outcome: "prompted", evidence: "Clarified after probing." },
				{ nodeId: "n3", outcome: "omitted", evidence: "Never mentioned." },
				{
					nodeId: "n4",
					outcome: "inaccurate",
					evidence: "Inverted P(H|E) and P(E|H).",
					learnerSaid: "Posterior equals P(E|H) without normalizing.",
					whatActuallyHolds: "Posterior divides P(E|H) P(H) by P(E).",
				},
			],
			rawChains: [
				{
					chainId: "arg_1",
					status: "broken",
					breakPoint: "Dropped the normalizing factor when moving to posterior.",
					note: "Prior and likelihood were mentioned, but the update step broke.",
				},
			],
			solidPoint: "Clear intuition for priors.",
			mainGap: "Normalizing by marginal evidence P(E).",
			summary: "You have a solid grasp of priors, but missed normalization and inverted the update step.",
			selfConfidence: 85,
			evaluatedAt: "2026-12-29T10:04:00.000Z",
		});

		const evaluated = makeRecord({
			status: "evaluated",
			completedAt: "2026-12-29T10:04:00.000Z",
			selfConfidence: 85,
			report,
		});

		const view = toClientTeachBackView(evaluated);
		assert.deepEqual(view.scope.nodeIds, ["n1", "n2", "n3", "n4"]);
		assert.ok(view.report);
		assert.equal(view.report.autonomousCount, 1);
		assert.equal(view.report.promptedCount, 1);
		assert.equal(view.report.omittedCount, 1);
		assert.equal(view.report.inaccurateCount, 1);
		assert.deepEqual(view.report.gapNodeIds, ["n3", "n4"]);
		assert.equal(view.report.scorePct, 38);
		assert.equal(view.report.isOverconfidentBlindSpot, true);
	});
});

describe("Teach-Back integration with Phase 2 FIRe memory & Phase 3 metacognition", () => {
	it("updates memory states, propagates implicit credit, queues gaps in Review today, and flags high-confidence blind spots", () => {
		const nodes: GraphNode[] = [
			makeNode("n_base", "Base Premise", "Foundational premise."),
			makeNode("n_auto", "Autonomous Concept", "Concluded from base premise."),
			makeNode("n_prompt", "Prompted Concept", "Recalled only after probing."),
			makeNode("n_omit", "Omitted Concept", "Missed entirely."),
			makeNode("n_wrong", "Inaccurate Concept", "Misconception."),
		];
		const chains: GraphChain[] = [
			makeChain("arg_credit", ["n_base"], "n_auto"),
		];

		const report = buildTeachBackReport({
			targetPropositions: nodes.slice(1).map((n) => ({ id: n.id, name: n.name, statement: n.statement })),
			targetChains: [],
			rawPropositions: [
				{ nodeId: "n_auto", outcome: "autonomous", evidence: "Explained unprompted." },
				{ nodeId: "n_prompt", outcome: "prompted", evidence: "Surfaced after follow-up." },
				{ nodeId: "n_omit", outcome: "omitted", evidence: "Not mentioned." },
				{
					nodeId: "n_wrong",
					outcome: "inaccurate",
					evidence: "Stated inverse relationship.",
					learnerSaid: "Inverse claim.",
					whatActuallyHolds: "Direct claim.",
				},
			],
			rawChains: [],
			solidPoint: "Autonomous Concept was crisp.",
			mainGap: "Inaccurate Concept was inverted.",
			summary: "Strong on Autonomous Concept; needs work on omitted and inaccurate concepts.",
			selfConfidence: 90,
			evaluatedAt: "2026-12-29T12:00:00.000Z",
		});

		const record = makeRecord({
			status: "evaluated",
			completedAt: "2026-12-29T12:00:00.000Z",
			selfConfidence: 90,
			targetPropositions: nodes.slice(1).map((n) => ({ id: n.id, name: n.name, statement: n.statement })),
			targetChains: [],
			report,
		});

		const obs = teachBackToMemoryObservations(record);
		assert.equal(obs.length, 4);
		assert.ok(obs.every((o) => o.source === "teach_back"));

		const records = recomputeMemoryRecords(obs, nodes, chains);
		const mem = evaluateGraphMemory(records, nodes, chains, Date.parse("2026-12-29T12:05:00.000Z"));

		// Autonomous pass -> solid + strong stability + implicit credit to prerequisite n_base
		assert.equal(mem.n_auto?.state, "solid");
		assert.ok((records.get("n_base")?.implicitReviews ?? 0) >= 1, "expected implicit FIRe credit on premise");

		// Prompted pass -> intermediate stability (weaker than autonomous)
		assert.ok(
			(records.get("n_prompt")?.stabilityDays ?? 0) < (records.get("n_auto")?.stabilityDays ?? 0),
			"prompted recall should give weaker stability than autonomous recall",
		);

		// Omitted & inaccurate -> fragile and immediately in Review today queue
		assert.equal(mem.n_omit?.state, "fragile");
		assert.equal(mem.n_wrong?.state, "fragile");
		const queue = buildReviewQueue(nodes, chains, mem, { maxItems: 10 });
		const dueIds = new Set(queue.batch.map((item) => item.id));
		assert.ok(dueIds.has("n_omit"));
		assert.ok(dueIds.has("n_wrong"));

		// High self-confidence (90%) with omitted/inaccurate nodes -> blind spots in metacognitive radar,
		// while session-level confidence does not inflate per-check calibration buckets.
		const metacog = summarizeStudyMetacognition({
			observations: obs,
			nodes,
			inRange: () => true,
		});
		assert.equal(metacog.blindSpots.openCount, 2);
		assert.deepEqual(metacog.blindSpots.items.map((b) => b.nodeId).sort(), ["n_omit", "n_wrong"]);
		assert.equal(metacog.calibration.sampleCount, 0);
	});

	it("does not flag minor omissions as high-confidence blind spots when session calibration is accurate", () => {
		const nodes: GraphNode[] = [
			makeNode("n1", "Concept 1", "First concept."),
			makeNode("n2", "Concept 2", "Second concept."),
			makeNode("n3", "Concept 3", "Third concept."),
			makeNode("n4", "Concept 4", "Fourth concept."),
			makeNode("n5", "Concept 5", "Minor omitted detail."),
		];
		const targetPropositions = nodes.map((n) => ({ id: n.id, name: n.name, statement: n.statement }));
		const report = buildTeachBackReport({
			targetPropositions,
			targetChains: [],
			rawPropositions: [
				{ nodeId: "n1", outcome: "autonomous", evidence: "Explained clearly." },
				{ nodeId: "n2", outcome: "autonomous", evidence: "Explained clearly." },
				{ nodeId: "n3", outcome: "autonomous", evidence: "Explained clearly." },
				{ nodeId: "n4", outcome: "autonomous", evidence: "Explained clearly." },
				{ nodeId: "n5", outcome: "omitted", evidence: "Not mentioned." },
			],
			rawChains: [],
			solidPoint: "Core concepts explained autonomously.",
			mainGap: "Concept 5 was omitted.",
			summary: "Strong explanation overall with one minor omission.",
			selfConfidence: 85,
			evaluatedAt: "2026-12-29T12:00:00.000Z",
		});

		assert.equal(report.scorePct, 80);
		assert.equal(report.calibrationGapPct, 5);
		assert.equal(report.isOverconfidentBlindSpot, false);

		const record = makeRecord({
			status: "evaluated",
			completedAt: "2026-12-29T12:00:00.000Z",
			selfConfidence: 85,
			targetPropositions,
			targetChains: [],
			report,
		});

		const obs = teachBackToMemoryObservations(record);
		const records = recomputeMemoryRecords(obs, nodes, []);
		const mem = evaluateGraphMemory(records, nodes, [], Date.parse("2026-12-29T12:05:00.000Z"));
		assert.equal(mem.n5?.state, "fragile");
		assert.equal(mem.n5?.lastSignal, "failed");

		const metacog = summarizeStudyMetacognition({ observations: obs, nodes, inRange: () => true });
		assert.equal(metacog.blindSpots.openCount, 0);
	});
});

describe("Teach-Back file store persistence", () => {
	it("saves, reads, lists, and deletes teach-back records atomically", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-teach-back-test-"));
		try {
			const store = createTeachBackStore(dir);
			const rec = makeRecord({ id: "tb_persist_1" });
			store.save(rec);

			const loaded = store.get("tb_persist_1");
			assert.ok(loaded);
			assert.equal(loaded.title, rec.title);
			assert.equal(store.list().length, 1);

			assert.equal(store.delete("tb_persist_1"), true);
			assert.equal(store.get("tb_persist_1"), null);
			assert.equal(store.list().length, 0);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
