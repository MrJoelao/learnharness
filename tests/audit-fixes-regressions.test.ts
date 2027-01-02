import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { TeachBackRecord } from "../src/core/contracts/teach-back.ts";
import { newUserMessage } from "../src/core/native-messages.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-audit-regressions-"));
process.env.LH_DATA_DIR = dir;

const { stores } = await import("../src/server/stores.ts");
const { getMemoryRecords } = await import("../src/server/memory.ts");
const { getGraph } = await import("../src/core/graph.ts");
const { createJsonDirStore } = await import("../src/store/json-dir-store.ts");
const { isSafeHttpsUrl } = await import("../app/api/_shared/safe-url.ts");
const { studyHistory } = await import("../src/server/study.ts");
const {
	deleteTeachBackProbeTurn,
	replyTeachBackProbe,
} = await import("../src/server/teach-back.ts");
const { PATCH: patchTeachBack } = await import("../app/api/teach-back/[id]/route.ts");
const { POST: finishTeachBack } = await import("../app/api/teach-back/[id]/finish/route.ts");
const { POST: evaluateTeachBackRoute } = await import("../app/api/teach-back/[id]/evaluate/route.ts");

after(() => fs.rmSync(dir, { recursive: true, force: true }));

beforeEach(() => {
	for (const sub of ["graph", "memory", "study", "teach-backs", "chats"]) {
		fs.rmSync(path.join(dir, sub), { recursive: true, force: true });
	}
	stores.memoryStore.clear();
});

function makeLessonWithNode(): { chatId: string; nodeId: string } {
	const chat = stores.chatStore.createChat("Physics");
	const messages = [newUserMessage("Explain inertia")];
	stores.chatStore.saveMessages(chat.id, messages);
	const nodeId = "n_inertia_1";
	stores.graphStore.appendNode({
		id: nodeId,
		name: "Inertia",
		statement: "An object resists changes to its velocity unless acted on by a net force.",
		aliases: [],
		provenance: [{ chatId: chat.id, messageId: messages[0]!.id }],
		createdAt: "2026-01-01T00:00:00.000Z",
	});
	return { chatId: chat.id, nodeId };
}

test("deleteTeachBackProbeTurn rejects while a probe LLM request is in flight", async () => {
	const record: TeachBackRecord = {
		id: "tb_probe_race_1",
		title: "Teach-back: Inertia",
		status: "probing",
		scope: { kind: "lesson", chatId: "chat_1", label: "Physics", nodeIds: ["n1"] },
		prompt: "Explain",
		maxProbingTurns: 4,
		createdAt: "2026-01-01T00:00:00.000Z",
		startedAt: "2026-01-01T00:00:00.000Z",
		completedAt: null,
		elapsedSeconds: 30,
		targetPropositions: [
			{ id: "n1", name: "Inertia", statement: "Objects resist acceleration." },
		],
		targetChains: [],
		monologue: "Inertia means objects keep moving unless a net force acts on them.",
		probingTurns: [
			{ id: "turn_s1", role: "student", text: "Why does mass matter?", at: "2026-01-01T00:00:10.000Z" },
			{ id: "turn_l1", role: "learner", text: "More mass means more resistance.", at: "2026-01-01T00:00:20.000Z" },
			{ id: "turn_s2", role: "student", text: "Can you give an example?", at: "2026-01-01T00:00:25.000Z" },
		],
		selfConfidence: null,
		report: null,
	};
	stores.teachBackStore.save(record);

	const faux = createFauxCore({});
	const releaseProbe = Promise.withResolvers<void>();
	faux.setResponses([
		() => {
			assert.throws(
				() => deleteTeachBackProbeTurn(record.id, { turnId: "turn_l1" }),
				/already being processed/i,
			);
			releaseProbe.resolve();
			return fauxAssistantMessage([
				fauxToolCall("submit_skeptical_probe", { message: "Follow-up?", done: false }),
			], { stopReason: "toolUse" });
		},
	]);

	await replyTeachBackProbe(
		record.id,
		{ text: "A heavy truck is harder to push than a bicycle." },
		{ engine: { model: faux.getModel(), streamFn: faux.streamSimple } },
	);
	await releaseProbe.promise;
});

test("POST /api/teach-back/[id]/finish and /evaluate reject malformed JSON with 400", async () => {
	const badFinishReq = new Request("http://localhost/api/teach-back/tb_missing/finish", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: "{not valid json",
	});
	const finishRes = await finishTeachBack(badFinishReq, { params: Promise.resolve({ id: "tb_missing" }) });
	assert.equal(finishRes.status, 400);

	const badEvalReq = new Request("http://localhost/api/teach-back/tb_missing/evaluate", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: "{not valid json",
	});
	const evalRes = await evaluateTeachBackRoute(badEvalReq, { params: Promise.resolve({ id: "tb_missing" }) });
	assert.equal(evalRes.status, 400);
});

test("PATCH /api/teach-back/[id] returns 409 when teach-back is already evaluated", async () => {
	const record: TeachBackRecord = {
		id: "tb_evaluated_409",
		title: "Teach-back: Inertia",
		status: "evaluated",
		scope: { kind: "lesson", chatId: "chat_1", label: "Physics", nodeIds: ["n1"] },
		prompt: "Explain",
		maxProbingTurns: 4,
		createdAt: "2026-01-01T00:00:00.000Z",
		startedAt: "2026-01-01T00:00:00.000Z",
		completedAt: "2026-01-01T00:10:00.000Z",
		elapsedSeconds: 600,
		targetPropositions: [],
		targetChains: [],
		monologue: "Final monologue",
		probingTurns: [],
		selfConfidence: 80,
		report: null,
	};
	stores.teachBackStore.save(record);

	const req = new Request("http://localhost/api/teach-back/tb_evaluated_409", {
		method: "PATCH",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ monologue: "Late autosave" }),
	});
	const res = await patchTeachBack(req, { params: Promise.resolve({ id: record.id }) });
	assert.equal(res.status, 409);
});

