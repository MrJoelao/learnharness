import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";

const dataDir = mkdtempSync(join(tmpdir(), "lh-assessment-attempts-"));
process.env.LH_DATA_DIR = dataDir;
const { submitColdAssessment } = await import("../src/server/assessments.ts");
const { evaluateTeachBack } = await import("../src/server/teach-back.ts");
const { stores } = await import("../src/server/stores.ts");
after(() => rmSync(dataDir, { recursive: true, force: true }));

const startedAt = "2026-01-01T00:00:00.000Z";
const proposition = { id: "n1", name: "Prior probability", statement: "Belief before observing evidence." };

test("Cold Assessment joins an active grading attempt and retries interrupted work", async () => {
	const id = "cold-interrupted";
	stores.assessmentStore.save({
		id,
		title: "Probability assessment",
		status: "grading",
		scope: { kind: "nodes", label: "Probability", nodeIds: [proposition.id] },
		questionCount: 1,
		createdAt: startedAt,
		startedAt,
		submittedAt: startedAt,
		elapsedSeconds: 30,
		questions: [{
			id: "q1",
			index: 0,
			kind: "open",
			prompt: "Explain prior probability.",
			targetNodeIds: [proposition.id],
			revealedTopic: "Probability",
			revealedPropositions: [proposition],
			solutionOutline: proposition.statement,
		}],
		responses: {},
		report: null,
	});

	const faux = createFauxCore({});
	const deps = { engine: { model: faux.getModel(), streamFn: faux.streamSimple } };
	faux.setResponses([fauxAssistantMessage("No grades")]);
	const failed = await Promise.allSettled([
		submitColdAssessment(id, { responses: { q1: { answerText: "My explanation" } } }, deps),
		submitColdAssessment(id, { responses: { q1: { answerText: "Duplicate" } } }, deps),
	]);
	assert.deepEqual(failed.map((attempt) => attempt.status), ["rejected", "rejected"]);
	const draft = stores.assessmentStore.get(id);
	assert.equal(draft?.status, "in_progress");
	assert.equal(draft.responses.q1?.answerText, "My explanation");

	faux.setResponses([fauxAssistantMessage([fauxToolCall("submit_cold_assessment_grades", {
		grades: [{ questionId: "q1", verdict: "correct", explanation: "Accurate explanation.", correctSolution: proposition.statement, missClass: null }],
	})], { stopReason: "toolUse" })]);
	const [graded, joined] = await Promise.all([
		submitColdAssessment(id, {}, deps),
		submitColdAssessment(id, { elapsedSeconds: 90 }, deps),
	]);
	assert.deepEqual(graded, joined);
	assert.equal(graded.status, "graded");
	assert.equal(graded.elapsedSeconds, 30);
	assert.deepEqual(stores.assessmentStore.get(id)?.report, graded.report);
	assert.equal(stores.studyStore.readIntervals().filter((interval) => interval.chatId === id).length, 1);
});

test("Teach-Back joins an active evaluation and retries interrupted work", async () => {
	const id = "teach-back-interrupted";
	stores.teachBackStore.save({
		id,
		title: "Probability teach-back",
		status: "evaluating",
		scope: { kind: "nodes", label: "Probability", nodeIds: [proposition.id] },
		prompt: "Explain probability.",
		maxProbingTurns: 4,
		createdAt: startedAt,
		startedAt,
		completedAt: null,
		elapsedSeconds: 30,
		targetPropositions: [proposition],
		targetChains: [],
		monologue: proposition.statement,
		probingTurns: [],
		selfConfidence: null,
		report: null,
	});

	const faux = createFauxCore({});
	const deps = { engine: { model: faux.getModel(), streamFn: faux.streamSimple } };
	faux.setResponses([fauxAssistantMessage("No evaluation")]);
	const failed = await Promise.allSettled([
		evaluateTeachBack(id, { selfConfidence: 70 }, deps),
		evaluateTeachBack(id, { selfConfidence: 10 }, deps),
	]);
	assert.deepEqual(failed.map((attempt) => attempt.status), ["rejected", "rejected"]);
	const draft = stores.teachBackStore.get(id);
	assert.equal(draft?.status, "ready_to_evaluate");
	assert.equal(draft.selfConfidence, 70);
	assert.equal(draft.monologue, proposition.statement);

	faux.setResponses([fauxAssistantMessage([fauxToolCall("submit_teach_back_evaluation", {
		propositions: [{ nodeId: proposition.id, outcome: "autonomous", evidence: "Clearly stated." }],
		chains: [],
		solidPoint: "Clear definition",
		mainGap: "Context was missing",
		summary: "The definition was clear.",
	})], { stopReason: "toolUse" })]);
	const [evaluated, joined] = await Promise.all([
		evaluateTeachBack(id, { selfConfidence: 80 }, deps),
		evaluateTeachBack(id, { selfConfidence: 10 }, deps),
	]);
	assert.deepEqual(evaluated, joined);
	assert.equal(evaluated.status, "evaluated");
	assert.equal(evaluated.selfConfidence, 80);
	assert.deepEqual(stores.teachBackStore.get(id)?.report, evaluated.report);
	assert.equal(stores.studyStore.readIntervals().filter((interval) => interval.chatId === id).length, 1);
});
