/**
 * Phase 2 (server): materializing a saved split into dormant topic chats, retiring the
 * preparation chat, the seal on every turn entrance, and starting a lesson.
 * Scripted faux engines and a scratch data dir: no real providers, no user data.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, describe, it, mock } from "node:test";
import { createFauxCore, fauxAssistantMessage, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { AssistantMessage, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { AgentBuildOptions, TeachingAgent } from "../src/agent/teacher-agent.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { PreparedTopic, SplitCommit } from "../src/core/topic-split.ts";

assert.equal(process.env.NODE_ENV, "test", "Run with NODE_ENV=test; these tests must not invoke real providers.");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-topic-split-server-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
process.env.OPENROUTER_API_KEY = "test-key-presence-gate";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { PATHS } = await import("../config.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { sourceDocumentsSegment } = await import("../src/agent/source-documents.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { organizationV2Store } = await import("../src/store/chat-organization.ts");
const { subscribe } = await import("../src/core/events.ts");
const { chatKey } = await import("../src/core/organization.ts");
const { hasProbeDone, newHandoffMessage, newUserMessage } = await import("../src/core/index.ts");
const { providerRefusal, openingGate } = await import("../src/server/chat-handler/gates.ts");
const { groupIdFor, materializeSplit, topicSeedMessages, recoverTopicSplits, replacementFor, retireSetupChat, topicChatIdFor, topicMaterialIdFor } = await import("../src/server/topic-split.ts");
const { branchChatSession, rewindChatSession } = await import("../src/server/chat-cuts.ts");
const { sideChats } = await import("../src/server/side-chat.ts");
const { chatDirectory } = await import("../src/server/chat-organization.ts");
const { setTurnRunner, deliverJobResult } = await import("../src/server/jobs.ts");
const { listJobs } = await import("../src/server/jobs.ts");

after(() => {
	fs.rmSync(scratch, { recursive: true, force: true });
});

// ─── builders ────────────────────────────────────────────────────────────────

let seq = 0;
const nextId = (p: string) => `${p}_${++seq}`;
const ASSESSMENT = { strands: [{ strand: "limits", assessment: "knows slopes" }], summary: "ok" };
const ZERO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function assistantCall(name: string, args: unknown, id = nextId("call")): LhMessage & AssistantMessage {
	const call: ToolCall = { type: "toolCall", id, name, arguments: JSON.parse(JSON.stringify(args)) };
	return { id: nextId("a"), role: "assistant", api: "faux", provider: "synthetic", model: "m", stopReason: "toolUse", timestamp: 0, usage: ZERO_USAGE, content: [call] };
}
function okResult(call: LhMessage & AssistantMessage, details: unknown): LhMessage & ToolResultMessage {
	const block = call.content[0] as ToolCall;
	return { id: nextId("r"), role: "toolResult", toolCallId: block.id, toolName: block.name, content: [{ type: "text", text: "ok" }], details: details as ToolResultMessage["details"], isError: false, timestamp: 0 };
}

const PAGES = (label: string) => [1, 2, 3, 4, 5, 6].map((n) => `--- Page ${n} ---\n${label} page ${n} text`).join("\n\n");
const topic = (n: number, pages: [number, number] | "whole" = [n * 2 - 1, n * 2]): PreparedTopic => ({
	topicId: `t${n}`, title: `Topic ${n}`, goal: `Goal ${n}`, assessment: ASSESSMENT,
	material: [pages === "whole" ? { kind: "whole", sourceId: "src_doc" } : { kind: "pages", sourceId: "src_doc", fromPage: pages[0], toPage: pages[1] }],
});
const commitOf = (n: number): SplitCommit => ({ subject: "Calculus", topics: Array.from({ length: n }, (_, i) => topic(i + 1, n === 1 ? "whole" : undefined)) });

/** A preparation chat whose transcript ends in a successful split of `commit`. */
function preparationChat(commit: SplitCommit, options: { saveSplit?: boolean } = {}) {
	const matPath = path.join(PATHS.materials, "src_doc.md");
	fs.mkdirSync(PATHS.materials, { recursive: true });
	fs.writeFileSync(matPath, PAGES("doc"), "utf-8");
	const chat = chatStore.createChat("Prepare Calculus", undefined, [{ sourceId: "src_doc", name: "calculus.pdf", path: matPath }]);
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	const call = assistantCall("split_into_topics", { subject: commit.subject });
	const saved: LhMessage[] = [newUserMessage("teach me calculus"), call, ...(options.saveSplit === false ? [] : [okResult(call, { ok: true, commit })])];
	chatStore.saveMessages(chat.id, saved);
	return chatStore.getChat(chat.id)!;
}

