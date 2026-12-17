/**
 * Practice problems answered through a widget: the `problem` call contract,
 * the server building the widget, the thinking input carrying the widget
 * answer, what the model reads, the projection and the export.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { Value } from "typebox/value";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-practice-widget-"));
process.env.LH_DATA_DIR = TMP_DATA;

import { createPracticeGate, problemInputObject, problemTool, type PracticeToolContext } from "../src/agent/tools/practice.ts";
import { practiceProblemWidgetProblems } from "../src/core/practice-problems.ts";
import { inputAppends, parseChatInput } from "../src/core/input-events.ts";
import { newThinkingMessage, toLlmMessages, PRACTICE_PROBLEM_TOOL, type LhMessage } from "../src/core/native-messages.ts";
import { projectView } from "../src/core/index.ts";
import { sessionMarkdown } from "../src/core/session-markdown.ts";
import { widgetCheckId } from "../src/core/widgets.ts";

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

const base = { statement: "Visit the nodes of the tree in preorder.", mode: "recall" as const, modelSolution: "A, B, D, E, C, F" };
const widget = { title: "Tree", description: "A binary tree of six nodes; clicking a node appends it to the visit list." };
const withWidget = { ...base, widget, answerFormat: "array of node ids in visit order" };
const answer = { value: ["A", "B", "D", "E", "C", "F"], summary: "A, B, D, E, C, F" };

const STAMPS = {
	api: "faux", provider: "test", model: "test-model", stopReason: "toolUse",
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
} as const;

function pose(args: object, callId = "call_p1"): LhMessage[] {
	const assistant: LhMessage & AssistantMessage = {
		id: `a_${callId}`, role: "assistant", timestamp: 1, ...STAMPS,
		content: [{ type: "toolCall", id: callId, name: PRACTICE_PROBLEM_TOOL, arguments: args as never }],
	};
	const ack: LhMessage & ToolResultMessage = {
		id: `r_${callId}`, role: "toolResult", toolCallId: callId, toolName: PRACTICE_PROBLEM_TOOL,
		content: [{ type: "text", text: "Problem posed — the turn ends here." }], details: null, isError: false, timestamp: 2,
	};
	return [assistant, ack];
}

const record = (messages: LhMessage[]) => ({ messages, kind: "practice" });

describe("problem call contract", () => {
	it("accepts a problem with or without a widget", () => {
		assert.equal(Value.Check(problemInputObject, base), true);
		assert.equal(Value.Check(problemInputObject, withWidget), true);
		assert.deepEqual(practiceProblemWidgetProblems(base), []);
		assert.deepEqual(practiceProblemWidgetProblems(withWidget), []);
	});

	it("rejects a widget without answerFormat and an answerFormat without a widget", () => {
		assert.match(practiceProblemWidgetProblems({ ...base, widget }).join(), /answerFormat/);
		assert.match(practiceProblemWidgetProblems({ ...withWidget, answerFormat: " " }).join(), /answerFormat/);
		assert.match(practiceProblemWidgetProblems({ ...base, answerFormat: "x" }).join(), /requires a widget/);
	});

	it("rejects an invalid widget spec", () => {
		assert.match(practiceProblemWidgetProblems({ ...withWidget, widget: { title: " ", description: "x" } }).join(), /Invalid widget spec/);
	});

	it("rejects a spec that contains the model solution verbatim", () => {
		const leaking = { ...withWidget, widget: { ...widget, description: `Show the order ${base.modelSolution} as the target.` } };
		assert.match(practiceProblemWidgetProblems(leaking).join(), /modelSolution verbatim/);
	});

	it("rejects a multiline model solution copied into the spec", () => {
		const multiline = { ...base, modelSolution: "step one:\n  A, B\nstep two:\n  C, D" };
		const leaking = { ...multiline, widget: { ...widget, description: "Target is step one:\n  A, B\nstep two:\n  C, D here." }, answerFormat: "x" };
		assert.match(practiceProblemWidgetProblems(leaking).join(), /modelSolution verbatim/);
		const spaced = { ...leaking, widget: { ...widget, description: "step one: A, B step two: C, D" } };
		assert.match(practiceProblemWidgetProblems(spaced).join(), /modelSolution verbatim/);
	});

	it("rejects a non-string model solution copied into the spec", () => {
		const arr = { ...base, modelSolution: '["A","C","B","D"]' };
		const leaking = { ...arr, widget: { ...widget, steps: [{ title: "s", state: { order: ["A", "C", "B", "D"] } }] }, answerFormat: "x" };
		assert.match(practiceProblemWidgetProblems(leaking as never).join(), /modelSolution verbatim/);
	});

	it("the tool refuses an invalid widget without taking the gate", async () => {
		const ctx: PracticeToolContext = { chatId: "c", chatStore: { getChat: () => ({ messages: [] }) } };
		const gate = createPracticeGate(ctx);
		const tool = problemTool(gate);
		const bad = await tool.execute("t1", { ...base, widget } as never);
		assert.equal((bad as { isError?: boolean }).isError, true);
		assert.equal(gate.problemActive, false);
		const good = await tool.execute("t2", withWidget as never);
		assert.notEqual((good as { isError?: boolean }).isError, true);
		assert.equal(gate.problemActive, true);
	});
});

describe("the server builds a widget for a problem with one", () => {
	let service: import("../src/server/widgets.ts").WidgetService;
	let chatId: string;
	const builds: Array<{ specTitle: string; answerFormat?: string; keys: string[] }> = [];
	before(async () => {
		const { createWidgetService } = await import("../src/server/widgets.ts");
		const { chatStore } = await import("../src/store/chats.ts");
		chatId = chatStore.createChat("practice widget").id;
		service = createWidgetService({
			chatStore,
			build: async (_chat, built) => {
				builds.push({ specTitle: built.spec.title, ...(built.spec.answerFormat ? { answerFormat: built.spec.answerFormat } : {}), keys: Object.keys(built.spec) });
				return { ok: true, html: "<!doctype html><p>ok</p>" };
			},
		});
	});
	const run = (toolCallId: string, args: object, isError = false): void => {
		service.observe(chatId, { type: "tool_execution_start", toolCallId, toolName: "problem", args } as AgentEvent);
		service.observe(chatId, { type: "tool_execution_end", toolCallId, toolName: "problem", result: {}, isError } as AgentEvent);
	};

	it("builds in answer mode from widget and answerFormat only; a plain or rejected problem builds nothing", async () => {
		run("p-plain", base);
		run("p-bad", withWidget, true);
		run("p-widget", withWidget);
		await service.idle();
		assert.equal(builds.length, 1);
		assert.equal(builds[0]?.answerFormat, "array of node ids in visit order");
		assert.ok(!JSON.stringify(builds).includes(base.modelSolution));
		assert.equal(service.get(chatId, await widgetCheckId({ chatId, toolCallId: "p-widget" }))?.status, "ready");
		assert.equal(service.get(chatId, await widgetCheckId({ chatId, toolCallId: "p-plain" })), null);
	});
});

describe("the server builds a numeric-title widget", () => {
	it("builds from the coerced spec the tool boundary accepts", async () => {
		const { createWidgetService } = await import("../src/server/widgets.ts");
		const { chatStore } = await import("../src/store/chats.ts");
		const chatId = chatStore.createChat("numeric title").id;
		const titles: string[] = [];
		const service = createWidgetService({ chatStore, build: async (_chat, built) => { titles.push(built.spec.title); return { ok: true, html: "<!doctype html><p>ok</p>" }; } });
		const args = { ...withWidget, widget: { ...widget, title: 2024 } };
		service.observe(chatId, { type: "tool_execution_start", toolCallId: "p-num", toolName: "problem", args } as AgentEvent);
		service.observe(chatId, { type: "tool_execution_end", toolCallId: "p-num", toolName: "problem", result: {}, isError: false } as AgentEvent);
		await service.idle();
		assert.deepEqual(titles, ["2024"]);
		assert.equal(service.get(chatId, await widgetCheckId({ chatId, toolCallId: "p-num" }))?.status, "ready");
	});
});

describe("thinking input with a widget answer", () => {
	const wire = (extra: object) => ({ type: "thinking", problemCallId: "call_p1", text: "", ...extra });

	it("parses a widget answer, with text empty", () => {
		assert.deepEqual(parseChatInput(wire({ widgetAnswer: answer })), { type: "thinking", problemCallId: "call_p1", text: "", widgetAnswer: answer });
	});

	it("rejects an invalid value, a null value, a bad summary, and nothing at all", () => {
		assert.throws(() => parseChatInput(wire({ widgetAnswer: { value: undefined, summary: "x" } })), /widgetAnswer/);
		assert.throws(() => parseChatInput(wire({ widgetAnswer: { value: null, summary: "x" } })), /widgetAnswer/);
		assert.throws(() => parseChatInput(wire({ widgetAnswer: { value: 1, summary: "x".repeat(301) } })), /widgetAnswer/);
		assert.throws(() => parseChatInput(wire({ widgetAnswer: "nope" })), /widgetAnswer/);
		assert.throws(() => parseChatInput(wire({})), /non-empty/);
	});

	it("appends a marker the model reads as a widget submission: summary, JSON value and the learner's text", () => {
		const input = parseChatInput(wire({ text: "I went left first", widgetAnswer: answer }));
		const [marker] = inputAppends(record(pose(withWidget)), input).slice(-1);
		const content = (marker as unknown as { content: string }).content;
		assert.match(content, /Submitted through the problem's widget: A, B, D, E, C, F/);
		assert.match(content, /Widget value: \["A","B","D","E","C","F"\]/);
		assert.match(content, /I went left first/);
		const llm = JSON.stringify(toLlmMessages([...pose(withWidget), marker as LhMessage]));
		assert.match(llm, /Widget value/);
	});

	it("is refused when the active problem has no widget", () => {
		const input = parseChatInput(wire({ widgetAnswer: answer }));
		assert.throws(() => inputAppends(record(pose(base)), input), /no widget/);
	});

	it("accepts a widgetAnswer when answerFormat was posed as a number (coerced like the dock and tool)", () => {
		const posed = { ...withWidget, answerFormat: 1 };
		const out = inputAppends(record(pose(posed)), parseChatInput(wire({ widgetAnswer: answer })));
		assert.equal(out.length >= 1, true);
	});

	it("allows several submissions on one problem", () => {
		const first = inputAppends(record(pose(withWidget)), parseChatInput(wire({ widgetAnswer: answer })));
		const second = inputAppends(record([...pose(withWidget), ...first]), parseChatInput(wire({ widgetAnswer: { value: ["A"], summary: "A" } })));
		assert.equal(second.length >= 1, true);
	});
});

describe("projection and export carry the widget answer", () => {
	const messages = [...pose(withWidget), newThinkingMessage("call_p1", "my note", undefined, answer)];

	it("the data-practice-thinking part holds widgetAnswer", () => {
		const parts = projectView(messages).flatMap((m) => m.parts);
		const part = parts.find((p) => p.type === "data-practice-thinking") as { data: { widgetAnswer?: unknown; text: string } } | undefined;
		assert.deepEqual(part?.data.widgetAnswer, answer);
		assert.equal(part?.data.text, "my note");
	});

	it("the model sees the full widget value, not a clipped one", () => {
		const value = ["x".repeat(700)];
		const marker = newThinkingMessage("call_p1", "", undefined, { value, summary: "long" });
		assert.ok((marker.content as string).includes(JSON.stringify(value)));
	});

	it("the export fence outgrows backticks inside the value", () => {
		const md = sessionMarkdown([...pose(withWidget), newThinkingMessage("call_p1", "", undefined, { value: ["a ``` b"], summary: "s" })], { anchors: false, learnerRecord: true });
		assert.match(md, /````json\n\["a ``` b"\]\n````/);
	});

	it("side chat carries the widget summary and value", async () => {
		const { sideChatLessonDocument } = await import("../src/core/side-chat.ts");
		const text = sideChatLessonDocument([...pose(withWidget), newThinkingMessage("call_p1", "note", undefined, answer)]);
		assert.match(text, /A, B, D, E, C, F/);
		assert.match(text, /\["A","B","D","E","C","F"\]/);
		assert.match(text, /note/);
	});

	it("older markers without one are unaffected", () => {
		const parts = projectView([...pose(base), newThinkingMessage("call_p1", "plain")]).flatMap((m) => m.parts);
		const part = parts.find((p) => p.type === "data-practice-thinking") as { data: object } | undefined;
		assert.equal("widgetAnswer" in (part?.data ?? {}), false);
	});

	it("the export shows summary, value and notes", () => {
		const md = sessionMarkdown(messages, { anchors: false, learnerRecord: true });
		assert.match(md, /Widget answer:\*\* A, B, D, E, C, F/);
		assert.match(md, /\["A","B","D","E","C","F"\]/);
		assert.match(md, /my note/);
	});
});
