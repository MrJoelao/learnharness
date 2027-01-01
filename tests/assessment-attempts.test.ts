import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";

const dataDir = mkdtempSync(join(tmpdir(), "lh-assessment-attempts-"));
process.env.LH_DATA_DIR = dataDir;
const { deleteAssessment, submitColdAssessment } = await import("../src/server/assessments.ts");
const { deleteTeachBack, evaluateTeachBack } = await import("../src/server/teach-back.ts");
const { createAssessmentAttemptRunner } = await import("../src/server/assessment-attempt.ts");
const { stores } = await import("../src/server/stores.ts");
after(() => rmSync(dataDir, { recursive: true, force: true }));

const startedAt = "2026-01-01T00:00:00.000Z";
const proposition = { id: "n1", name: "Prior probability", statement: "Belief before observing evidence." };

test("Cold Assessment handles shared cancellation, deletion and resumable completion", async (t) => {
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

	const original = stores.assessmentStore.get(id)!;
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

	const success = fauxAssistantMessage([fauxToolCall("submit_cold_assessment_grades", {
		grades: [{ questionId: "q1", verdict: "correct", explanation: "Accurate explanation.", correctSolution: proposition.statement, missClass: null }],
	})], { stopReason: "toolUse" });
	const deletedId = id + "-deleted";
	stores.assessmentStore.save({ ...original, id: deletedId });
	const beforeDelete = stores.memoryStore.readObservations();
	faux.setResponses([() => {
		assert.equal(deleteAssessment(deletedId), true);
		return success;
	}]);
	await assert.rejects(submitColdAssessment(deletedId, {}, deps), /not found/i);
	assert.equal(stores.assessmentStore.get(deletedId), null);
	assert.deepEqual(stores.memoryStore.readObservations(), beforeDelete);
	assert.ok(!stores.studyStore.readIntervals().some((interval) => interval.chatId === deletedId));

	const sharedId = id + "-shared";
	stores.assessmentStore.save({ ...original, id: sharedId });
	const disconnected = new AbortController();
	faux.setResponses([() => {
		disconnected.abort();
		return success;
	}]);
	const lead = submitColdAssessment(sharedId, {}, { ...deps, signal: disconnected.signal });
	const follower = submitColdAssessment(sharedId, {}, deps);
	const [, joined] = await Promise.all([assert.rejects(lead, { name: "AbortError" }), follower]);
	assert.equal(joined.status, "graded");

	faux.setResponses([success]);
	const append = stores.studyStore.appendIntervals;
	const failAfterAppend = t.mock.method(stores.studyStore, "appendIntervals", (intervals: Parameters<typeof append>[0]) => {
		append(intervals);
		throw new Error("Study write acknowledgement lost");
	});
	try {
		await assert.rejects(submitColdAssessment(id, {}, deps), /Study write acknowledgement lost/);
		assert.equal(stores.assessmentStore.get(id)?.status, "grading");
		assert.ok(stores.assessmentStore.get(id)?.report);
	} finally {
		failAfterAppend.mock.restore();
	}
	const graded = await submitColdAssessment(id, { elapsedSeconds: 90 }, deps);
	assert.equal(graded.status, "graded");
	assert.equal(graded.elapsedSeconds, 30);
	assert.deepEqual(stores.assessmentStore.get(id)?.report, graded.report);
	assert.equal(stores.studyStore.readIntervals().filter((interval) => interval.chatId === id).length, 1);
});

test("Teach-Back handles shared cancellation, deletion and resumable completion", async (t) => {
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

	const original = stores.teachBackStore.get(id)!;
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

	const success = fauxAssistantMessage([fauxToolCall("submit_teach_back_evaluation", {
		propositions: [{ nodeId: proposition.id, outcome: "autonomous", evidence: "Clearly stated." }],
		chains: [],
		solidPoint: "Clear definition",
		mainGap: "Context was missing",
		summary: "The definition was clear.",
	})], { stopReason: "toolUse" });
	const deletedId = id + "-deleted";
	stores.teachBackStore.save({ ...original, id: deletedId });
	const beforeDelete = stores.memoryStore.readObservations();
	faux.setResponses([() => {
		assert.equal(deleteTeachBack(deletedId), true);
		return success;
	}]);
	await assert.rejects(evaluateTeachBack(deletedId, { selfConfidence: 80 }, deps), /not found/i);
	assert.equal(stores.teachBackStore.get(deletedId), null);
	assert.deepEqual(stores.memoryStore.readObservations(), beforeDelete);
	assert.ok(!stores.studyStore.readIntervals().some((interval) => interval.chatId === deletedId));

	const sharedId = id + "-shared";
	stores.teachBackStore.save({ ...original, id: sharedId });
	const disconnected = new AbortController();
	faux.setResponses([() => {
		disconnected.abort();
		return success;
	}]);
	const lead = evaluateTeachBack(sharedId, { selfConfidence: 80 }, { ...deps, signal: disconnected.signal });
	const follower = evaluateTeachBack(sharedId, { selfConfidence: 80 }, deps);
	const [, joined] = await Promise.all([assert.rejects(lead, { name: "AbortError" }), follower]);
	assert.equal(joined.status, "evaluated");

	faux.setResponses([success]);
	const append = stores.studyStore.appendIntervals;
	const failAfterAppend = t.mock.method(stores.studyStore, "appendIntervals", (intervals: Parameters<typeof append>[0]) => {
		append(intervals);
		throw new Error("Study write acknowledgement lost");
	});
	try {
		await assert.rejects(evaluateTeachBack(id, { selfConfidence: 80 }, deps), /Study write acknowledgement lost/);
		assert.equal(stores.teachBackStore.get(id)?.status, "evaluating");
		assert.ok(stores.teachBackStore.get(id)?.report);
	} finally {
		failAfterAppend.mock.restore();
	}
	const evaluated = await evaluateTeachBack(id, { selfConfidence: 10 }, deps);
	assert.equal(evaluated.status, "evaluated");
	assert.equal(evaluated.selfConfidence, 80);
	assert.deepEqual(stores.teachBackStore.get(id)?.report, evaluated.report);
	assert.equal(stores.studyStore.readIntervals().filter((interval) => interval.chatId === id).length, 1);
});

test("a new caller waits for an abandoned attempt to settle before starting", async () => {
	const run = createAssessmentAttemptRunner<string>();
	const abandoned = new AbortController();
	const started = Promise.withResolvers<AbortSignal>();
	const settle = Promise.withResolvers<string>();
	const first = run("same-id", abandoned.signal, (signal) => {
		started.resolve(signal);
		return settle.promise;
	});
	const signal = await started.promise;
	abandoned.abort();
	assert.equal(signal.aborted, true);

	let retryStarted = false;
	const retry = run("same-id", undefined, async () => {
		retryStarted = true;
		return "recovered";
	});
	await Promise.resolve();
	assert.equal(retryStarted, false);
	settle.reject(signal.reason);
	await assert.rejects(first, { name: "AbortError" });
	assert.equal(await retry, "recovered");
});