const placementOf = (id: string) => organizationV2Store.read().placements[chatKey(id)];
const topicChats = (setupId: string) => chatStore.listChats().filter((c) => c.replacesChatId === setupId);

afterEach(() => mock.restoreAll());

// ─── materializeSplit ────────────────────────────────────────────────────────

describe("materializeSplit", () => {
	it("N=3 creates dormant chats with only their pages, in a deterministic folder with order", () => {
		const setup = preparationChat(commitOf(3));
		const outcome = materializeSplit(setup.id);
		assert.ok(outcome.ok);
		const ids = [1, 2, 3].map((n) => topicChatIdFor(setup.id, `t${n}`));
		assert.deepEqual(outcome.chatIds, ids);
		assert.equal(outcome.firstChatId, ids[0]);

		for (const [i, id] of ids.entries()) {
			const chat = chatStore.getChat(id)!;
			assert.equal(chat.title, `Topic ${i + 1}`);
			assert.equal(chat.messages.length, 0);
			assert.equal(chat.pendingStart?.goal, `Goal ${i + 1}`);
			assert.equal(chat.studyGroup?.groupId, groupIdFor(setup.id));
			assert.equal(chat.replacesChatId, setup.id);
			assert.deepEqual(chat.settings, setup.settings);
			const doc = chat.sourceDocuments![0]!;
			assert.equal(doc.sourceId, topicMaterialIdFor(setup.id, `t${i + 1}`));
			assert.deepEqual(doc.origin, commitOf(3).topics[i]!.material);
			assert.deepEqual(doc.originNames, ["calculus.pdf"]);
			const text = fs.readFileSync(doc.path, "utf-8");
			assert.match(text, new RegExp(`doc page ${i * 2 + 1} text`));
			assert.match(text, new RegExp(`doc page ${i * 2 + 2} text`));
			for (const other of [1, 2, 3, 4, 5, 6].filter((n) => n !== i * 2 + 1 && n !== i * 2 + 2)) assert.doesNotMatch(text, new RegExp(`doc page ${other} text`), "pages of other topics stay out");
			assert.equal(placementOf(id)?.folderId, groupIdFor(setup.id));
			assert.equal(placementOf(id)?.order, i);
		}
		const folder = organizationV2Store.read().folders.find((f) => f.id === groupIdFor(setup.id));
		assert.equal(folder?.name, "Calculus");
		assert.equal(folder?.parentId, null);
		assert.ok(chatStore.getChat(setup.id)!.topicSplitMaterializedAt);
		const summaries = chatStore.listChats().filter((c) => c.replacesChatId === setup.id);
		assert.ok(summaries.every((s) => s.dormant && s.studyGroupId === groupIdFor(setup.id)));
		assert.ok(chatDirectory.read().chats.filter((c) => c.studyGroupId).every((c) => c.dormant === true));
	});

	it("names the distinct origin documents, and the model reads the same segment as before", () => {
		const paged = (sourceId: string, fromPage: number) => ({ kind: "pages" as const, sourceId, fromPage, toPage: fromPage });
		const commit: SplitCommit = { subject: "Calculus", topics: [{ ...topic(1), material: [paged("src_more", 1), paged("src_doc", 1), paged("src_more", 2)] }] };
		const setup = preparationChat(commit);
		const morePath = path.join(PATHS.materials, "src_more.md");
		fs.writeFileSync(morePath, PAGES("more"), "utf-8");
		const file = path.join(PATHS.chats, `${setup.id}.json`);
		const raw = JSON.parse(fs.readFileSync(file, "utf-8")) as { sourceDocuments: unknown[] };
		raw.sourceDocuments.push({ sourceId: "src_more", name: "exercises.pdf", path: morePath });
		fs.writeFileSync(file, JSON.stringify(raw));

		const outcome = materializeSplit(setup.id);
		assert.ok(outcome.ok);
		const documents = chatStore.getChat(outcome.firstChatId)!.sourceDocuments!;
		assert.deepEqual(documents[0]!.originNames, ["exercises.pdf", "calculus.pdf"]);
		const before = documents.map(({ originNames: _originNames, ...doc }) => doc);
		for (const kind of ["prober", "teacher", "practice"] as const) {
			const segment = sourceDocumentsSegment(documents, { kind, maxTopics: 5 })!;
			assert.equal(segment, sourceDocumentsSegment(before, { kind, maxTopics: 5 }));
			assert.doesNotMatch(segment, /exercises\.pdf|calculus\.pdf/);
		}
	});

	it("running again creates nothing new", () => {
		const setup = preparationChat(commitOf(3));
		materializeSplit(setup.id);
		const before = chatStore.listChats().length;
		assert.ok(materializeSplit(setup.id).ok);
		assert.equal(chatStore.listChats().length, before);
		assert.equal(organizationV2Store.read().folders.filter((f) => f.id === groupIdFor(setup.id)).length, 1);
	});

	it("keeps what the learner changed, and never recreates a chat deleted after materialization", () => {
		const setup = preparationChat(commitOf(3));
		materializeSplit(setup.id);
		const [first, second, third] = [1, 2, 3].map((n) => topicChatIdFor(setup.id, `t${n}`)) as [string, string, string];
		// The learner moves the third chat to the root and deletes the second.
		const org = organizationV2Store.read();
		organizationV2Store.write({ ...org, placements: { ...org.placements, [chatKey(third)]: { folderId: null, order: 0 } } });
		assert.ok(chatStore.deleteChat(second));
		assert.ok(materializeSplit(setup.id).ok);
		assert.equal(chatStore.getChat(second), null, "the flag keeps a deleted chat deleted");
		assert.equal(placementOf(third)?.folderId, null);

		// A retry that never saw the flag (a second device) keeps placements that already exist.
		const file = path.join(PATHS.chats, `${setup.id}.json`);
		const raw = JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, unknown>;
		delete raw.topicSplitMaterializedAt;
		fs.writeFileSync(file, JSON.stringify(raw));
		assert.ok(materializeSplit(setup.id).ok);
		assert.equal(placementOf(third)?.folderId, null, "an existing placement is respected");
		assert.equal(placementOf(first)?.folderId, groupIdFor(setup.id));
	});

	it("N=1 makes no folder and the chat takes the preparation chat's place", () => {
		const setup = preparationChat(commitOf(1));
		const org = organizationV2Store.read();
		const folderId = "folder_user";
		organizationV2Store.write({ ...org, folders: [...org.folders, { id: folderId, name: "Mine", parentId: null, order: 0, createdAt: "2026-01-01T00:00:00.000Z" }], placements: { ...org.placements, [chatKey(setup.id)]: { folderId, order: 4 } } });
		const outcome = materializeSplit(setup.id);
		assert.ok(outcome.ok);
		const child = chatStore.getChat(outcome.firstChatId)!;
		assert.equal(child.studyGroup, undefined);
		assert.equal(child.pendingStart?.topicTitle, "Topic 1");
		assert.equal(organizationV2Store.read().folders.some((f) => f.id === groupIdFor(setup.id)), false);
		assert.deepEqual(placementOf(child.id), { folderId, order: 4 });
		assert.match(fs.readFileSync(child.sourceDocuments![0]!.path, "utf-8"), /doc page 6 text/, "a whole range keeps every page");
	});

	it("N>1 nests the group in the preparation chat's folder, and an archived folder sends it to the root", () => {
		const active = preparationChat(commitOf(2));
		const archived = preparationChat(commitOf(2));
		const org = organizationV2Store.read();
		const mk = (id: string, archivedAt?: string) => ({ id, name: id, parentId: null, order: 0, createdAt: "2026-01-01T00:00:00.000Z", ...(archivedAt ? { archivedAt } : {}) });
		organizationV2Store.write({
			...org,
			folders: [...org.folders, mk("folder_active"), mk("folder_archived", "2026-01-02T00:00:00.000Z")],
			placements: { ...org.placements, [chatKey(active.id)]: { folderId: "folder_active", order: 0 }, [chatKey(archived.id)]: { folderId: "folder_archived", order: 0 } },
		});
		materializeSplit(active.id);
		materializeSplit(archived.id);
		const folders = organizationV2Store.read().folders;
		assert.equal(folders.find((f) => f.id === groupIdFor(active.id))?.parentId, "folder_active");
		assert.equal(folders.find((f) => f.id === groupIdFor(archived.id))?.parentId, null);
	});

	it("refuses a split whose pages are not in the material, creating nothing", () => {
		const bad: SplitCommit = { subject: "Calculus", topics: [topic(1, [1, 2]), topic(2, [40, 41])] };
		const setup = preparationChat(bad);
		const outcome = materializeSplit(setup.id);
		assert.equal(outcome.ok, false);
		assert.equal(topicChats(setup.id).length, 0);
		assert.equal(chatStore.getChat(setup.id)!.topicSplitMaterializedAt, undefined);
	});
});