test("studyHistory uses canonical merged graph nodes for metacognition blind spots", () => {
	const { chatId, nodeId } = makeLessonWithNode();
	// Append a later link-append line for the same node id with a different phrasing/name.
	stores.graphStore.appendNode({
		id: nodeId,
		name: "Link-Append Alias Name",
		statement: "Alternate link-append phrasing that must not replace canonical statement.",
		aliases: [],
		provenance: [{ chatId, messageId: "msg_link_append" }],
		createdAt: "2026-01-02T00:00:00.000Z",
	});
	stores.memoryStore.upsertObservations([
		{
			id: "obs_blind_1",
			chatId,
			source: "cold_assessment",
			at: "2026-01-03T10:00:00.000Z",
			nodeIds: [nodeId],
			correct: false,
			confidence: 95,
		},
	]);

	const summary = studyHistory("UTC", "all", new Date("2026-01-04T00:00:00.000Z"));
	assert.equal(summary.metacognition?.blindSpots.items.length, 1);
	assert.equal(summary.metacognition?.blindSpots.items[0]!.name, "Inertia");
	assert.equal(
		summary.metacognition?.blindSpots.items[0]!.statement,
		"An object resists changes to its velocity unless acted on by a net force.",
	);
});

test("getMemoryRecords hits cache across fresh getGraph calls and invalidates on graph change", () => {
	const { chatId, nodeId } = makeLessonWithNode();
	stores.memoryStore.upsertObservations([
		{
			id: "obs_cache_1",
			chatId,
			source: "cold_assessment",
			at: "2026-01-03T10:00:00.000Z",
			nodeIds: [nodeId],
			correct: true,
			confidence: 80,
		},
	]);

	const obs = stores.memoryStore.readObservations();
	const graph1 = getGraph(stores.graphStore);
	const graph2 = getGraph(stores.graphStore);
	assert.notEqual(graph1.nodes, graph2.nodes, "getGraph allocates fresh arrays");

	const first = getMemoryRecords(obs, graph1.nodes, graph1.chains);
	const second = getMemoryRecords(obs, graph2.nodes, graph2.chains);
	assert.equal(first, second, "expected cache hit when topology and observations are unchanged");

	stores.graphStore.appendNode({
		id: "n_second_2",
		name: "Momentum",
		statement: "Momentum is mass times velocity.",
		aliases: [],
		provenance: [{ chatId, messageId: "msg_2" }],
		createdAt: "2026-01-03T11:00:00.000Z",
	});
	const graph3 = getGraph(stores.graphStore);
	const third = getMemoryRecords(obs, graph3.nodes, graph3.chains);
	assert.notEqual(third, second, "expected cache invalidation after graph mutation");
});

test("isSafeHttpsUrl blocks IPv6 loopback, private/link-local ranges, and allows public HTTPS", () => {
	assert.equal(isSafeHttpsUrl("https://[::1]/a.jpg"), false);
	assert.equal(isSafeHttpsUrl("https://[::]/a.jpg"), false);
	assert.equal(isSafeHttpsUrl("https://[fe80::1]/a.jpg"), false);
	assert.equal(isSafeHttpsUrl("https://[fc00::1]/a.jpg"), false);
	assert.equal(isSafeHttpsUrl("https://[fd12::1]/a.jpg"), false);
	assert.equal(isSafeHttpsUrl("https://127.0.0.2/a.jpg"), false);
	assert.equal(isSafeHttpsUrl("https://10.0.0.1/a.jpg"), false);
	assert.equal(isSafeHttpsUrl("https://172.16.0.1/a.jpg"), false);
	assert.equal(isSafeHttpsUrl("https://192.168.1.1/a.jpg"), false);
	assert.equal(isSafeHttpsUrl("https://169.254.169.254/latest"), false);
	assert.equal(isSafeHttpsUrl("https://0.0.0.0/a.jpg"), false);
	assert.equal(isSafeHttpsUrl("http://images.unsplash.com/photo.jpg"), false);
	assert.equal(isSafeHttpsUrl("https://fcdn.wikimedia.org/photo.jpg"), true);
	assert.equal(isSafeHttpsUrl("https://images.unsplash.com/photo.jpg"), true);
});

test("createJsonDirStore remains readable and consistent under bounded cache eviction", () => {
	const storeDir = path.join(dir, "bounded-store");
	type Rec = { id: string; createdAt: string; value: number };
	const store = createJsonDirStore<Rec, Rec>({
		dirPath: storeDir,
		entityName: "rec",
		isValidRecord: (v): v is Rec => typeof v === "object" && v !== null && typeof (v as Rec).id === "string",
		toSummary: (r) => r,
		maxCacheEntries: 2,
	});
	for (let i = 1; i <= 5; i++) {
		store.save({ id: `rec_${i}`, createdAt: `2026-01-0${i}T00:00:00.000Z`, value: i });
	}
	assert.equal(store.list().length, 5);
	assert.equal(store.get("rec_1")?.value, 1);
	assert.equal(store.get("rec_5")?.value, 5);
});
