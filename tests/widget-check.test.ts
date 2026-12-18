/**
 * widget_check: the exercise answered by interacting with a widget. Input
 * contract, the widget-answer validator, grading, what the model reads, the
 * teaching-check seam, and the server building the call's widget.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { Value } from "typebox/value";
import type { AgentEvent } from "@earendil-works/pi-agent-core";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-widget-check-"));
process.env.LH_DATA_DIR = TMP_DATA;

import { widgetCheckToolFor } from "../src/agent/tools.ts";
import { checkOwed } from "../src/agent/teaching-check.ts";
import { dismissedAnswer, buildWidgetAnswer, compactAnswerForModel, widgetCheckInputObject, widgetCheckInputProblems, type WidgetCheckToolInput } from "../src/core/question-core.ts";
import { parseWidgetCheckInput } from "../src/core/tool-parts.ts";
import { inputAppends, NEXT_QUESTION_NOTE, type TurnInput } from "../src/core/input-events.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { QUESTION_TOOLS, toolQuestionKind } from "../src/core/pending.ts";
import { reduceWidgetAnswer } from "../src/core/widget-answer.ts";
import { widgetCheckId } from "../src/core/widgets.ts";

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

const input: WidgetCheckToolInput = {
	type: "check",
	nodeId: "sorting",
	question: "Put the steps of merge sort in order.",
	widget: { title: "Merge sort steps", description: "Four draggable step cards: split, sort halves, merge, done." },
	answerFormat: "array of step ids in the learner's order",
	correctAnswer: ["split", "sort", "merge"],
	explanation: "Split first, then sort the halves, then merge.",
};

describe("widget_check input", () => {
	it("accepts a complete call and rejects one missing a required field", () => {
		assert.equal(Value.Check(widgetCheckInputObject, input), true);
		const { answerFormat: _a, ...without } = input;
		assert.equal(Value.Check(widgetCheckInputObject, without), false);
		const { correctAnswer: _c, ...ungraded } = input;
		assert.equal(Value.Check(widgetCheckInputObject, ungraded), true);
		assert.deepEqual(widgetCheckInputProblems(input), []);
	});

	it("rejects a widget spec the pipeline would refuse", () => {
		assert.match(widgetCheckInputProblems({ ...input, widget: { title: " ", description: "x" } }).join(), /Invalid widget spec/);
		assert.match(widgetCheckInputProblems({ ...input, answerFormat: " " }).join(), /answerFormat is empty/);
	});

	it("rejects a null or double-encoded correctAnswer and says to pass the value itself", () => {
		assert.match(widgetCheckInputProblems({ ...input, correctAnswer: null }).join(), /must not be null/);
		for (const encoded of ['["split","sort"]', '{"a":1}', '["a","b"]', '{"x":1}']) {
			assert.match(widgetCheckInputProblems({ ...input, correctAnswer: encoded }).join(), /not JSON text/, encoded);
		}
		for (const plain of ["merge", "3", "true", "null", "42"]) assert.deepEqual(widgetCheckInputProblems({ ...input, correctAnswer: plain }), [], plain);
		assert.deepEqual(widgetCheckInputProblems({ ...input, correctAnswer: ["a", "b"] }), []);
		assert.match(JSON.stringify(widgetCheckInputObject.properties.correctAnswer), /not JSON text/);
	});

	it("displays a healed call (encoded type) like the boundary poses it", () => {
		const healed = parseWidgetCheckInput({ ...input, type: '"check"' });
		assert.equal(healed?.type, "check");
		assert.deepEqual(healed?.correctAnswer, input.correctAnswer);
	});

	it("does not promise the reveal collapse in its own type description", () => {
		assert.doesNotMatch(JSON.stringify(widgetCheckInputObject.properties.type), /collapsed|reveal/i);
	});

	it("is a client-answered question tool of its own kind", () => {
		assert.ok((QUESTION_TOOLS as readonly string[]).includes("widget_check"));
		assert.equal(toolQuestionKind("widget_check"), "widget");
	});

	it("validates nodeId against the plan like quiz", async () => {
		const chatStore = { getChat: () => ({ tree: { nodes: [{ id: "sorting" }] } }) };
		const tool = widgetCheckToolFor({ chatId: "c", chatStore: chatStore as never });
		assert.equal((await tool.execute("t", input)).isError ?? false, false);
		const bad = await tool.execute("t", { ...input, nodeId: "nope" });
		assert.equal(bad.isError, true);
	});
});

describe("widget-answer validator", () => {
	const post = (value: unknown, summary: unknown = "A → B") => ({ type: "widget-answer", value, summary });
	it("accepts a JSON value with a summary and clears on null", () => {
		const answer = reduceWidgetAnswer(null, post(["a", "b"]));
		assert.deepEqual(answer, { value: ["a", "b"], summary: "A → B" });
		assert.equal(reduceWidgetAnswer(answer, post(null)), null);
	});

	it("ignores other messages, keeping the current answer", () => {
		const current = { value: 1, summary: "one" };
		for (const message of [{ type: "demo-resize", height: 3 }, "x"]) assert.deepEqual(reduceWidgetAnswer(current, message), current);
	});

	it("treats an invalid answer as not ready, never the previous one", () => {
		const current = { value: 1, summary: "one" };
		const invalid = [
			post(undefined),
			post(() => 1),
			post(Number.NaN),
			post(new Date()),
			post("x".repeat(16 * 1024 + 1)),
			post(Array.from({ length: 201 }, () => 0)),
			post([[[[[[[[[1]]]]]]]]]),
			post(1, "s".repeat(301)),
			post(1, 5),
		];
		for (const message of invalid) assert.equal(reduceWidgetAnswer(current, message), null);
	});

	it("accepts the limits themselves", () => {
		assert.notEqual(reduceWidgetAnswer(null, post(Array.from({ length: 200 }, () => 0))), null);
		assert.notEqual(reduceWidgetAnswer(null, post([[[[[[[[1]]]]]]]])), null);
		assert.notEqual(reduceWidgetAnswer(null, post(1, "s".repeat(300))), null);
	});
});

describe("grading and what the model reads", () => {
	const submitted = (value: unknown) => ({ value: value as never, summary: "split → sort → merge" });

	it("grades by deep equality when a correctAnswer is given", () => {
		assert.equal(buildWidgetAnswer(input, submitted(["split", "sort", "merge"])).correct, true);
		assert.equal(buildWidgetAnswer(input, submitted(["sort", "split", "merge"])).correct, false);
		const object = { ...input, correctAnswer: { a: 1, b: [2] } };
		assert.equal(buildWidgetAnswer(object, submitted({ b: [2], a: 1 })).correct, true);
	});

	it("leaves the answer ungraded without a correctAnswer", () => {
		const { correctAnswer: _c, ...ungraded } = input;
		assert.equal("correct" in buildWidgetAnswer(ungraded, submitted(["a"])), false);
	});

	it("shows the model the summary, the value and the verdict, never the key", () => {
		const compact = compactAnswerForModel(buildWidgetAnswer(input, submitted(["split", "sort", "merge"])));
		assert.deepEqual(compact, { kind: "widget", submitted: { summary: "split → sort → merge", value: ["split", "sort", "merge"] }, correct: true });
		const ungraded = compactAnswerForModel(buildWidgetAnswer({ ...input, correctAnswer: undefined }, submitted(["a"])));
		assert.equal("correct" in ungraded, false);
	});

	it("I don't know carries no value, counts as wrong when graded, and keeps the reasoning", () => {
		const gap = buildWidgetAnswer(input, null, { thinking: "  not sure where merge goes  " });
		assert.equal(gap.dontKnow, true);
		assert.equal(gap.correct, false);
		assert.equal("widget" in gap, false);
		assert.deepEqual(compactAnswerForModel(gap), { kind: "widget", dontKnow: true, thinking: "not sure where merge goes" });
		assert.equal("correct" in buildWidgetAnswer({ ...input, correctAnswer: undefined }, null), false);
	});

	it("records a dismissal like quiz does", () => {
		assert.deepEqual(compactAnswerForModel(dismissedAnswer("widget", "?")), { kind: "widget", dismissed: true });
	});
});

describe("teaching check", () => {
	const tree = { nodes: [{ id: "a" }, { id: "b" }], edges: [{ from: "a" }] };
	const assistant = (id: string, name: string, nodeId: string) => ({ id, role: "assistant", stopReason: "toolUse", timestamp: 1, content: [{ type: "toolCall", id, name, arguments: name === "widget_check" ? { ...input, nodeId } : { nodeId } }] }) as unknown as LhMessage;
	const planned = [assistant("p", "plan_init", "x"), { id: "pr", role: "toolResult", toolCallId: "p", toolName: "plan_init", isError: false, content: [], timestamp: 1 } as unknown as LhMessage];
	const answer = (fields: object): TurnInput => ({ type: "answer", toolCallId: "t", answer: { kind: "widget", dontKnow: false, answers: [], questionText: "?", answeredAt: "", ...fields } as never });

	it("counts a widget_check as the node's check and owes another after a miss", () => {
		assert.equal(checkOwed([...planned, assistant("q", "widget_check", "a")], tree, { type: "text", text: "go" }), false);
		assert.equal(checkOwed([...planned, assistant("q", "widget_check", "a")], tree, answer({ correct: false })), true);
		assert.equal(checkOwed([...planned, assistant("q", "widget_check", "a"), assistant("r", "widget_check", "b")], tree, answer({ correct: true })), false);
	});

	it("takes a widget answer as the pending question's result", () => {
		const record = { messages: [...planned, assistant("q", "widget_check", "a")], tree };
		const [result] = inputAppends(record, { type: "answer", toolCallId: "q", answer: buildWidgetAnswer(input, { value: ["x"], summary: "x" }) });
		assert.equal(result?.role, "toolResult");
		assert.equal((result as { toolName?: string }).toolName, "widget_check");
	});
});

describe("widget answers are plain JSON", () => {
	it("a sparse array is not a widget answer and a correctAnswer with holes is rejected", () => {
		const sparse: unknown[] = [];
		sparse[2] = "c";
		assert.equal(reduceWidgetAnswer(null, { type: "widget-answer", value: sparse, summary: "s" }), null);
		assert.match(widgetCheckInputProblems({ ...input, correctAnswer: sparse }).join(), /JSON value/);
		const dense = reduceWidgetAnswer(null, { type: "widget-answer", value: ["a", "b"], summary: "s" });
		assert.deepEqual(dense?.value, ["a", "b"]);
	});
});

describe("the teacher is told widget_check continues the cycle", () => {
	it("the next-question note names widget_check", () => {
		assert.match(NEXT_QUESTION_NOTE, /widget_check/);
	});
});

describe("the server builds a widget for a widget_check call", () => {
	let service: import("../src/server/widgets.ts").WidgetService;
	let chatId: string;
	const builds: Array<{ specTitle: string; answerFormat?: string }> = [];
	before(async () => {
		const { createWidgetService } = await import("../src/server/widgets.ts");
		const { chatStore } = await import("../src/store/chats.ts");
		chatId = chatStore.createChat("widget check").id;
		service = createWidgetService({
			chatStore,
			build: async (_chat, built) => {
				builds.push({ specTitle: built.spec.title, ...(built.spec.answerFormat ? { answerFormat: built.spec.answerFormat } : {}) });
				return { ok: true, html: "<!doctype html><p>ok</p>" };
			},
		});
	});

	const start = (toolCallId: string): AgentEvent => ({ type: "tool_execution_start", toolCallId, toolName: "widget_check", args: input });
	const end = (toolCallId: string, isError: boolean): AgentEvent => ({ type: "tool_execution_end", toolCallId, toolName: "widget_check", result: {}, isError });

	it("builds once under an id derived from the chat and call, and skips rejected calls", async () => {
		service.observe(chatId, start("call-bad"));
		service.observe(chatId, end("call-bad", true));
		service.observe(chatId, start("call-1"));
		service.observe(chatId, end("call-1", false));
		await service.idle();
		service.observe(chatId, start("call-1"));
		service.observe(chatId, end("call-1", false));
		await service.idle();

		assert.deepEqual(builds, [{ specTitle: "Merge sort steps", answerFormat: "array of step ids in the learner's order" }]);
		const id = await widgetCheckId({ chatId, toolCallId: "call-1" });
		assert.equal(service.get(chatId, id)?.status, "ready");
		assert.equal(id, await widgetCheckId({ chatId, toolCallId: "call-1" }));
		assert.notEqual(id, await widgetCheckId({ chatId, toolCallId: "call-2" }));
		assert.equal(service.get(chatId, await widgetCheckId({ chatId, toolCallId: "call-bad" })), null);
	});

	it("ignores answerFormat in a prose widget-spec fence: no answer mode for an inline widget", async () => {
		builds.length = 0;
		const spec = JSON.stringify({ title: "Inline figure", description: "A figure.", answerFormat: "anything" });
		service.observe(chatId, { type: "message_end", message: { role: "assistant", timestamp: 77, content: [{ type: "text", text: "```widget-spec\n" + spec + "\n```" }] } } as unknown as AgentEvent);
		await service.idle();
		assert.deepEqual(builds, [{ specTitle: "Inline figure" }]);
	});
});