// ─── retireSetupChat ─────────────────────────────────────────────────────────

describe("retireSetupChat", () => {
	it("completes after a crash in the middle of materialization", async () => {
		const setup = preparationChat(commitOf(3));
		const real = chatStore.createChatRecord;
		let calls = 0;
		mock.method(chatStore, "createChatRecord", (record: Parameters<typeof real>[0]) => {
			if (++calls === 3) throw new Error("simulated crash");
			return real(record);
		});
		assert.throws(() => materializeSplit(setup.id), /simulated crash/);
		assert.equal(topicChats(setup.id).length, 2);
		mock.restoreAll();

		const events: Array<{ from: string; to: string }> = [];
		const off = subscribe((event) => { if (event.type === "chat-replaced") events.push({ from: event.from, to: event.to }); });
		try {
			assert.equal(await retireSetupChat(setup.id), "retired");
		} finally { off(); }
		assert.equal(topicChats(setup.id).length, 3);
		assert.equal(chatStore.getChat(setup.id), null);
		assert.equal(placementOf(setup.id), undefined);
		assert.deepEqual(events, [{ from: setup.id, to: topicChatIdFor(setup.id, "t1") }]);
	});

	it("a turn aborted before saving the split owes nothing and creates nothing", async () => {
		const setup = preparationChat(commitOf(2), { saveSplit: false });
		assert.equal(await retireSetupChat(setup.id), "not-owed");
		assert.equal(topicChats(setup.id).length, 0);
		assert.ok(chatStore.getChat(setup.id));
		assert.equal(await retireSetupChat("chat_missing"), "not-owed");
	});

	it("waits for a running turn", async () => {
		const setup = preparationChat(commitOf(2));
		assert.ok(beginTurn(setup.id));
		try {
			assert.equal(await retireSetupChat(setup.id), "retry-later");
			assert.ok(chatStore.getChat(setup.id));
			assert.equal(topicChats(setup.id).length, 0, "nothing is created while the turn still runs");
		} finally { endTurn(setup.id); }
		assert.equal(await retireSetupChat(setup.id), "retired");
	});

	it("cancels the chat's running jobs instead of waiting for them", async () => {
		const setup = preparationChat(commitOf(2));
		const job = jobStore.createJob({ kind: "research", chatId: setup.id, toolCallId: "call-job" });
		assert.equal(await retireSetupChat(setup.id), "retired");
		assert.equal(jobStore.getJob(job.id), null, "the job record went with the chat");
		assert.equal(chatStore.getChat(setup.id), null);
	});

	it("retries later when the record is still present after the delete", async () => {
		const setup = preparationChat(commitOf(2));
		mock.method(chatStore, "deleteChat", () => false);
		assert.equal(await retireSetupChat(setup.id), "retry-later");
		mock.restoreAll();
		assert.equal(topicChats(setup.id).length, 2);
		assert.equal(await retireSetupChat(setup.id), "retired");
		assert.equal(topicChats(setup.id).length, 2, "the retry creates nothing twice");
	});

	it("a concurrent call shares the one retirement", async () => {
		const setup = preparationChat(commitOf(2));
		const [a, b] = await Promise.all([retireSetupChat(setup.id), retireSetupChat(setup.id)]);
		assert.deepEqual([a, b], ["retired", "retired"]);
	});

	it("startup recovery retires every chat that ends in a committed split", async () => {
		const setup = preparationChat(commitOf(2));
		await recoverTopicSplits();
		assert.equal(chatStore.getChat(setup.id), null);
		assert.equal(topicChats(setup.id).length, 2);
	});
});

