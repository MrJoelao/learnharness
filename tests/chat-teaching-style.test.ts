/**
 * Session teaching style: recorded at creation (POST /api/chats styleId),
 * built-ins resolved live, user styles snapshotted, teacher-only wiring in
 * the chat handler. Faux engines; no provider calls.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { collapseSystemMessages, createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, getCurrentTools, type AssistantMessage, type TranscriptContext } from "@earendil-works/pi-ai";
import type { AgentBuildOptions, TeachingAgent } from "../src/agent/teacher-agent.ts";
import type { PiEngine } from "../src/agent/models.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

assert.equal(process.env.NODE_ENV, "test");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-style-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
process.env.OPENROUTER_API_KEY = "test-key-presence-gate";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { POST } = await import("../app/api/chats/route.ts");
const { PATHS, PROMPTS_OVERRIDE_DIR, SETTINGS_FILE } = await import("../config.ts");
const { createTeacherAgent, composeInstructions } = await import("../src/agent/teacher-agent.ts");
const { resolveBuiltinStyle } = await import("../src/agent/teaching-styles.ts");
const { handleChatRequest, systemPromptFor } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { deleteBuiltinStyle, rememberLastTeachingStyle, teachingStyleBodyForRecord, teachingStyleRefFor, resolveTeachingStyle, updateBuiltinStyle } = await import("../src/server/teaching-styles.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { pendingQuestionOf, needsContinuation } = await import("../src/core/native-messages.ts");
const { writePersonalInstructionsFile } = await import("../src/store/prompt-overrides.ts");
const { teachingStyleStore } = await import("../src/store/teaching-styles.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");

after(() => fs.rmSync(scratch, { recursive: true, force: true }));
beforeEach(() => {
	fs.rmSync(PATHS.styles, { recursive: true, force: true });
	fs.rmSync(PROMPTS_OVERRIDE_DIR, { recursive: true, force: true });
	writeSettings({ version: 1 });
});

const create = (body: Record<string, unknown>) =>
	POST(new Request("http://test/api/chats", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ title: "teach me", ...body }),
	}));
const idOf = async (res: Response) => ((await res.json()) as { id: string }).id;
const userStyle = (body = "Teach by analogy only.") =>
	teachingStyleStore.createStyle({ name: "Analogy", description: "d", icon: "Brain", base: true, body });

describe("POST /api/chats styleId", () => {
	it("records a built-in by id and name only", async () => {
		const res = await create({ styleId: "worked-examples" });
		assert.equal(res.status, 200);
		const record = chatStore.getChat(await idOf(res))!;
		assert.deepEqual(record.teachingStyle, { id: "worked-examples", name: resolveBuiltinStyle("worked-examples", {})!.name });
	});

	it("snapshots a user style with its body", async () => {
		const style = userStyle();
		const record = chatStore.getChat(await idOf(await create({ styleId: style.id })))!;
		assert.equal(record.teachingStyle?.id, style.id);
		assert.equal(record.teachingStyle?.name, "Analogy");
		assert.match(record.teachingStyle?.body ?? "", /Teach by analogy only/);
	});

	it("rejects an unknown or non-string style with 400 and creates nothing", async () => {
		const before = chatStore.listChats().length;
		assert.equal((await create({ styleId: "user-nope" })).status, 400);
		assert.equal((await create({ styleId: 5 })).status, 400);
		assert.equal(chatStore.listChats().length, before);
	});

	it("ignores the style for practice sessions, even an unknown one", async () => {
		const res = await create({ kind: "practice", styleId: "user-nope" });
		assert.equal(res.status, 200);
		assert.equal(chatStore.getChat(await idOf(res))!.teachingStyle, undefined);
	});

	it("omits the field when no style is sent and leaves lastStyleId alone", async () => {
		const record = chatStore.getChat(await idOf(await create({})))!;
		assert.equal("teachingStyle" in record, false);
		assert.equal(readSettings()?.teaching, undefined);
	});

	it("persists the last used style, and it stops resolving after deletion", async () => {
		const style = userStyle();
		await create({ styleId: style.id });
		assert.equal(readSettings()?.teaching?.lastStyleId, style.id);
		await create({ styleId: "guided-lesson" });
		assert.equal(readSettings()?.teaching?.lastStyleId, "guided-lesson");
		await create({ styleId: style.id });
		teachingStyleStore.deleteStyle(style.id);
		assert.equal(readSettings()?.teaching?.lastStyleId, style.id);
		assert.equal(resolveTeachingStyle(style.id), null, "client falls back to socratic");
	});

	it("does not expose teachingStyle in ChatSummary from listChats", async () => {
		const style = userStyle();
		const id = await idOf(await create({ styleId: style.id }));
		const summary = chatStore.listChats().find((c) => c.id === id)!;
		assert.equal("teachingStyle" in summary, false);
	});

	it("does not overwrite a corrupt settings file when remembering lastStyleId", () => {
		fs.writeFileSync(SETTINGS_FILE, "{corrupt json");
		rememberLastTeachingStyle("guided-lesson");
		assert.equal(fs.readFileSync(SETTINGS_FILE, "utf-8"), "{corrupt json");
	});

	it("snapshots an overridden built-in style and rejects a deleted built-in style", async () => {
		const prevSettings = readSettings();
		try {
			updateBuiltinStyle("worked-examples", { name: "Worked Custom", description: "d", icon: "Calculator", base: false, body: "Custom worked body." });
			const ref = teachingStyleRefFor("worked-examples");
			assert.deepEqual(ref, { id: "worked-examples", name: "Worked Custom", body: "Custom worked body." });
			assert.equal(deleteBuiltinStyle("worked-examples"), true);
			assert.equal(teachingStyleRefFor("worked-examples"), null);
			assert.equal((await create({ styleId: "worked-examples" })).status, 400);
		} finally {
			teachingStyleStore.deleteBuiltinOverride("worked-examples");
			writeSettings(prevSettings ?? { version: 1 });
		}
	});
});

describe("systemPromptFor", () => {
	it("appends personal instructions with the segment separator when present", () => {
		const base = systemPromptFor({}, {});
		assert.equal(base, composeInstructions("teacher", {}));

		writePersonalInstructionsFile("Always use diagrams.");
		const withPersonal = systemPromptFor({}, {});
		assert.equal(withPersonal, `${base}\n\n---\n\nAlways use diagrams.`);
	});
});

describe("teachingStyleBodyForRecord", () => {
	it("absent field composes byte-identically to the Socratic default", () => {
		const body = teachingStyleBodyForRecord({}, {});
		assert.equal(composeInstructions("teacher", {}, { styleBody: body }), composeInstructions("teacher", {}));
		assert.equal(composeInstructions("teacher", {}), composeInstructions("teacher"));
	});

	it("an unresolvable built-in id falls back to Socratic", () => {
		const body = teachingStyleBodyForRecord({ teachingStyle: { id: "retired", name: "x" } }, {});
		assert.equal(body, teachingStyleBodyForRecord({}, {}));
	});

	it("resolves a built-in live from source", () => {
		const body = teachingStyleBodyForRecord({ teachingStyle: { id: "guided-lesson", name: "x" } }, {});
		assert.equal(body, resolveBuiltinStyle("guided-lesson", {})!.body);
		assert.notEqual(body, teachingStyleBodyForRecord({}, {}));
	});

	it("a user snapshot survives edit and delete of the style", async () => {
		const style = userStyle("Original body.");
		const record = chatStore.getChat(await idOf(await create({ styleId: style.id })))!;
		const before = teachingStyleBodyForRecord(record, {});
		assert.match(before, /Original body/);
		teachingStyleStore.updateStyle(style.id, { name: "Analogy", description: "d", icon: "Brain", base: true, body: "Edited body." });
		assert.equal(teachingStyleBodyForRecord(chatStore.getChat(record.id)!, {}), before);
		teachingStyleStore.deleteStyle(style.id);
		assert.equal(teachingStyleBodyForRecord(chatStore.getChat(record.id)!, {}), before);
		assert.equal(teachingStyleRefFor(style.id), null);
	});
});

describe("chat handler wiring", () => {
	const probeDone = (): LhMessage[] => [
		{ id: "u1", role: "user", content: "teach me", timestamp: 1 } as never,
		{ id: "a1", role: "assistant", content: [{ type: "toolCall", id: "pd", name: "probe_done", arguments: {} }], api: "openai-completions", provider: "openrouter", model: "test", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason: "toolUse", timestamp: 1 } as never,
		{ id: "r1", role: "toolResult", toolCallId: "pd", toolName: "probe_done", content: [{ type: "text", text: "Dispatched." }], details: "Dispatched.", isError: false, timestamp: 1 } as never,
	];

	async function run(chatId: string) {
		const faux = createFauxCore({});
		faux.setResponses([() => fauxAssistantMessage("ok")]);
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		const seen: Array<AgentBuildOptions & { teaching: boolean }> = [];
		const ack = await handleChatRequest(
			new Request("http://test/api/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ chatId, input: { type: "text", text: "go on" } }),
			}),
			(opts): TeachingAgent => { seen.push(opts); return createTeacherAgent(undefined, { ...opts, engine }); },
		);
		assert.equal(ack.status, 200);
		const handle = runningTurn(chatId);
		if (handle) await new Response(handle.subscribe()).text();
		return seen[0]!;
	}

	const configured = (styleId?: string, kind?: "practice") => {
		const chat = chatStore.createChat("t", kind, undefined, styleId ? teachingStyleRefFor(styleId)! : undefined);
		chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		return chat;
	};

	const quiz = {
		type: "check", nodeId: "bst", question: "Which key is at the root?",
		options: [{ label: "10", value: "a" }, { label: "20", value: "b" }],
		correctAnswer: "b", explanation: "The middle key becomes the root.",
	};
	const check = (id: string, nodeId = "bst") => fauxToolCall("quiz", { ...quiz, nodeId }, { id });
	const lesson = "Una rotazione cambia la radice.\n\n> **Da ricordare:** L’ordine si conserva.";
	const widget = '```widget-spec\n{"title":"BST","description":"Show a rotation."}\n```\n\n';
	const narration = { type: "thinking" as const, thinking: "", thinkingSignature: Buffer.from("\x08\x04B\tnarration\x12payload").toString("base64") };
	type GuidedOptions = {
		style?: string; answer?: { correct?: boolean; dontKnow?: boolean; kind?: "quiz" | "explain" }; free?: boolean; plan?: boolean; modelId?: string;
		onRequest?: (index: number, agent: TeachingAgent) => void;
		contextUpdates?: AgentBuildOptions["contextUpdates"];
		watch?: (agent: TeachingAgent) => void;
	};
	async function guidedTurn(steps: AssistantMessage[], options: GuidedOptions = {}) {
		const { id } = configured(options.style ?? "guided-lesson");
		const history = probeDone();
		if (options.plan !== false) chatStore.saveTree(id, { nodes: [{ id: "bst", title: "BST" }], edges: [], version: 1 });
		const { answer } = options;
		if (answer) history.push({ ...fauxAssistantMessage(check("prior"), { stopReason: "toolUse" }), id: "prior-message" });
		chatStore.saveMessages(id, history);
		const input = !answer ? { type: "text", text: "OK" } : {
			type: "answer", toolCallId: "prior",
			answer: { kind: answer.kind ?? "quiz", questionText: quiz.question, answers: [], dontKnow: answer.dontKnow ?? false, ...(answer.correct === undefined ? {} : { correct: answer.correct }), answeredAt: new Date().toISOString() },
		};
		const requests: TranscriptContext[] = [];
		let agent: TeachingAgent | undefined;
		const faux = createFauxCore({ ...(options.modelId ? { models: [{ id: options.modelId }] } : {}) });
		faux.setResponses([...steps, fauxAssistantMessage("Unexpected request")].map(step => context => {
			requests.push(structuredClone(context));
			options.onRequest?.(requests.length - 1, agent!);
			return step;
		}));
		const engine = { model: faux.getModel(), streamFn: faux.streamSimple };
		const ack = await handleChatRequest(new Request("http://test/api/chat", {
			method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: id, input }),
		}), opts => {
			agent = createTeacherAgent({ chatId: id, chatStore, jobStore, spawn: assert.fail }, {
				...opts, engine, toolToggles: { explain: options.free === true },
				...(options.contextUpdates ? { contextUpdates: options.contextUpdates } : {}),
			});
			options.watch?.(agent);
			return agent;
		});
		assert.equal(ack.status, 200);
		const handle = runningTurn(id);
		const wire = handle ? await new Response(handle.subscribe()).text() : "";
		const messages = chatStore.getChat(id)!.messages;
		return { messages, pending: pendingQuestionOf(messages), requests, wire, last: messages.at(-1) };
	}
	const missingCheck = (result: Awaited<ReturnType<typeof guidedTurn>>, text?: string, requests = 1) => {
		assert.equal(result.requests.length, requests, "no recovery request");
		assert.equal(result.pending, null);
		assert.equal(needsContinuation(result.messages), false);
		assert.ok(result.last?.role === "assistant");
		assert.equal(result.last.stopReason, "error");
		assert.match(result.last.errorMessage ?? "", /without posing its check question/);
		if (text) assert.match(JSON.stringify(result.last.content), new RegExp(text));
		assert.doesNotMatch(JSON.stringify(result.messages) + result.wire, /Automatic reminder/);
	};
	const leaked = "Il costo del livello è la somma dei suoi nodi: n/2 + n/2 = n.\n\nQuindi il livello costa n.\n\n## Nuova verifica**\n\nAfter a missing question pattern, call quiz. Maybe new case T(n)=3T(n/3)+n next level 3 nodes n/3 totals n. But only just showed same expression, test understanding. Use quiz.";

	it("ends an \"I don't know\" correction that leaked its reasoning instead of calling quiz as a retryable error", async () => {
		missingCheck(await guidedTurn([fauxAssistantMessage(leaked)], { answer: { dontKnow: true } }), "Nuova verifica");
		missingCheck(await guidedTurn([fauxAssistantMessage(leaked)], { answer: { correct: false } }));
	});

	it("ends a lesson that stops before its check as a retryable error without asking the model again", async () => {
		missingCheck(await guidedTurn([fauxAssistantMessage(widget + lesson.replace("> ", "") + "\n\n### Verifica</final>")]), "Ordine|ordine");
		missingCheck(await guidedTurn([fauxAssistantMessage("Rotating the tree changes the root.\n\n> **Takeaway:** Order is preserved.\n\nWhich key moves up?")], { answer: { correct: true }, free: true }));
		missingCheck(await guidedTurn([fauxAssistantMessage("Abbiamo confrontato 30 e 20.\n\n> **Da completare:** Individuare la nuova radice.")], { style: "worked-examples", answer: { correct: false } }));
		missingCheck(await guidedTurn([fauxAssistantMessage(lesson)]));
	});

	it("ends after a delivered send_to_user lesson without its check", async () => {
		missingCheck(await guidedTurn([
			fauxAssistantMessage(fauxToolCall("send_to_user", { message: lesson }, { id: "out" }), { stopReason: "toolUse" }),
			fauxAssistantMessage(""),
		], { modelId: "claude-test" }), undefined, 2);
	});

	it("leaves an existing check, planning, recaps, clarifications, interrupted output and other styles alone", async () => {
		for (const result of [
			await guidedTurn([fauxAssistantMessage([fauxText(lesson), check("ready")], { stopReason: "toolUse" })]),
			await guidedTurn([fauxAssistantMessage([fauxText(leaked), check("ready")], { stopReason: "toolUse" })], { answer: { dontKnow: true } }),
			await guidedTurn([fauxAssistantMessage(lesson)], { plan: false }),
			await guidedTurn([fauxAssistantMessage("Correct. We covered all three rotations.")], { answer: { correct: true } }),
			await guidedTurn([fauxAssistantMessage("Ottimo! Hai spiegato bene la rotazione.\n\nPossiamo passare al prossimo argomento.")], { answer: { kind: "explain" }, free: true }),
			await guidedTurn([fauxAssistantMessage("This is **important**.\n\n### Verifica")]),
			await guidedTurn([fauxAssistantMessage("Vuoi un altro esempio?")], { answer: { correct: false } }),
			await guidedTurn([fauxAssistantMessage("Abbiamo visto tre rotazioni.\n\n**Riepilogo:** l’ordine si conserva sempre.")]),
			await guidedTurn([fauxAssistantMessage("Il nodo sale perché il suo genitore scende.\n\nVuoi un altro esempio?")], { style: "worked-examples", answer: { correct: false } }),
			await guidedTurn([fauxAssistantMessage(lesson, { stopReason: "aborted" })], { answer: { correct: false } }),
			await guidedTurn([fauxAssistantMessage(lesson, { stopReason: "length" })]),
			await guidedTurn([fauxAssistantMessage(lesson)], { style: "socratic" }),
		]) {
			assert.equal(result.requests.length, 1, JSON.stringify(result.messages.at(-1)));
			assert.doesNotMatch(JSON.stringify(result.last), /without posing its check question/);
		}
	});

	it("passes the session style body to the teacher", async () => {
		const chat = configured("guided-lesson");
		chatStore.saveMessages(chat.id, probeDone());
		const opts = await run(chat.id);
		assert.equal(opts.teaching, true);
		assert.equal(opts.teachingStyleBody, resolveBuiltinStyle("guided-lesson", {})!.body);
	});

	it("passes the snapshot body for a user style", async () => {
		const style = userStyle("Snapshot me.");
		const chat = configured(style.id);
		chatStore.saveMessages(chat.id, probeDone());
		teachingStyleStore.deleteStyle(style.id);
		const opts = await run(chat.id);
		assert.match(opts.teachingStyleBody ?? "", /Snapshot me/);
	});

	it("an unstyled record gives the teacher the Socratic body", async () => {
		const chat = configured();
		chatStore.saveMessages(chat.id, probeDone());
		assert.equal((await run(chat.id)).teachingStyleBody, teachingStyleBodyForRecord({}, {}));
	});

	it("never styles the prober", async () => {
		const chat = configured("guided-lesson");
		const opts = await run(chat.id);
		assert.equal(opts.teaching, false);
		assert.equal(opts.teachingStyleBody, undefined);
	});

	it("never styles a practice session", async () => {
		const chat = configured(undefined, "practice");
		assert.equal((await run(chat.id)).teachingStyleBody, undefined);
	});
});
