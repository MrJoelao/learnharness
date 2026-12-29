import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import type { ChatRecord, GraphChain, GraphNode, MemoryObservation } from "../src/core/contracts.ts";
import {
	buildReviewQueue,
	DEFAULT_REVIEW_BATCH_SIZE,
	evaluateGraphMemory,
	extractChatMemoryObservations,
	recomputeMemoryRecords,
} from "../src/core/memory.ts";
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