// ─── the seal ────────────────────────────────────────────────────────────────

function post(chatId: string, input: unknown): Request {
	return new Request("http://test/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId, input }) });
}

function dormantChat(settings = true) {
	const { record } = chatStore.createChatRecord({
		id: nextId("chat_dormant"), title: "Dormant", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", messages: [],
		...(settings ? { settings: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } } } : {}),
		pendingStart: { topicTitle: "Limits", goal: "Understand limits.", assessment: ASSESSMENT },
	});
	return record;
}

describe("the seal", () => {
	it("a dormant chat refuses text, continue and steers; a chat with a saved split refuses them too", async () => {
		const dormant = dormantChat();
		const sealedByCommit = preparationChat(commitOf(2));
		for (const chatId of [dormant.id, sealedByCommit.id]) {
			for (const input of [{ type: "text", text: "hello" }, { type: "continue" }]) {
				const res = await handleChatRequest(post(chatId, input));
				assert.equal(res.status, 409, `${chatId} ${JSON.stringify(input)}`);
				assert.equal(((await res.json()) as { code: string }).code, "sealed");
			}
			const steer = openingGate(chatId, { type: "steers", steers: [newHandoffMessage(chatId)] });
			assert.ok(steer instanceof Response && steer.status === 409);
		}
		assert.equal(chatStore.getChat(dormant.id)!.messages.length, 0, "nothing was written");
	});

	it("the wake pump parks a sealed chat and never fires a turn", async () => {
		const dormant = dormantChat();
		let fired = 0;
		setTurnRunner(async () => { fired++; return 200; });
		void deliverJobResult(newHandoffMessage(dormant.id)).catch(() => {});
		await new Promise((resolve) => setTimeout(resolve, 300));
		assert.equal(fired, 0);
		setTurnRunner(async () => 200);
	});

	it("side chat, branch and rewind refuse a sealed chat", async () => {
		const sealed = preparationChat(commitOf(2));
		const side = await sideChats.ask(sealed.id, { text: "why?", quotes: [] });
		assert.equal(side.status, 409);
		assert.equal((await branchChatSession(sealed.id, "x")).status, 409);
		assert.equal((await rewindChatSession(sealed.id, sealed.messages[0]!.id, "delete")).status, 409);
		const dormant = dormantChat();
		assert.equal((await sideChats.ask(dormant.id, { text: "why?", quotes: [] })).status, 409);
		assert.equal((await branchChatSession(dormant.id, "x")).status, 409);
	});

	it("the poll that reads jobs retires a chat with a saved split", async () => {
		const setup = preparationChat(commitOf(2));
		listJobs(setup.id);
		for (let i = 0; i < 50 && chatStore.getChat(setup.id); i++) await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(chatStore.getChat(setup.id), null);
	});
});

