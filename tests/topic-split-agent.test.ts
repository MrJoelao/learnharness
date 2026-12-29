/**
 * Legacy prober topic-split removal checks: the live Prober no longer exposes
 * `prepare_topic` / `split_into_topics`, no longer enforces `limitTopicOptions`
 * or `topicSplitRequired`, and `sourceDocumentsSegment` omits `splittingSection`.
 * Existing committed v2 transcripts still block `probe_done`.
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

assert.equal(process.env.NODE_ENV, "test", "Run with NODE_ENV=test; these tests must not invoke real providers.");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-topic-split-agent-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error("CLOSED: unexpected network request"); };

const { PATHS } = await import("../config.ts");
const { createProberTools } = await import("../src/agent/tools.ts");
const { CONVERSATION_TOOL_NAMES } = await import("../src/agent/teacher-agent.ts");
const { sourceDocumentsSegment } = await import("../src/agent/source-documents.ts");
const { piModels } = await import("../src/agent/models.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { handleCourseAction } = await import("../src/server/course-actions.ts");
const { organizationV2Store } = await import("../src/store/chat-organization.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { settingsStore } = await import("../src/store/settings.ts");
const { newUserMessage } = await import("../src/core/index.ts");

after(() => {
	globalThis.fetch = originalFetch;
	fs.rmSync(scratch, { recursive: true, force: true });
});

settingsStore.writeSettings({ version: 1, graph: { enabled: false } });

let seq = 0;
const nextId = (p: string) => `${p}_${++seq}`;
const ZERO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function document() {
	const file = path.join(PATHS.materials, "src_doc.md");
	fs.mkdirSync(PATHS.materials, { recursive: true });
	fs.writeFileSync(file, [1, 2, 3, 4].map((n) => `--- Page ${n} ---\npage ${n} text`).join("\n\n"));
	return { sourceId: "src_doc", name: "calculus.pdf", path: file };
}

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

const question = (values: string[]) => ({
	question: "Which topics?", multiSelect: true,
	options: values.map((value) => ({ label: `Label ${value}`, value })),
});

const answered = (offered: string[], chosen: string[]) => exchange("ask_user_question", question(offered), {
	answers: chosen.map((value, i) => ({ label: `Label ${value}`, value, index: i + 1 })),
});

describe("legacy prober topic split removed", () => {
	it("omits prepare_topic and split_into_topics from prober tools and catalog", () => {
		const tools = createProberTools({ chatId: "c", chatStore, jobStore, spawn: () => {}, deliver: () => {} });
		assert.equal("prepare_topic" in tools, false);
		assert.equal("split_into_topics" in tools, false);
		assert.equal((CONVERSATION_TOOL_NAMES as readonly string[]).includes("prepare_topic"), false);
		assert.equal((CONVERSATION_TOOL_NAMES as readonly string[]).includes("split_into_topics"), false);
	});

	it("allows probe_done even after a multiSelect t1/t2 question was answered", async () => {
		const chat = chatStore.createChat("Normal probe", undefined, [document()]);
		chatStore.saveMessages(chat.id, [newUserMessage("teach me"), ...answered(["t1", "t2"], ["t1"])]);
		const tools = createProberTools({ chatId: chat.id, chatStore, jobStore, spawn: () => {}, deliver: () => {} });
		const result = await tools.probe_done!.execute(nextId("t"), {
			assessment: { strands: [{ strand: "limits", assessment: "No prior knowledge" }] },
		});
		assert.equal((result.details as { ok: boolean }).ok, true);
	});

	it("still refuses probe_done when a legacy v2 split commit is already in the transcript", async () => {
		const chat = chatStore.createChat("Legacy split", undefined, [document()]);
		const commit = {
			subject: "Calculus",
			topics: [{
				topicId: "t1", title: "Limits", goal: "Understand limits",
				material: [{ kind: "pages", sourceId: "src_doc", fromPage: 1, toPage: 2 }],
				assessment: { strands: [{ strand: "limits", assessment: "beginner" }] },
			}],
		};
		chatStore.saveMessages(chat.id, [newUserMessage("teach me"), ...exchange("split_into_topics", { subject: "Calculus" }, { ok: true, commit })]);
		const tools = createProberTools({ chatId: chat.id, chatStore, jobStore, spawn: () => {}, deliver: () => {} });
		const result = await tools.probe_done!.execute(nextId("t"), {
			assessment: { strands: [{ strand: "limits", assessment: "No prior knowledge" }] },
		});
		assert.equal((result.details as { ok: boolean }).ok, false);
		assert.match((result.details as { error: string }).error, /split into topic chats/);
	});

	it("omits splittingSection from prober sourceDocumentsSegment while keeping outlines", () => {
		const documents = [document()];
		const prober = sourceDocumentsSegment(documents, { kind: "prober", maxTopics: 5 })!;
		const teacher = sourceDocumentsSegment(documents, { kind: "teacher", maxTopics: 5 })!;
		assert.doesNotMatch(prober, /Splitting broad material/);
		assert.doesNotMatch(prober, /split_into_topics/);
		assert.doesNotMatch(prober, /prepare_topic/);
		assert.doesNotMatch(prober, /propose the split directly/);
		assert.match(prober, /### Document outlines/);
		assert.doesNotMatch(teacher, /Splitting broad material/);
		assert.doesNotMatch(teacher, /### Document outlines/);
		assert.match(teacher, /Read the material before anything else/);
	});

	it("production prober turn exposes neither split tools nor splitting prompt nor maxTopics option cap", async () => {
		const faux = createFauxCore({});
		const provider = nextId("topic-split-removed");
		const model = { ...faux.getModel(), provider, id: "offline" };
		piModels().setProvider(createProvider({
			id: provider, models: [model], auth: { apiKey: { name: "offline", resolve: async () => ({ auth: {} }) } },
			api: { stream: faux.streamSimple, streamSimple: faux.streamSimple },
		}));
		const chat = chatStore.createChat("Calculus", undefined, [document()]);
		chatStore.saveSettings(chat.id, { model: { provider, id: model.id } });
		settingsStore.writeSettings({ version: 1, teaching: { maxTopics: 2 }, graph: { enabled: false } });

		let seenContext = "";
		faux.setResponses([
			(context: TranscriptContext) => {
				seenContext = JSON.stringify(context);
				return fauxAssistantMessage([fauxToolCall("ask_user_question", question(["t1", "t2", "t3"]), { id: nextId("call") })], { stopReason: "toolUse" });
			},
		]);

		try {
			const res = await handleChatRequest(new Request("http://test/api/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ chatId: chat.id, input: { type: "text", text: "teach me calculus" } }),
			}));
			assert.equal(res.status, 200);
			const handle = runningTurn(chat.id);
			if (handle) await new Response(handle.subscribe()).text();
		} finally {
			settingsStore.writeSettings({ version: 1, graph: { enabled: false } });
		}

		assert.doesNotMatch(seenContext, /Splitting broad material/);
		assert.doesNotMatch(seenContext, /"name":"prepare_topic"/);
		assert.doesNotMatch(seenContext, /"name":"split_into_topics"/);
		const results = chatStore.getChat(chat.id)!.messages.filter((m): m is LhMessage & ToolResultMessage => m.role === "toolResult");
		assert.equal(results.length, 0, "no maxTopics refusal — question stays open for the learner");
	});
});

it("limits the live tutor to the moved chat topic and refreshes shared course context on later turns", async () => {
	const faux = createFauxCore({});
	const provider = nextId("course-tutor");
	const model = { ...faux.getModel(), provider, id: "offline" };
	piModels().setProvider(createProvider({
		id: provider, models: [model], auth: { apiKey: { name: "offline", resolve: async () => ({ auth: {} }) } },
		api: { stream: faux.streamSimple, streamSimple: faux.streamSimple },
	}));
	const chat = chatStore.createChat("Product rule");
	chatStore.saveMessages(chat.id, [newUserMessage("I know basic derivatives.")]);
	chatStore.saveSettings(chat.id, { model: { provider, id: model.id } });
	const courseAction = (body: object | FormData) => handleCourseAction(new Request("http://test/api/courses", {
		method: "POST",
		...(body instanceof FormData ? { body } : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
	}));
	const created = await courseAction({ action: "create", requestId: "55555555-5555-4555-8555-555555555555", name: "Calculus" });
	assert.equal(created.status, 200);
	const { id } = await created.json() as { id: string };
	assert.equal((await courseAction({ action: "move-chat", courseId: id, chatId: chat.id })).status, 200);
	assert.equal((await courseAction({ action: "instructions", courseId: id, instructions: "Use short examples with simple notation." })).status, 200);
	const files = new FormData();
	files.set("courseId", id);
	files.set("files", new File(["# Differentiating a product"], "course-notes.md"));
	assert.equal((await courseAction(files)).status, 200);
	const source = organizationV2Store.read().folders.find((folder) => folder.id === id)?.course?.sources[0];
	assert.ok(source);

	async function tutorPrompt(text: string) {
		let prompt = "";
		faux.setResponses([(context: TranscriptContext) => {
			prompt = JSON.stringify(context);
			return fauxAssistantMessage("Let's work it out.");
		}]);
		const response = await handleChatRequest(new Request("http://test/api/chat", {
			method: "POST", headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ chatId: chat.id, input: { type: "text", text } }),
		}));
		assert.equal(response.status, 200);
		const handle = runningTurn(chat.id);
		if (handle) await new Response(handle.subscribe()).text();
		return prompt;
	}

	const moved = await tutorPrompt("Explain this rule.");
	assert.match(moved, /Stay within this lesson: Product rule/);
	assert.match(moved, /Use short examples with simple notation/);
	assert.match(moved, /course-notes\.md/);
	assert.equal((await courseAction({ action: "remove-source", courseId: id, sourceId: source.sourceId, affectedChatIds: [] })).status, 200);
	assert.doesNotMatch(await tutorPrompt("Can we do one more?"), /course-notes\.md/);
	assert.equal((await courseAction({ action: "remove-chat", courseId: id, chatId: chat.id })).status, 200);
	assert.doesNotMatch(await tutorPrompt("Let's review."), /## Course lesson|Use short examples with simple notation/);
});
