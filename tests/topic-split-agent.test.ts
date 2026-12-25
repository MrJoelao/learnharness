/**
 * Phase 3 (agent): the prober's topic-split tools, their stop rule and prompt,
 * and one full turn through the production wiring down to the created chats.
 * Scripted faux models and a scratch data dir: no real providers, no user data.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import {
	createFauxCore,
	createProvider,
	fauxAssistantMessage,
	fauxToolCall,
	type AssistantMessage,
	type JsonObject,
	type ToolResultMessage,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { SplitCommit } from "../src/core/topic-split.ts";

assert.equal(process.env.NODE_ENV, "test", "Run with NODE_ENV=test; these tests must not invoke real providers.");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-topic-split-agent-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error("CLOSED: unexpected network request"); };

const { PATHS } = await import("../config.ts");
const { createProberTools } = await import("../src/agent/tools.ts");
const { sourceDocumentsSegment } = await import("../src/agent/source-documents.ts");
const { piModels } = await import("../src/agent/models.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { settingsStore } = await import("../src/store/settings.ts");
const { organizationV2Store } = await import("../src/store/chat-organization.ts");
const { subscribe } = await import("../src/core/events.ts");
const { chatKey } = await import("../src/core/organization.ts");
const { newUserMessage } = await import("../src/core/index.ts");
const { committedSplit } = await import("../src/core/topic-split.ts");
const { groupIdFor, topicChatIdFor, topicMaterialIdFor } = await import("../src/server/topic-split.ts");

after(() => {
	globalThis.fetch = originalFetch;
	fs.rmSync(scratch, { recursive: true, force: true });
});

settingsStore.writeSettings({ version: 1, graph: { enabled: false } });

// ─── builders ────────────────────────────────────────────────────────────────

let seq = 0;
const nextId = (p: string) => `${p}_${++seq}`;
const ZERO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function document() {
	const file = path.join(PATHS.materials, "src_doc.md");
	fs.mkdirSync(PATHS.materials, { recursive: true });
	fs.writeFileSync(file, [1, 2, 3, 4].map((n) => `--- Page ${n} ---\npage ${n} text`).join("\n\n"));
	return { sourceId: "src_doc", name: "calculus.pdf", path: file };
}

const prepareArgs = (n: number) => ({
	topicId: `t${n}`, title: `Topic ${n}`, goal: `Goal ${n}`,
	material: [{ kind: "pages", sourceId: "src_doc", fromPage: n * 2 - 1, toPage: n * 2 }],
	assessment: { strands: [{ strand: "limits", assessment: "knows slopes" }] },
});

const question = (values: string[]) => ({
	question: "Which topics?", multiSelect: true,
	options: values.map((value) => ({ label: `Label ${value}`, value })),
});

/** An assistant call plus its saved result. */
function exchange(name: string, args: JsonObject, details: unknown): LhMessage[] {
	const id = nextId("call");
	const assistant: LhMessage & AssistantMessage = {
		id: nextId("a"), role: "assistant", api: "faux", provider: "synthetic", model: "m", stopReason: "toolUse", timestamp: 0, usage: ZERO_USAGE,
		content: [{ type: "toolCall", id, name, arguments: args }],
	};
	const result: LhMessage & ToolResultMessage = {
		id: nextId("r"), role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: "ok" }],
		details: details as ToolResultMessage["details"], isError: false, timestamp: 0,
	};
	return [assistant, result];
}

const answered = (offered: string[], chosen: string[]) => exchange("ask_user_question", question(offered), {
	answers: chosen.map((value, i) => ({ label: `Label ${value}`, value, index: i + 1 })),
});

/** The tools over a saved transcript, with a mutable live tail. */
function toolSet(saved: LhMessage[]) {
	const doc = document();
	const chat = chatStore.createChat("Prepare", undefined, [doc]);
	chatStore.saveMessages(chat.id, [newUserMessage("teach me"), ...saved]);
	const live: LhMessage[] = [];
	const tools = createProberTools({
		chatId: chat.id, chatStore, jobStore, spawn: () => {}, deliver: () => {},
		topicSplit: { chatId: chat.id, chatStore, sourceDocuments: [doc], maxTopics: 8, liveMessages: () => live },
	});
	return {
		tools,
		live,
		async run(name: string, args: unknown) {
			const result = await tools[name]!.execute(nextId("t"), args as never);
			return result.details as { ok: boolean; error?: string; commit?: SplitCommit };
		},
		/** Run a tool and add its exchange to the live tail, as the loop does. */
		async runLive(name: string, args: JsonObject) {
			const details = await this.run(name, args);
			live.push(...exchange(name, args, details));
			return details;
		},
	};
}