describe("Session Notes of the preparation chat", () => {
	const directory = path.join(PATHS.corePluginData, "session-notes");
	const noteFile = (id: string) => path.join(directory, `${id}.md`);
	const writeNote = (id: string, text: string) => {
		fs.mkdirSync(directory, { recursive: true });
		fs.writeFileSync(noteFile(id), text);
	};

	it("are copied to the first topic chat, once, keeping what it already holds and the source", async () => {
		for (const [held, expected] of [[null, "chain rule"], ["chain rule", "chain rule"], ["mine", "mine\n\nchain rule"]] as const) {
			const setup = preparationChat(commitOf(2));
			const first = topicChatIdFor(setup.id, "t1");
			writeNote(setup.id, "chain rule");
			if (held !== null) writeNote(first, held);
			assert.equal(await retireSetupChat(setup.id), "retired");
			assert.equal(fs.readFileSync(noteFile(first), "utf-8"), expected);
			assert.equal(fs.readFileSync(noteFile(setup.id), "utf-8"), "chain rule");
		}
	});

	it("without a file the split retires and writes nothing", async () => {
		const setup = preparationChat(commitOf(2));
		assert.equal(await retireSetupChat(setup.id), "retired");
		assert.equal(fs.existsSync(noteFile(topicChatIdFor(setup.id, "t1"))), false);
	});

	it("a failed copy keeps the source and still retires the chat", async () => {
		const setup = preparationChat(commitOf(2));
		writeNote(setup.id, "keep me");
		fs.mkdirSync(noteFile(topicChatIdFor(setup.id, "t1")));
		const errors = mock.method(console, "error", () => {});
		try {
			assert.equal(await retireSetupChat(setup.id), "retired");
			assert.equal(errors.mock.callCount(), 1);
		} finally { errors.mock.restore(); }
		assert.equal(fs.readFileSync(noteFile(setup.id), "utf-8"), "keep me");
	});
});

