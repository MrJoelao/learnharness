import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import type { ChatRecord, GraphChain, GraphNode, MemoryObservation } from "../src/core/contracts.ts";
import {
	buildReviewQueue,
	classifyObservationSignal,
	DEFAULT_REVIEW_BATCH_SIZE,
	evaluateGraphMemory,
	extractChatMemoryObservations,
	MIN_CALIBRATION_SAMPLES,
	recomputeMemoryRecords,
	summarizeStudyMetacognition,
} from "../src/core/memory.ts";
import { newGraphContextMessage } from "../src/core/native-messages.ts";
import { createStudyRangeMatcher } from "../src/core/study-time.ts";
import { createMemoryStore } from "../src/store/memory.ts";

const BASE_TIME = Date.parse("2026-10-01T12:00:00.000Z");
const DAY_MS = 86_400_000;
const isoAt = (daysOffset: number) => new Date(BASE_TIME + daysOffset * DAY_MS).toISOString();

function makeNode(id: string, name: string, provenance: GraphNode["provenance"] = [{ chatId: "src_notes", messageId: "" }]): GraphNode {
	return {
		id,
		name,
		statement: `${name} statement`,
		aliases: [],
		createdAt: isoAt(0),
		provenance,
	};
}

function makeChain(id: string, premises: string[], conclusion: string): GraphChain {
	return {
		id,
		premises,
		conclusion,
		provenance: [{ chatId: "chat_1", messageId: "" }],
		createdAt: isoAt(0),
	};
}