// ─── the tools ───────────────────────────────────────────────────────────────

describe("topic split tools", () => {
	it("exist only with a topicSplit context", () => {
		const plain = createProberTools({ chatId: "c", chatStore, jobStore, spawn: () => {}, deliver: () => {} });
		assert.equal("prepare_topic" in plain || "split_into_topics" in plain, false);
	});

	it("allows probe_done when no topic split is needed", async () => {
		const set = toolSet([]);
		const result = await set.run("probe_done", { assessment: { strands: [{ strand: "limits", assessment: "No prior knowledge" }] } });
		assert.equal(result.ok, true);
	});

	it("allows probe_done after the learner chooses no topic", async () => {
		const set = toolSet(answered(["t1", "t2"], []));
		const result = await set.run("probe_done", { assessment: { strands: [{ strand: "limits", assessment: "No prior knowledge" }] } });
		assert.equal(result.ok, true);
	});

	it("refuses probe_done after chosen topics until they are split", async () => {
		const set = toolSet(answered(["t1", "t2"], ["t1"]));
		const result = await set.run("probe_done", { assessment: { strands: [{ strand: "limits", assessment: "No prior knowledge" }] } });
		assert.equal(result.ok, false);
		assert.match(result.error!, /chosen topics.*split/i);
	});

	it("prepare_topic needs an answered topic question and a chosen id", async () => {
		const unasked = toolSet([]);
		assert.match((await unasked.run("prepare_topic", prepareArgs(1))).error!, /has not answered a topic question/);
		const chose = toolSet(answered(["t1", "t2"], ["t1"]));
		assert.match((await chose.run("prepare_topic", prepareArgs(2))).error!, /did not choose topic "t2"/);
		const beyond = { ...prepareArgs(1), material: [{ kind: "pages", sourceId: "src_doc", fromPage: 3, toPage: 9 }] };
		assert.match((await chose.run("prepare_topic", beyond)).error!, /outside the document's pages 1-4/);
		assert.equal((await chose.run("prepare_topic", prepareArgs(1))).ok, true);
	});

	it("a later probing multiSelect does not replace the topic question", async () => {
		const set = toolSet([...answered(["t1", "t2"], ["t1"]), ...answered(["a", "b"], ["b"])]);
		assert.equal((await set.runLive("prepare_topic", prepareArgs(1))).ok, true);
		assert.equal((await set.run("split_into_topics", { subject: "Calculus" })).ok, true);
	});

	it("split_into_topics refuses an inexact set and an open question, then freezes the commit", async () => {
		const set = toolSet(answered(["t1", "t2", "t3"], ["t1", "t2", "t3"]));
		await set.runLive("prepare_topic", prepareArgs(1));
		assert.match((await set.run("split_into_topics", { subject: "Calculus" })).error!, /Missing prepare_topic for chosen topics: t2, t3/);
		await set.runLive("prepare_topic", prepareArgs(2));
		await set.runLive("prepare_topic", { ...prepareArgs(1), topicId: "t3" });

		// A question posed in this batch holds only its placeholder: still open.
		const open = exchange("ask_user_question", question(["x", "y"]), null);
		set.live.push(...open);
		assert.match((await set.run("split_into_topics", { subject: "Calculus" })).error!, /still open/);
		set.live.splice(-open.length);

		// The record keeps raw arguments, so an encoded array must still count.
		const encoded = { ...prepareArgs(2), material: JSON.stringify(prepareArgs(2).material) };
		set.live.push(...exchange("prepare_topic", encoded, { ok: true }));

		const split = await set.runLive("split_into_topics", { subject: "Calculus" });
		assert.equal(split.ok, true);
		assert.deepEqual(split.commit, { subject: "Calculus", topics: [prepareArgs(1), prepareArgs(2), { ...prepareArgs(1), topicId: "t3" }] });

		assert.match((await set.run("split_into_topics", { subject: "Again" })).error!, /already recorded/);
		assert.match((await set.run("prepare_topic", prepareArgs(1))).error!, /already recorded/);
		assert.match((await set.run("probe_done", { assessment: prepareArgs(1).assessment })).error!, /split into topic chats/);
	});

	it("a concluded probe takes no topics", async () => {
		const set = toolSet([...answered(["t1", "t2"], ["t1"]), ...exchange("probe_done", {}, { ok: true })]);
		assert.match((await set.run("prepare_topic", prepareArgs(1))).error!, /already concluded/);
		assert.match((await set.run("split_into_topics", { subject: "Calculus" })).error!, /already concluded/);
	});

	it("splits in a single split_into_topics call when topics are passed inline", async () => {
		const set = toolSet(answered(["t1", "t2"], ["t1", "t2"]));
		const split = await set.runLive("split_into_topics", { subject: "Calculus", topics: [prepareArgs(1), prepareArgs(2)] });
		assert.equal(split.ok, true);
		assert.deepEqual(split.commit, { subject: "Calculus", topics: [prepareArgs(1), prepareArgs(2)] });
	});
});

describe("source documents segment", () => {
	it("adds the splitting section for the prober only", () => {
		const documents = [document()];
		const prober = sourceDocumentsSegment(documents, { kind: "prober", maxTopics: 5 })!;
		const teacher = sourceDocumentsSegment(documents, { kind: "teacher", maxTopics: 5 })!;
		assert.match(prober, /Splitting broad material/);
		assert.match(prober, /at most 5 topics/);
		assert.match(prober, /`src_doc` is calculus\.pdf/);
		assert.match(prober, /Do not describe the plan or begin the lesson before `split_into_topics` succeeds/);
		assert.match(prober, /No assistant text may appear between the learner's topic answer and a successful split/);
		assert.match(prober, /### Document outlines/);
		assert.doesNotMatch(teacher, /Splitting broad material/);
		assert.doesNotMatch(teacher, /### Document outlines/);
		assert.match(teacher, /Read the material before anything else/);
	});
});

// ─── full turns ──────────────────────────────────────────────────────────────

async function turn(chatId: string, input: unknown): Promise<void> {
	const response = await handleChatRequest(new Request("http://test/api/chat", {
		method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId, input }),
	}));
	assert.equal(response.status, 200);
	const handle = runningTurn(chatId);
	if (handle) await new Response(handle.subscribe()).text();
}

/** A faux provider registered as a real one, so the handler builds the production prober. */
function fauxChat() {
	const faux = createFauxCore({});
	const provider = nextId("topic-split-fixture");
	const model = { ...faux.getModel(), provider, id: "offline" };
	piModels().setProvider(createProvider({
		id: provider, models: [model], auth: { apiKey: { name: "offline", resolve: async () => ({ auth: {} }) } },
		api: { stream: faux.streamSimple, streamSimple: faux.streamSimple },
	}));
	const chat = chatStore.createChat("Prepare Calculus", undefined, [document()]);
	chatStore.saveSettings(chat.id, { model: { provider, id: model.id } });
	return { faux, chat };
}

const call = (name: string, args: JsonObject) => fauxToolCall(name, args, { id: nextId("call") });
const toolUse = (...calls: ReturnType<typeof call>[]) => fauxAssistantMessage(calls, { stopReason: "toolUse" });

describe("a full split turn", () => {
	it("question, then prepare and split in one batch: the chats exist and the preparation chat is gone", async () => {
		const { faux, chat } = fauxChat();
		const events: Array<{ from: string; to: string }> = [];
		const off = subscribe((event) => { if (event.type === "chat-replaced") events.push({ from: event.from, to: event.to }); });
		const prompts: string[] = [];
		const toolNames: string[] = [];
		const ask = call("ask_user_question", question(["t1", "t2"]));
		faux.setResponses([
			(context: TranscriptContext) => {
				prompts.push(JSON.stringify(context));
				toolNames.push(...["prepare_topic", "split_into_topics"].filter((name) => JSON.stringify(context).includes(`"name":"${name}"`)));
				return toolUse(ask);
			},
			toolUse(call("prepare_topic", prepareArgs(1)), call("prepare_topic", prepareArgs(2)), call("split_into_topics", { subject: "Calculus" })),
			fauxAssistantMessage("must never be requested"),
		]);

		try {
			await turn(chat.id, { type: "text", text: "teach me calculus" });
			assert.match(prompts[0]!, /Splitting broad material/);
			assert.deepEqual(toolNames, ["prepare_topic", "split_into_topics"]);
			await turn(chat.id, {
				type: "answer", toolCallId: ask.id,
				answer: {
					kind: "ask", questionText: "Which topics?", dontKnow: false, answeredAt: new Date().toISOString(),
					answers: ["t1", "t2"].map((value, i) => ({ label: `Label ${value}`, value, index: i + 1 })),
				},
			});
			for (let i = 0; i < 100 && chatStore.getChat(chat.id); i++) await new Promise((resolve) => setTimeout(resolve, 20));
		} finally { off(); }

		assert.equal(faux.getPendingResponseCount(), 1, "the clean split ends the turn");
		assert.equal(chatStore.getChat(chat.id), null);
		const ids = ["t1", "t2"].map((t) => topicChatIdFor(chat.id, t));
		assert.deepEqual(events, [{ from: chat.id, to: ids[0]! }]);
		const org = organizationV2Store.read();
		assert.equal(org.folders.find((folder) => folder.id === groupIdFor(chat.id))?.name, "Calculus");
		ids.forEach((id, order) => {
			const topicChat = chatStore.getChat(id)!;
			assert.equal(topicChat.title, `Topic ${order + 1}`);
			assert.equal(topicChat.pendingStart?.goal, `Goal ${order + 1}`);
			assert.equal(committedSplit(topicChat.messages), null);
			assert.deepEqual(org.placements[chatKey(id)], { folderId: groupIdFor(chat.id), order });
			const material = fs.readFileSync(path.join(PATHS.materials, `${topicMaterialIdFor(chat.id, `t${order + 1}`)}.md`), "utf-8");
			assert.match(material, new RegExp(`page ${order * 2 + 1} text`));
		});
	});

	for (const [label, extra] of [["a refused probe_done", () => call("probe_done", { assessment: prepareArgs(1).assessment })], ["a refused second split", () => call("split_into_topics", { subject: "Again" })]] as const) {
		it(`a split batched with ${label} is still settled`, async () => {
			const { faux, chat } = fauxChat();
			chatStore.saveMessages(chat.id, [newUserMessage("teach me"), ...answered(["t1", "t2"], ["t1"]), ...exchange("prepare_topic", prepareArgs(1), { ok: true })]);
			faux.setResponses([toolUse(call("split_into_topics", { subject: "Calculus" }), extra()), fauxAssistantMessage("must never be requested")]);
			await turn(chat.id, { type: "text", text: "go" });
			for (let i = 0; i < 100 && chatStore.getChat(chat.id); i++) await new Promise((resolve) => setTimeout(resolve, 20));
			assert.equal(faux.getPendingResponseCount(), 1, "the split ends the turn");
			assert.equal(chatStore.getChat(chat.id), null, "the preparation chat is retired");
			assert.ok(chatStore.getChat(topicChatIdFor(chat.id, "t1")));
		});
	}

	it("a topic question with more options than the maximum is refused; an ordinary one is not", async () => {
		const { faux, chat } = fauxChat();
		settingsStore.writeSettings({ version: 1, teaching: { maxTopics: 2 } });
		const ordinary = { question: "Which?", multiSelect: true, options: ["a", "b", "c"].map((value) => ({ label: value, value })) };
		faux.setResponses([toolUse(call("ask_user_question", question(["t1", "t2", "t3"]))), toolUse(call("ask_user_question", ordinary))]);
		try {
			await turn(chat.id, { type: "text", text: "teach me calculus" });
		} finally {
			settingsStore.writeSettings({ version: 1 });
		}
		const results = chatStore.getChat(chat.id)!.messages.filter((m): m is LhMessage & ToolResultMessage => m.role === "toolResult");
		assert.deepEqual(results.map((m) => m.isError), [true]);
		assert.match(JSON.stringify(results[0]!.content), /at most 2 options/);
		assert.equal(faux.getPendingResponseCount(), 0, "the ordinary question is posed and ends the turn");
	});

	it("a refused split does not end the turn", async () => {
		const { faux, chat } = fauxChat();
		faux.setResponses([toolUse(call("split_into_topics", { subject: "Calculus" })), fauxAssistantMessage("Let us probe instead.")]);
		await turn(chat.id, { type: "text", text: "teach me calculus" });
		assert.equal(faux.getPendingResponseCount(), 0);
		assert.match(JSON.stringify(chatStore.getChat(chat.id)!.messages.at(-1)), /Let us probe instead/);
	});
});