it("a `notes` field saved by the removed panel moves with the split and survives a rewrite", async () => {
	const setup = preparationChat(commitOf(2));
	const record = chatStore.getChat(setup.id)!;
	fs.writeFileSync(path.join(PATHS.chats, `${setup.id}.json`), JSON.stringify({ ...record, notes: "old note" }));
	await retireSetupChat(setup.id);
	const first = topicChatIdFor(setup.id, "t1");
	chatStore.renameChat(first, "Renamed");
	assert.equal(chatStore.getChat(first)!.notes, "old note");
});

it("a first topic deleted before retirement: the announcement and the notes go to the same chat", async () => {
	const setup = preparationChat(commitOf(3));
	materializeSplit(setup.id);
	const [first, second] = ["t1", "t2"].map((t) => topicChatIdFor(setup.id, t)) as [string, string];
	const directory = path.join(PATHS.corePluginData, "session-notes");
	fs.mkdirSync(directory, { recursive: true });
	fs.writeFileSync(path.join(directory, `${setup.id}.md`), "keep me");
	assert.ok(chatStore.deleteChat(first));
	const targets: string[] = [];
	const off = subscribe((event) => { if (event.type === "chat-replaced") targets.push(event.to); });
	try { await retireSetupChat(setup.id); } finally { off(); }
	assert.deepEqual(targets, [second]);
	assert.equal(fs.readFileSync(path.join(directory, `${second}.md`), "utf-8"), "keep me");
});

describe("a retirement that must be retried", () => {
	it("is retried by the server with nobody polling, a bounded number of times", async () => {
		mock.timers.enable({ apis: ["setTimeout"] });
		try {
			const settle = () => new Promise((resolve) => setImmediate(resolve));
			const elapse = async (times: number) => { for (let i = 0; i < times; i++) { mock.timers.tick(60_000); for (let j = 0; j < 5; j++) await settle(); } };

			const busy = preparationChat(commitOf(2));
			beginTurn(busy.id);
			assert.equal(await retireSetupChat(busy.id), "retry-later");
			await elapse(1);
			endTurn(busy.id);
			await elapse(2);
			assert.equal(chatStore.getChat(busy.id), null, "a later attempt retires it");

			const stuck = preparationChat(commitOf(2));
			beginTurn(stuck.id);
			await retireSetupChat(stuck.id);
			await elapse(20);
			endTurn(stuck.id);
			await elapse(5);
			assert.ok(chatStore.getChat(stuck.id), "the retries are bounded");
			assert.equal(await retireSetupChat(stuck.id), "retired", "a later poll or restart still works");
		} finally { mock.timers.reset(); }
	});
});

// ─── start-lesson ────────────────────────────────────────────────────────────

function scripted(steps: FauxResponseStep[]) {
	const faux = createFauxCore({});
	faux.setResponses(steps);
	const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
	return engine;
}

async function startLesson(engine: PiEngine, chatId: string, teachingFlags: boolean[] = []): Promise<Response> {
	const ack = await handleChatRequest(post(chatId, { type: "start-lesson" }), (opts: AgentBuildOptions & { teaching: boolean }): TeachingAgent => {
		teachingFlags.push(opts.teaching);
		return createTeacherAgent(undefined, { ...opts, engine });
	});
	if (ack.status === 200) {
		const handle = runningTurn(chatId);
		if (handle) await new Response(handle.subscribe()).text();
	}
	return ack;
}