describe("implicit learner memory & FIRe review engine", () => {
	it("keeps imported/untested nodes as unverified and out of the review queue", () => {
		const nodes = [
			makeNode("n_pdf1", "Imported Definition", [{ chatId: "src_pdf_1", messageId: "" }]),
			makeNode("n_pdf2", "Imported Theorem", [{ chatId: "src_pdf_1", messageId: "" }]),
		];
		const chains = [makeChain("arg_1", ["n_pdf1"], "n_pdf2")];

		const records = recomputeMemoryRecords([], nodes, chains);
		const memory = evaluateGraphMemory(records, nodes, chains, BASE_TIME);

		assert.equal(memory.n_pdf1?.state, "unverified");
		assert.equal(memory.n_pdf1?.retrievability, null);
		assert.equal(memory.n_pdf2?.state, "unverified");

		const queue = buildReviewQueue(nodes, chains, memory);
		assert.equal(queue.totalDue, 0);
		assert.deepEqual(queue.batch, []);
	});

	it("consolidates derived nodes on autonomous success and credits premises via FIRe", () => {
		const nodes = [
			makeNode("n_base", "Base Axiom"),
			makeNode("n_mid", "Intermediate Lemma"),
			makeNode("n_top", "Derived Theorem"),
		];
		const chains = [
			makeChain("arg_1", ["n_base"], "n_mid"),
			makeChain("arg_2", ["n_mid"], "n_top"),
		];

		// Base was verified 4 days ago and has decayed into "decaying"
		const oldBasePass: MemoryObservation = {
			id: "chat_1:call_base",
			chatId: "chat_1",
			source: "teach_quiz",
			at: isoAt(0),
			nodeIds: ["n_base"],
			correct: true,
			confidence: 70,
		};
		const beforeCredit = evaluateGraphMemory(
			recomputeMemoryRecords([oldBasePass], nodes, chains),
			nodes,
			chains,
			BASE_TIME + 4 * DAY_MS,
		);
		assert.equal(beforeCredit.n_base?.state, "decaying");

		// Now the learner autonomously solves the derived theorem on day 4 (no hints)
		const topPass: MemoryObservation = {
			id: "chat_2:call_top",
			chatId: "chat_2",
			source: "practice_conclude",
			at: isoAt(4),
			nodeIds: ["n_top"],
			correct: true,
			outcome: "solved",
			rung: "R0",
			missClass: null,
			retest: false,
		};
		const afterCredit = evaluateGraphMemory(
			recomputeMemoryRecords([oldBasePass, topPass], nodes, chains),
			nodes,
			chains,
			BASE_TIME + 4 * DAY_MS,
		);
		assert.equal(afterCredit.n_top?.state, "solid");
		assert.equal(afterCredit.n_mid?.state, "solid");
		assert.equal(afterCredit.n_base?.state, "solid");

		const queue = buildReviewQueue(nodes, chains, afterCredit);
		assert.equal(queue.totalDue, 0);
	});

	it("marks heavy-hint and low-confidence passes as fragile without positive FIRe credit", () => {
		const nodes = [makeNode("n_pre", "Premise"), makeNode("n_con", "Conclusion")];
		const chains = [makeChain("arg_1", ["n_pre"], "n_con")];

		const heavyHintObs: MemoryObservation = {
			id: "chat_p:c1",
			chatId: "chat_p",
			source: "practice_conclude",
			at: isoAt(0),
			nodeIds: ["n_con"],
			correct: true,
			outcome: "solvedWithHints",
			rung: "R4",
			missClass: "cue",
			retest: true,
		};
		const memHeavy = evaluateGraphMemory(
			recomputeMemoryRecords([heavyHintObs], nodes, chains),
			nodes,
			chains,
			BASE_TIME,
		);
		assert.equal(memHeavy.n_con?.state, "fragile");
		assert.equal(memHeavy.n_con?.lastSignal, "heavy_hints");
		assert.equal(memHeavy.n_pre?.state, "unverified");

		const lowConfObs: MemoryObservation = {
			id: "chat_t:q1",
			chatId: "chat_t",
			source: "teach_quiz",
			at: isoAt(0),
			nodeIds: ["n_con"],
			correct: true,
			confidence: 30,
		};
		const memLowConf = evaluateGraphMemory(
			recomputeMemoryRecords([lowConfObs], nodes, chains),
			nodes,
			chains,
			BASE_TIME,
		);
		assert.equal(memLowConf.n_con?.state, "fragile");
		assert.equal(memLowConf.n_con?.lastSignal, "low_confidence");
		assert.equal(memLowConf.n_pre?.state, "unverified");
	});

	it("propagates risk from a failed premise to dependent conclusions and prioritizes high-confidence errors", () => {
		const nodes = [
			makeNode("n_pre", "Core Premise"),
			makeNode("n_dep", "Dependent Rule"),
			makeNode("n_other", "Unrelated Concept"),
		];
		const chains = [makeChain("arg_1", ["n_pre"], "n_dep")];

		const initialPasses: MemoryObservation[] = [
			{ id: "c:1", chatId: "c", source: "teach_quiz", at: isoAt(0), nodeIds: ["n_dep"], correct: true, confidence: 70 },
			{ id: "c:2", chatId: "c", source: "teach_quiz", at: isoAt(0), nodeIds: ["n_other"], correct: false, confidence: 30 },
			{ id: "c:3", chatId: "c", source: "teach_quiz", at: isoAt(1), nodeIds: ["n_pre"], correct: false, confidence: 90 },
		];

		const memory = evaluateGraphMemory(
			recomputeMemoryRecords(initialPasses, nodes, chains),
			nodes,
			chains,
			BASE_TIME + 1 * DAY_MS,
		);

		assert.equal(memory.n_pre?.state, "fragile");
		assert.equal(memory.n_pre?.lastSignal, "high_confidence_error");
		assert.equal(memory.n_dep?.state, "fragile");
		assert.deepEqual(memory.n_dep?.destabilizedBy, ["n_pre"]);

		const queue = buildReviewQueue(nodes, chains, memory);
		assert.equal(queue.totalDue, 3);
		// High-confidence failed prerequisite must rank #1
		assert.equal(queue.batch[0]?.id, "n_pre");
		assert.equal(queue.batch[0]?.isPrerequisite, true);
	});

	it("decays solid nodes over time, caps the review batch (anti-tsunami), and closes the loop on pass", () => {
		const nodes = Array.from({ length: 12 }, (_, i) => makeNode(`n_${i}`, `Concept ${i}`));
		const chains: GraphChain[] = [];
		const initialPasses: MemoryObservation[] = nodes.map((n, i) => ({
			id: `c:pass_${i}`,
			chatId: "c",
			source: "teach_quiz",
			at: isoAt(0),
			nodeIds: [n.id],
			correct: true,
			confidence: 70,
		}));

		// Immediately after passing: all solid, queue empty
		const day0 = evaluateGraphMemory(recomputeMemoryRecords(initialPasses, nodes, chains), nodes, chains, BASE_TIME);
		assert.equal(buildReviewQueue(nodes, chains, day0).totalDue, 0);

		// 10 days later: all 12 decayed, but batch is capped at DEFAULT_REVIEW_BATCH_SIZE (6)
		const day10 = evaluateGraphMemory(
			recomputeMemoryRecords(initialPasses, nodes, chains),
			nodes,
			chains,
			BASE_TIME + 10 * DAY_MS,
		);
		const queue = buildReviewQueue(nodes, chains, day10);
		assert.equal(queue.totalDue, 12);
		assert.equal(queue.decayingCount, 12);
		assert.equal(queue.batch.length, DEFAULT_REVIEW_BATCH_SIZE);

		// Completing practice autonomously on the batch returns those 6 nodes to solid
		const reviewPasses: MemoryObservation[] = queue.batch.map((item, idx) => ({
			id: `p:rev_${idx}`,
			chatId: "p",
			source: "practice_conclude",
			at: isoAt(10),
			nodeIds: [item.id],
			correct: true,
			outcome: "solved",
			rung: null,
			missClass: null,
			retest: false,
		}));
		const afterReview = evaluateGraphMemory(
			recomputeMemoryRecords([...initialPasses, ...reviewPasses], nodes, chains),
			nodes,
			chains,
			BASE_TIME + 10 * DAY_MS,
		);
		for (const item of queue.batch) {
			assert.equal(afterReview[item.id]?.state, "solid");
		}
		assert.equal(buildReviewQueue(nodes, chains, afterReview).totalDue, 6);
	});

	it("extracts Teach checks and Practice concludes from ChatRecord and binds retroactively after extraction", () => {
		const teachChat = {
			id: "chat_teach",
			updatedAt: isoAt(0),
			messages: [
				{
					id: "m_teacher_1",
					role: "assistant",
					content: [
						{ type: "text", text: "Here is the core law." },
						{ type: "toolCall", id: "tc_quiz", name: "quiz", arguments: { question: "Q1" } },
					],
					stopReason: "toolUse",
					timestamp: BASE_TIME,
				},
				{
					id: "m_ans_1",
					role: "toolResult",
					toolCallId: "tc_quiz",
					toolName: "quiz",
					content: [{ type: "text", text: "ok" }],
					details: {
						kind: "quiz",
						questionText: "Q1",
						dontKnow: false,
						answers: [],
						correct: true,
						confidence: 90,
						answeredAt: isoAt(0),
					},
					isError: false,
					timestamp: BASE_TIME + 1000,
				},
				{
					id: "m_teacher_2",
					role: "assistant",
					content: [
						{ type: "text", text: "Now explain it." },
						{ type: "toolCall", id: "tc_explain", name: "explain", arguments: { question: "Explain" } },
					],
					stopReason: "toolUse",
					timestamp: BASE_TIME + 2000,
				},
				{
					id: "m_ans_2",
					role: "toolResult",
					toolCallId: "tc_explain",
					toolName: "explain",
					content: [{ type: "text", text: "ok" }],
					details: {
						kind: "explain",
						questionText: "Explain",
						dontKnow: true,
						answers: [],
						answeredAt: isoAt(0),
					},
					isError: false,
					timestamp: BASE_TIME + 3000,
				},
			],
		} as unknown as ChatRecord;

		// Before graph extraction: observations carry anchorMessageIds, nodeIds is empty
		const preExtractionObs = extractChatMemoryObservations(teachChat, []);
		assert.equal(preExtractionObs.length, 2);
		assert.deepEqual(preExtractionObs[0]?.nodeIds, []);
		assert.ok(preExtractionObs[0]?.anchorMessageIds?.includes("m_teacher_1"));

		// After graph extraction stamps provenance with messageId, recompute binds them automatically!
		const extractedNodes = [
			makeNode("n_law", "Core Law", [{ chatId: "chat_teach", messageId: "m_teacher_1" }]),
			makeNode("n_exp", "Explanation", [{ chatId: "chat_teach", messageId: "m_teacher_2" }]),
		];
		const memory = evaluateGraphMemory(
			recomputeMemoryRecords(preExtractionObs, extractedNodes, []),
			extractedNodes,
			[],
			BASE_TIME + 5000,
		);
		assert.equal(memory.n_law?.state, "solid");
		assert.equal(memory.n_exp?.state, "fragile");
	});

	it("persists and clears observations in an isolated MemoryStore without touching graph files", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-memory-test-"));
		try {
			const file = path.join(dir, "memory", "observations.json");
			const store = createMemoryStore(file);
			assert.deepEqual(store.readObservations(), []);

			const obs: MemoryObservation = {
				id: "chat_1:tc_1",
				chatId: "chat_1",
				source: "practice_conclude",
				at: isoAt(0),
				nodeIds: ["n_1"],
				correct: true,
				outcome: "solved",
				rung: "R1",
				missClass: null,
				retest: false,
			};
			assert.equal(store.upsertObservations([obs]), true);
			// Idempotent second upsert reports no change
			assert.equal(store.upsertObservations([obs]), false);
			assert.equal(store.readObservations().length, 1);

			store.clear();
			assert.deepEqual(store.readObservations(), []);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("Phase 3: metacognitive radar & hypercorrection loop", () => {
	it("computes calibration buckets, excludes dontKnow from overconfidence, and handles insufficient data", () => {
		const nodes = [makeNode("n_1", "Concept 1")];
		const inRange = () => true;

		// Insufficient data (< MIN_CALIBRATION_SAMPLES)
		const fewObs: MemoryObservation[] = [
			{ id: "c:1", chatId: "c", source: "teach_quiz", at: isoAt(0), nodeIds: ["n_1"], correct: true, confidence: 90 },
			{ id: "c:2", chatId: "c", source: "teach_quiz", at: isoAt(0), nodeIds: ["n_1"], correct: false, dontKnow: true, confidence: 95 },
		];
		assert.equal(classifyObservationSignal(fewObs[1]!), "failed", "dontKnow is never classified as high_confidence_error");
		const lowMeta = summarizeStudyMetacognition({ observations: fewObs, nodes, inRange });
		assert.equal(lowMeta.calibration.verdict, "insufficient_data");
		assert.equal(lowMeta.calibration.sampleCount, 1);
		assert.equal(lowMeta.calibration.dontKnowExcludedCount, 1);
		assert.ok(lowMeta.calibration.summaryText.includes(`${MIN_CALIBRATION_SAMPLES - 1} more`));

		// Overconfident learner (rates 90% sure, gets 50% right) + 2 dontKnow excluded
		const overObs: MemoryObservation[] = [
			{ id: "o:1", chatId: "c", source: "teach_quiz", at: isoAt(0), nodeIds: ["n_1"], correct: true, confidence: 90 },
			{ id: "o:2", chatId: "c", source: "teach_quiz", at: isoAt(0), nodeIds: ["n_1"], correct: true, confidence: 90 },
			{ id: "o:3", chatId: "c", source: "teach_quiz", at: isoAt(0), nodeIds: ["n_1"], correct: false, confidence: 90 },
			{ id: "o:4", chatId: "c", source: "teach_quiz", at: isoAt(0), nodeIds: ["n_1"], correct: false, confidence: 90 },
			{ id: "o:5", chatId: "c", source: "teach_quiz", at: isoAt(0), nodeIds: ["n_1"], correct: false, confidence: 75 },
			{ id: "o:6", chatId: "c", source: "teach_quiz", at: isoAt(0), nodeIds: ["n_1"], correct: false, dontKnow: true },
		];
		const overMeta = summarizeStudyMetacognition({ observations: overObs, nodes, inRange });
		assert.equal(overMeta.calibration.verdict, "overconfident");
		assert.equal(overMeta.calibration.sampleCount, 5);
		assert.equal(overMeta.calibration.dontKnowExcludedCount, 1);
		assert.ok(overMeta.calibration.calibrationBias !== null && overMeta.calibration.calibrationBias > 30);
		assert.ok(overMeta.calibration.summaryText.includes("80–100%"));
		assert.ok(overMeta.calibration.summaryText.includes("50%"));

		// Underconfident learner (rates 40% sure, gets 100% right)
		const underObs: MemoryObservation[] = Array.from({ length: 5 }, (_, i) => ({
			id: `u:${i}`,
			chatId: "c",
			source: "teach_quiz",
			at: isoAt(0),
			nodeIds: ["n_1"],
			correct: true,
			confidence: 40,
		}));
		const underMeta = summarizeStudyMetacognition({ observations: underObs, nodes, inRange });
		assert.equal(underMeta.calibration.verdict, "underconfident");
		assert.ok(underMeta.calibration.calibrationBias !== null && underMeta.calibration.calibrationBias < -50);
	});

	it("computes autonomy breakdown (R0-R1 autonomous, R2 guided, R3-R5/missed hint-dependent) and empty state", () => {
		const nodes = [makeNode("n_1", "Concept 1")];
		const inRange = () => true;

		const emptyMeta = summarizeStudyMetacognition({ observations: [], nodes, inRange });
		assert.equal(emptyMeta.autonomy.totalChecks, 0);
		assert.equal(emptyMeta.autonomy.autonomousRate, null);

		const obs: MemoryObservation[] = [
			{ id: "a:1", chatId: "p", source: "practice_conclude", at: isoAt(0), nodeIds: ["n_1"], correct: true, outcome: "solved", rung: "R0" },
			{ id: "a:2", chatId: "p", source: "practice_conclude", at: isoAt(0), nodeIds: ["n_1"], correct: true, outcome: "solved", rung: "R1" },
			{ id: "a:3", chatId: "p", source: "practice_conclude", at: isoAt(0), nodeIds: ["n_1"], correct: true, outcome: "solvedWithHints", rung: "R2" },
			{ id: "a:4", chatId: "p", source: "practice_conclude", at: isoAt(0), nodeIds: ["n_1"], correct: true, outcome: "solvedWithHints", rung: "R4" },
			{ id: "a:5", chatId: "p", source: "practice_conclude", at: isoAt(0), nodeIds: ["n_1"], correct: false, outcome: "surrendered", rung: "R5" },
		];
		const meta = summarizeStudyMetacognition({ observations: obs, nodes, inRange });
		assert.equal(meta.autonomy.totalChecks, 5);
		assert.equal(meta.autonomy.autonomousCount, 2);
		assert.equal(meta.autonomy.guidedCount, 1);
		assert.equal(meta.autonomy.hintDependentCount, 2);
		assert.equal(meta.autonomy.autonomousRate, 40);
		assert.equal(meta.autonomy.guidedRate, 20);
		assert.equal(meta.autonomy.hintDependentRate, 40);
	});

	it("tracks open vs repaired blind spots across the selected range and annotates hypercorrection retests", () => {
		const nodes = [makeNode("n_a", "Chain Rule"), makeNode("n_b", "Bayes Rule")];
		const chains: GraphChain[] = [];

		// Day 0: high-confidence miss on both nodes
		const misses: MemoryObservation[] = [
			{ id: "m:1", chatId: "c1", source: "teach_quiz", at: isoAt(0), nodeIds: ["n_a"], correct: false, confidence: 90 },
			{ id: "m:2", chatId: "c1", source: "teach_quiz", at: isoAt(0), nodeIds: ["n_b"], correct: false, confidence: 85 },
		];

		// Day 1 (~24h later): review queue flags both as hypercorrectionRetest
		const day1Memory = evaluateGraphMemory(
			recomputeMemoryRecords(misses, nodes, chains),
			nodes,
			chains,
			BASE_TIME + 1 * DAY_MS,
		);
		const queue = buildReviewQueue(nodes, chains, day1Memory);
		assert.equal(queue.batch.length, 2);
		assert.equal(queue.batch[0]?.hypercorrectionRetest, true);
		assert.equal(queue.batch[1]?.hypercorrectionRetest, true);

		// Graph context message instructs the practice agent to test on a fresh surface
		const ctxMsg = newGraphContextMessage(
			[{ id: "n_a", name: "Chain Rule", statement: "Chain Rule statement", retestKind: "hypercorrection" }],
			[],
		);
		assert.ok(ctxMsg.content.includes("[hypercorrection retest"));
		assert.ok(ctxMsg.content.includes("fresh surface"));

		// Day 1: learner solves n_a autonomously on fresh surface -> n_a repaired, n_b still open
		const repair: MemoryObservation = {
			id: "p:1",
			chatId: "p1",
			source: "practice_conclude",
			at: isoAt(1),
			nodeIds: ["n_a"],
			correct: true,
			outcome: "solved",
			rung: "R0",
			retest: true,
		};
		const allObs = [...misses, repair];
		const afterRepairMem = evaluateGraphMemory(
			recomputeMemoryRecords(allObs, nodes, chains),
			nodes,
			chains,
			BASE_TIME + 1 * DAY_MS,
		);
		assert.equal(afterRepairMem.n_a?.state, "solid");
		assert.equal(afterRepairMem.n_b?.state, "fragile");

		const inRange = createStudyRangeMatcher({
			tz: "UTC",
			weekStart: "monday",
			range: "last7",
			now: new Date(BASE_TIME + 2 * DAY_MS),
		});
		const meta = summarizeStudyMetacognition({ observations: allObs, nodes, inRange });
		assert.equal(meta.blindSpots.totalCount, 2);
		assert.equal(meta.blindSpots.repairedCount, 1);
		assert.equal(meta.blindSpots.openCount, 1);
		assert.equal(meta.blindSpots.items[0]?.nodeId, "n_b");
		assert.equal(meta.blindSpots.items[0]?.status, "open");
		assert.equal(meta.blindSpots.items[1]?.nodeId, "n_a");
		assert.equal(meta.blindSpots.items[1]?.status, "repaired");
	});

	it("skips exploratory predict calls, ungraded explain/widget answers, and keeps low-confidence structural misses out of blind spots", () => {
		const chat = {
			id: "chat_pf",
			updatedAt: isoAt(0),
			messages: [
				{
					id: "m_pf_1",
					role: "assistant",
					content: [
						{ type: "text", text: "Try this before we formalize." },
						{ type: "toolCall", id: "tc_predict", name: "explain", arguments: { type: "predict", question: "Guess" } },
					],
					stopReason: "toolUse",
					timestamp: BASE_TIME,
				},
				{
					id: "m_pf_ans_1",
					role: "toolResult",
					toolCallId: "tc_predict",
					toolName: "explain",
					content: [{ type: "text", text: "ok" }],
					details: { kind: "explain", text: "Wrong naive guess", dontKnow: false, confidence: 85, answeredAt: isoAt(0) },
					isError: false,
					timestamp: BASE_TIME + 1000,
				},
				{
					id: "m_pf_2",
					role: "assistant",
					content: [
						{ type: "text", text: "Now explain the rule." },
						{ type: "toolCall", id: "tc_ungraded_explain", name: "explain", arguments: { type: "check", question: "Explain" } },
					],
					stopReason: "toolUse",
					timestamp: BASE_TIME + 2000,
				},
				{
					id: "m_pf_ans_2",
					role: "toolResult",
					toolCallId: "tc_ungraded_explain",
					toolName: "explain",
					content: [{ type: "text", text: "ok" }],
					details: { kind: "explain", text: "Completely wrong explanation", dontKnow: false, answeredAt: isoAt(0) },
					isError: false,
					timestamp: BASE_TIME + 3000,
				},
				{
					id: "m_pf_3",
					role: "assistant",
					content: [
						{ type: "text", text: "Interactive check." },
						{ type: "toolCall", id: "tc_graded_widget", name: "widget_check", arguments: { type: "check", question: "Move slider" } },
					],
					stopReason: "toolUse",
					timestamp: BASE_TIME + 4000,
				},
				{
					id: "m_pf_ans_3",
					role: "toolResult",
					toolCallId: "tc_graded_widget",
					toolName: "widget_check",
					content: [{ type: "text", text: "ok" }],
					details: { kind: "widget_check", correct: false, confidence: 85, dontKnow: false, answeredAt: isoAt(0) },
					isError: false,
					timestamp: BASE_TIME + 5000,
				},
			],
		} as unknown as ChatRecord;

		const extracted = extractChatMemoryObservations(chat, []);
		assert.equal(extracted.length, 1);
		assert.equal(extracted[0]?.source, "teach_widget");
		assert.equal(extracted[0]?.correct, false);
		assert.equal(extracted[0]?.confidence, 85);

		// Structural miss with low/missing confidence is "failed" (not a high-confidence blind spot)
		const lowConfStructural: MemoryObservation = {
			id: "p:struct",
			chatId: "p",
			source: "practice_conclude",
			at: isoAt(0),
			nodeIds: ["n_a"],
			correct: false,
			outcome: "surrendered",
			missClass: "structural",
			confidence: 30,
		};
		assert.equal(classifyObservationSignal(lowConfStructural), "failed");
		const meta = summarizeStudyMetacognition({
			observations: [lowConfStructural],
			nodes: [makeNode("n_a", "Concept A")],
			inRange: () => true,
		});
		assert.equal(meta.blindSpots.openCount, 0);
	});

	it("infers teach_explain and open widget_check outcomes from plan nodeId progression", () => {
		const chat = {
			id: "chat_explain_flow",
			updatedAt: isoAt(0),
			messages: [
				{
					id: "m_1",
					role: "assistant",
					content: [
						{ type: "text", text: "Let's check chain rule." },
						{ type: "toolCall", id: "tc_exp_miss", name: "explain", arguments: { type: "check", nodeId: "chain-rule", question: "Explain chain rule" } },
					],
					stopReason: "toolUse",
					timestamp: BASE_TIME,
				},
				{
					id: "m_1_ans",
					role: "toolResult",
					toolCallId: "tc_exp_miss",
					toolName: "explain",
					content: [{ type: "text", text: "ok" }],
					details: { kind: "explain", text: "Wrong attempt", dontKnow: false, answeredAt: isoAt(0) },
					isError: false,
					timestamp: BASE_TIME + 1000,
				},
				{
					id: "m_2",
					role: "assistant",
					content: [
						{ type: "text", text: "Not quite — let's repair and re-check chain rule." },
						{ type: "toolCall", id: "tc_exp_pass", name: "explain", arguments: { type: "check", nodeId: "chain-rule", question: "Try again on a new case" } },
					],
					stopReason: "toolUse",
					timestamp: BASE_TIME + 2000,
				},
				{
					id: "m_2_ans",
					role: "toolResult",
					toolCallId: "tc_exp_pass",
					toolName: "explain",
					content: [{ type: "text", text: "ok" }],
					details: { kind: "explain", text: "Solid explanation", dontKnow: false, answeredAt: isoAt(0) },
					isError: false,
					timestamp: BASE_TIME + 3000,
				},
				{
					id: "m_3",
					role: "assistant",
					content: [
						{ type: "text", text: "Great, moving to product rule." },
						{ type: "toolCall", id: "tc_widget_open", name: "widget_check", arguments: { type: "check", nodeId: "product-rule", question: "Adjust slider" } },
					],
					stopReason: "toolUse",
					timestamp: BASE_TIME + 4000,
				},
				{
					id: "m_3_ans",
					role: "toolResult",
					toolCallId: "tc_widget_open",
					toolName: "widget_check",
					content: [{ type: "text", text: "ok" }],
					details: { kind: "widget", widget: { summary: "slope = 2" }, dontKnow: false, answeredAt: isoAt(0) },
					isError: false,
					timestamp: BASE_TIME + 5000,
				},
				{
					id: "m_4",
					role: "assistant",
					content: [{ type: "text", text: "Recap: you mastered both rules." }],
					stopReason: "stop",
					timestamp: BASE_TIME + 6000,
				},
			],
		} as unknown as ChatRecord;

		const extracted = extractChatMemoryObservations(chat, []);
		assert.equal(extracted.length, 3);
		assert.equal(extracted[0]?.source, "teach_explain");
		assert.equal(extracted[0]?.correct, false);
		assert.equal(extracted[1]?.source, "teach_explain");
		assert.equal(extracted[1]?.correct, true);
		assert.equal(extracted[2]?.source, "teach_widget");
		assert.equal(extracted[2]?.correct, true);
	});

	it("preserves fragile state on a directly failed premise even after downstream implicit credit", () => {
		const nodes = [makeNode("n_pre", "Premise"), makeNode("n_con", "Conclusion")];
		const chains = [makeChain("ch_1", ["n_pre"], "n_con")];
		const obs: MemoryObservation[] = [
			{ id: "c:1", chatId: "c", source: "teach_quiz", at: isoAt(0), nodeIds: ["n_pre"], correct: false, confidence: 60 },
			{ id: "c:2", chatId: "c", source: "practice_conclude", at: isoAt(1), nodeIds: ["n_con"], correct: true, rung: "R0", outcome: "solved" },
		];

		const memory = evaluateGraphMemory(
			recomputeMemoryRecords(obs, nodes, chains),
			nodes,
			chains,
			BASE_TIME + 1 * DAY_MS,
		);
		assert.equal(memory.n_pre?.state, "fragile");
		assert.equal(memory.n_pre?.lastSignal, "failed");
		assert.equal(memory.n_con?.state, "solid");
	});
});
