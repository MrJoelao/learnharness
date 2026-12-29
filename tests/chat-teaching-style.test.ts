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
const { deleteBuiltinStyle, rememberLastTeachingStyle, teachingStyleBodyForRecord, teachingStyleRefFor, teachingStyleRequiresQuestion, resolveTeachingStyle, updateBuiltinStyle } = await import("../src/server/teaching-styles.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { pendingQuestionOf, needsContinuation } = await import("../src/core/native-messages.ts");
const { projectView } = await import("../src/core/view.ts");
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
	teachingStyleStore.createStyle({ name: "Analogy", description: "d", icon: "Brain", base: true, requireQuestion: false, body });

describe("POST /api/chats styleId", () => {
	it("records a built-in by id and name only", async () => {
		const res = await create({ styleId: "productive-failure" });
		assert.equal(res.status, 200);
		const record = chatStore.getChat(await idOf(res))!;
		assert.deepEqual(record.teachingStyle, { id: "productive-failure", name: resolveBuiltinStyle("productive-failure", {})!.name });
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
			updateBuiltinStyle("productive-failure", { name: "Productive Custom", description: "d", icon: "FlaskConical", base: false, requireQuestion: false, body: "Custom productive body." });
			const ref = teachingStyleRefFor("productive-failure");
			assert.deepEqual(ref, { id: "productive-failure", name: "Productive Custom", body: "Custom productive body.", requireQuestion: false });
			assert.equal(deleteBuiltinStyle("productive-failure"), true);
			assert.equal(teachingStyleRefFor("productive-failure"), null);
			assert.equal((await create({ styleId: "productive-failure" })).status, 400);
		} finally {
			teachingStyleStore.deleteBuiltinOverride("productive-failure");
			writeSettings(prevSettings ?? { version: 1 });
		}
	});

	it("supports both worked-examples and productive-failure as built-in styles", async () => {
		assert.ok(resolveTeachingStyle("worked-examples"));
		assert.ok(resolveTeachingStyle("productive-failure"));
		const workedRes = await create({ styleId: "worked-examples" });
		assert.equal(workedRes.status, 200);
		assert.equal(chatStore.getChat(await idOf(workedRes))?.teachingStyle?.id, "worked-examples");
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

	it("resolves worked-examples live from source and keeps legacy snapshots intact", () => {
		const ref = { id: "worked-examples", name: "Worked examples" };
		assert.equal(teachingStyleBodyForRecord({ teachingStyle: ref }, {}), resolveBuiltinStyle("worked-examples", {})!.body);
		assert.equal(teachingStyleRequiresQuestion(ref), true);

		const snapshot = { id: "worked-examples", name: "Worked examples", body: "Legacy override body.", requireQuestion: false };
		assert.equal(teachingStyleBodyForRecord({ teachingStyle: snapshot }, {}), "Legacy override body.");
		assert.equal(teachingStyleRequiresQuestion(snapshot), false);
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
		teachingStyleStore.updateStyle(style.id, { name: "Analogy", description: "d", icon: "Brain", base: true, requireQuestion: false, body: "Edited body." });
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
		style?: string; answer?: { correct?: boolean; dontKnow?: boolean; kind?: "quiz" | "explain" | "ask" }; free?: boolean; plan?: boolean; modelId?: string;
		/** Plan nodes: bst -> n1 -> ... (the last one is the goal); the answered check is about bst. */ nodes?: number;
		/** The plan was just presented and no check posed since (checked: a check was posed). */ planned?: boolean; checked?: boolean;
		onRequest?: (index: number, agent: TeachingAgent) => void;
		contextUpdates?: AgentBuildOptions["contextUpdates"];
		watch?: (agent: TeachingAgent) => void;
	};
	async function guidedTurn(steps: AssistantMessage[], options: GuidedOptions = {}) {
		const { id } = configured(options.style ?? "guided-lesson");
		const history = probeDone();
		const ids = ["bst", ...Array.from({ length: (options.nodes ?? 1) - 1 }, (_, i) => `n${i + 1}`)];
		if (options.plan !== false) chatStore.saveTree(id, { nodes: ids.map(node => ({ id: node, title: node })), edges: ids.slice(1).map((to, i) => ({ from: ids[i]!, to })), version: 1 });
		if (options.planned) history.push(
			{ id: "plan-call", role: "assistant", content: [{ type: "toolCall", id: "pi", name: "plan_init", arguments: {} }], api: "openai-completions", provider: "openrouter", model: "test", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason: "toolUse", timestamp: 1 } as never,
			{ id: "plan-result", role: "toolResult", toolCallId: "pi", toolName: "plan_init", content: [{ type: "text", text: "ok" }], isError: false, timestamp: 1 } as never,
			...(options.checked ? [{ ...fauxAssistantMessage(check("early"), { stopReason: "toolUse" }), id: "early-message" } as never] : []),
		);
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
	const missingCheck = (result: Awaited<ReturnType<typeof guidedTurn>>, text?: string, requests = 2) => {
		assert.equal(result.requests.length, requests, "one hidden continuation, then the error");
		assert.equal(result.pending, null);
		assert.equal(needsContinuation(result.messages), false);
		assert.ok(result.last?.role === "assistant");
		assert.equal(result.last.stopReason, "error");
		assert.match(result.last.errorMessage ?? "", /without posing its check question/);
		if (text) assert.match(JSON.stringify(result.last.content), new RegExp(text));
	};
	const untouched = (result: Awaited<ReturnType<typeof guidedTurn>>) => {
		assert.equal(result.requests.length, 1, JSON.stringify(result.messages.at(-1)));
		assert.doesNotMatch(JSON.stringify(result.last), /without posing its check question/);
	};
	const leaked = "Il costo del livello è la somma dei suoi nodi.\n\n## Nuova verifica**\n\nAfter a missing question pattern, call quiz. Use quiz.";

	it("ends a miss or an \"I don't know\" that stops on plain text as a retryable error, in any language", async () => {
		missingCheck(await guidedTurn([fauxAssistantMessage(leaked), fauxAssistantMessage(leaked)], { answer: { dontKnow: true } }), "Nuova verifica");
		missingCheck(await guidedTurn([fauxAssistantMessage(leaked)], { answer: { correct: false } }));
		missingCheck(await guidedTurn([fauxAssistantMessage("正解ではありません。もう一度説明します。")], { answer: { correct: false }, style: "productive-failure" }));
		missingCheck(await guidedTurn([fauxAssistantMessage(lesson)], { answer: { correct: false }, style: "socratic" }));
	});

	it("ends a right answer that only confirms while the plan still has unchecked nodes", async () => {
		missingCheck(await guidedTurn([fauxAssistantMessage("Confirmed. Next is lesson 2.")], { answer: { correct: true }, nodes: 2 }));
		missingCheck(await guidedTurn([fauxAssistantMessage(lesson)], { answer: { correct: true }, nodes: 2, style: "productive-failure" }));
		missingCheck(await guidedTurn([fauxAssistantMessage("Great.")], { answer: { correct: true }, free: true, nodes: 2 }));
	});

	it("continues a lesson that stops on plain text once, hidden, then accepts the quiz the continuation calls", async () => {
		const result = await guidedTurn([fauxAssistantMessage(lesson), fauxAssistantMessage([check("ready")], { stopReason: "toolUse" })], { answer: { correct: false } });
		assert.equal(result.requests.length, 2, "exactly one continuation request");
		assert.match(JSON.stringify(result.requests[1]), /Continue: pose the graded question this step owes by calling quiz or explain\./);
		assert.equal(result.last?.role, "assistant");
		assert.equal(result.last.stopReason, "toolUse");
		assert.doesNotMatch(JSON.stringify(result.last), /without posing its check question/);
		assert.ok(result.messages.some(message => message.role === "assistant" && JSON.stringify(message.content).includes("Una rotazione")), "the first prose stays delivered");
		const continuation = result.messages.find(message => (message as { customType?: string }).customType === "check-continuation") as { display?: boolean } | undefined;
		assert.equal(continuation?.display, false);
		assert.doesNotMatch(JSON.stringify(projectView(result.messages)), /Continue: pose the graded question/);
	});

	it("ends the lesson that should follow the plan when it stops on plain text", async () => {
		missingCheck(await guidedTurn([fauxAssistantMessage("Let's begin with the first lesson.")], { planned: true }));
	});

	it("ends after a delivered send_to_user lesson without its check", async () => {
		missingCheck(await guidedTurn([
			fauxAssistantMessage(fauxToolCall("send_to_user", { message: lesson }, { id: "out" }), { stopReason: "toolUse" }),
			fauxAssistantMessage(""),
		], { answer: { correct: true }, nodes: 2, modelId: "claude-test" }), undefined, 3);
	});

	it("leaves an existing check, planning, recaps, free chat, interrupted output and a style without requireQuestion alone", async () => {
		for (const result of [
			await guidedTurn([fauxAssistantMessage([fauxText(lesson), check("ready")], { stopReason: "toolUse" })], { answer: { correct: true }, nodes: 2 }),
			await guidedTurn([fauxAssistantMessage([fauxText(leaked), check("ready")], { stopReason: "toolUse" })], { answer: { dontKnow: true } }),
			await guidedTurn([fauxAssistantMessage(lesson)], { plan: false }),
			await guidedTurn([fauxAssistantMessage("Correct. We covered all three rotations.")], { answer: { correct: true } }),
			await guidedTurn([fauxAssistantMessage("Ottimo! Hai spiegato bene la rotazione.")], { answer: { kind: "explain", correct: true }, free: true }),
			await guidedTurn([fauxAssistantMessage("What would you like to know?")]),
			await guidedTurn([fauxAssistantMessage("Say more.")], { answer: { kind: "ask" }, nodes: 2 }),
			await guidedTurn([fauxAssistantMessage("Because the plan builds up.")], { planned: true, checked: true }),
			await guidedTurn([fauxAssistantMessage(lesson, { stopReason: "aborted" })], { answer: { correct: false } }),
			await guidedTurn([fauxAssistantMessage(lesson, { stopReason: "length" })], { answer: { correct: false } }),
		]) untouched(result);
	});

	it("runs the check-owed safety net for a style with requireQuestion, not for a style without it", async () => {
		const on = teachingStyleStore.createStyle({ name: "Ask me", description: "d", icon: "Brain", base: true, requireQuestion: true, body: "Teach." });
		const off = teachingStyleStore.createStyle({ name: "Tell me", description: "d", icon: "Brain", base: true, requireQuestion: false, body: "Teach." });
		missingCheck(await guidedTurn([fauxAssistantMessage(lesson)], { answer: { correct: false }, style: on.id }));
		untouched(await guidedTurn([fauxAssistantMessage(lesson)], { answer: { correct: false }, style: off.id }));
	});

	it("reads requireQuestion from the snapshot, or from the built-in file for an unedited built-in", () => {
		assert.equal(teachingStyleRequiresQuestion({ id: "guided-lesson", name: "x" }), true);
		assert.equal(teachingStyleRequiresQuestion({ id: "user-old-0001", name: "x", body: "old snapshot" }), false);
		assert.equal(teachingStyleRequiresQuestion({ id: "user-new-0001", name: "x", body: "new snapshot", requireQuestion: true }), true);
		assert.equal(teachingStyleRequiresQuestion(undefined), true, "no record style reads as Socratic, like its body");
		assert.equal(teachingStyleRequiresQuestion({ id: "stale-builtin-id", name: "x" }), true, "stale built-in id reads as Socratic, like its body");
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