describe("start-lesson", () => {
	it("the first start writes the seed and runs the teacher; the second is refused", async () => {
		const dormant = dormantChat();
		const flags: boolean[] = [];
		const engine = scripted([() => fauxAssistantMessage("Welcome to limits.")]);
		const first = await startLesson(engine, dormant.id, flags);
		assert.equal(first.status, 200);
		assert.deepEqual(flags, [true], "the teacher is built: the seed carries probe_done");

		const saved = chatStore.getChat(dormant.id)!;
		assert.equal(saved.pendingStart, undefined);
		assert.deepEqual(saved.messages.map((m) => m.role === "custom" ? m.customType : m.role), ["topic-seed", "assistant", "toolResult", "probe-handoff", "assistant"]);
		assert.ok(hasProbeDone(saved.messages));
		assert.match(JSON.stringify(saved.messages.at(-1)), /Welcome to limits/);
		assert.equal(saved.messages[1]!.id, `topic_seed_probe_${dormant.id}`);

		const second = await startLesson(engine, dormant.id, flags);
		assert.equal(second.status, 409);
		assert.equal(((await second.json()) as { code: string }).code, "already-started");
		assert.equal(chatStore.getChat(dormant.id)!.messages.length, saved.messages.length);
	});

	it("a crash after the write-ahead, before any teacher output, is recovered by the learner's next message", async () => {
		const dormant = dormantChat();
		assert.ok(dormant.pendingStart?.assessment);
		chatStore.seedPendingChat(dormant.id, topicSeedMessages(dormant.id, { ...dormant.pendingStart, assessment: dormant.pendingStart.assessment }));
		chatStore.saveMessages(dormant.id, [...chatStore.getChat(dormant.id)!.messages, newHandoffMessage(dormant.id)]);
		listJobs(dormant.id);
		assert.equal(runningTurn(dormant.id), undefined, "nothing runs by itself");

		const ack = await handleChatRequest(post(dormant.id, { type: "text", text: "inizia" }), (opts: AgentBuildOptions & { teaching: boolean }): TeachingAgent => {
			assert.equal(opts.teaching, true);
			return createTeacherAgent(undefined, { ...opts, engine: scripted([() => fauxAssistantMessage("Welcome to limits.")]) });
		});
		assert.equal(ack.status, 200);
		const handle = runningTurn(dormant.id);
		if (handle) await new Response(handle.subscribe()).text();
		assert.match(JSON.stringify(chatStore.getChat(dormant.id)!.messages.at(-1)), /Welcome to limits/);
	});

	it("a subscription provider without background consent still starts: the 403 is for automatic steers only", () => {
		const chat = dormantChat();
		const refusal = (input: Parameters<typeof providerRefusal>[1]) => providerRefusal(chat.id, input, false, "chatgpt");
		assert.equal(refusal({ type: "steers", steers: [newHandoffMessage(chat.id)] })?.status, 403);
		assert.notEqual(refusal({ type: "start-lesson" })?.status, 403);
	});

	it("seedPendingChat is one atomic step that only a dormant chat accepts", () => {
		const dormant = dormantChat();
		assert.equal(chatStore.seedPendingChat(dormant.id, [newUserMessage("seed")]), "seeded");
		assert.equal(chatStore.getChat(dormant.id)!.pendingStart, undefined);
		assert.equal(chatStore.seedPendingChat(dormant.id, [newUserMessage("again")]), "not-dormant");
		assert.equal(chatStore.seedPendingChat("chat_missing", []), "missing");
		assert.equal(chatStore.getChat(dormant.id)!.messages.length, 1);
	});
});

// ─── store contracts ─────────────────────────────────────────────────────────

describe("store", () => {
	it("createChatRecord never overwrites and announces only a real creation", () => {
		const events: string[] = [];
		const off = subscribe((event) => { if (event.type === "chats-changed") events.push("changed"); });
		try {
			const dormant = dormantChat();
			assert.equal(events.length, 1);
			const again = chatStore.createChatRecord({ ...dormant, title: "Overwrite?" });
			assert.equal(again.created, false);
			assert.equal(again.record.title, "Dormant");
			assert.equal(events.length, 1);
		} finally { off(); }
	});

	it("createChatRecord drops a pendingStart that breaks the contract", () => {
		const { record } = chatStore.createChatRecord({
			id: nextId("chat_bad"), title: "Bad", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", messages: [newUserMessage("hi")],
			pendingStart: { topicTitle: "x", goal: "y", assessment: ASSESSMENT },
		});
		assert.equal(chatStore.getChat(record.id)!.pendingStart, undefined);
	});

	it("branchChat does not copy the topic fields", () => {
		const setup = preparationChat(commitOf(2));
		materializeSplit(setup.id);
		const source = chatStore.getChat(topicChatIdFor(setup.id, "t1"))!;
		assert.ok(source.pendingStart && source.studyGroup && source.replacesChatId);
		const branch = chatStore.branchChat(source.id, "Copy", { messages: [], tree: undefined, sideChats: [] });
		const saved = chatStore.getChat(branch.id)!;
		assert.deepEqual([saved.pendingStart, saved.studyGroup, saved.replacesChatId, saved.topicSplitMaterializedAt], [undefined, undefined, undefined, undefined]);
		const fromSetup = chatStore.branchChat(setup.id, "Copy of setup", { messages: [], tree: undefined, sideChats: [] });
		assert.equal(chatStore.getChat(fromSetup.id)!.topicSplitMaterializedAt, undefined);
	});

	it("a dormant chat and a materialized preparation chat survive the file copy a sync makes", () => {
		const setup = preparationChat(commitOf(2));
		materializeSplit(setup.id);
		for (const [from, to] of [[topicChatIdFor(setup.id, "t2"), "chat_synced_topic"], [setup.id, "chat_synced_setup"]] as const) {
			const copy = { ...(JSON.parse(fs.readFileSync(path.join(PATHS.chats, `${from}.json`), "utf-8")) as Record<string, unknown>), id: to };
			fs.writeFileSync(path.join(PATHS.chats, `${to}.json`), JSON.stringify(copy));
			const original = chatStore.getChat(from)!;
			const restored = chatStore.getChat(to)!;
			assert.deepEqual(
				[restored.pendingStart, restored.studyGroup, restored.replacesChatId, restored.topicSplitMaterializedAt],
				[original.pendingStart, original.studyGroup, original.replacesChatId, original.topicSplitMaterializedAt],
			);
		}
		assert.ok(chatStore.getChat("chat_synced_topic")!.pendingStart);
		assert.ok(chatStore.getChat("chat_synced_setup")!.topicSplitMaterializedAt);
	});

	it("reads a persisted dormant topic without an assessment", () => {
		const dormant = dormantChat();
		const file = path.join(PATHS.chats, `${dormant.id}.json`);
		const saved = JSON.parse(fs.readFileSync(file, "utf-8"));
		saved.pendingStart = { topicTitle: "New", goal: "Learn" };
		fs.writeFileSync(file, JSON.stringify(saved));
		assert.deepEqual(chatStore.getChat(dormant.id)!.pendingStart, { topicTitle: "New", goal: "Learn" });
	});
});

// ─── replacementFor ──────────────────────────────────────────────────────────

describe("replacementFor", () => {
	it("is the first remaining topic chat, and null when all are gone", async () => {
		const setup = preparationChat(commitOf(3));
		await retireSetupChat(setup.id);
		const ids = [1, 2, 3].map((n) => topicChatIdFor(setup.id, `t${n}`)) as [string, string, string];
		assert.equal(replacementFor(setup.id), ids[0]);
		chatStore.deleteChat(ids[0]);
		assert.equal(replacementFor(setup.id), ids[1]);
		const org = organizationV2Store.read();
		organizationV2Store.write({ ...org, placements: { ...org.placements, [chatKey(ids[1])]: { ...org.placements[chatKey(ids[1])]!, archivedAt: "2026-02-01T00:00:00.000Z" } } });
		assert.equal(replacementFor(setup.id), ids[2], "an archived chat is skipped");
		chatStore.deleteChat(ids[1]);
		chatStore.deleteChat(ids[2]);
		assert.equal(replacementFor(setup.id), null);
		assert.equal(replacementFor("chat_unknown"), null);
	});
});
