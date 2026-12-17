/** A teach question carries its own lesson: synthetic fixtures only. The
 * lesson reaches the learner as ordinary prose above the question, joins the
 * transcript everywhere prose does, and disappears with a rejected call. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Value } from "typebox/value";
import type { LhMessage } from "../src/core/native-messages.ts";
import { callProse, failedOutputCallIds, userFacingTextOf } from "../src/core/native-messages.ts";
import { explainInputObject, quizInputObject, widgetCheckInputObject } from "../src/core/question-core.ts";
import { projectView } from "../src/core/view.ts";
import { makeNarrationGuard } from "../src/agent/narration-guard.ts";
import { parseWidgetCheckInput } from "../src/core/tool-parts.ts";
import { teachExplainToolFor, teachQuizToolFor, widgetCheckToolFor } from "../src/agent/tools.ts";

const LESSON = "## Kruskal\n\nSort the edges by cost and keep each one that joins two separate trees.";
const quizArgs = {
	type: "check", nodeId: "kruskal", lesson: LESSON,
	question: "Which edge does Kruskal take first?",
	options: [{ label: "The cheapest", value: "a" }, { label: "The most expensive", value: "b" }],
	explanation: "Kruskal grows the forest from the cheapest edge up.",
	correctAnswer: "a",
};
const widgetCheckArgs = {
	type: "check", nodeId: "kruskal", lesson: LESSON,
	question: "Order the edges Kruskal takes.",
	widget: { title: "Edges", description: "Drag the edges into the order Kruskal takes them." },
	answerFormat: "array of edge ids in order",
	explanation: "Cheapest first.",
};
const quizCall = (args: Record<string, unknown> = quizArgs, id = "q1") => ({ type: "toolCall" as const, id, name: "quiz", arguments: args });
const assistant = (content: unknown[], stopReason = "toolUse", id = "a1") =>
	({ id, role: "assistant", content, stopReason, timestamp: 1, api: "x", provider: "x", model: "x", usage: {} }) as unknown as LhMessage;
const result = (isError: boolean, callId = "q1") =>
	({ id: `r-${callId}`, role: "toolResult", toolCallId: callId, toolName: "quiz", content: [{ type: "text", text: "x" }], details: null, isError, timestamp: 2 }) as unknown as LhMessage;
const viewTexts = (messages: LhMessage[]) =>
	projectView(messages).flatMap(m => m.parts).filter(p => p.type === "text").map(p => (p as { text: string }).text);

describe("question lesson", () => {
	it("is part of both teach question schemas", () => {
		assert.ok(Value.Check(quizInputObject, quizArgs));
		assert.ok(Value.Check(explainInputObject, { type: "check", nodeId: "kruskal", lesson: LESSON, question: "Why?", correctAnswer: "Because." }));
		const { lesson: _lesson, ...withoutLesson } = quizArgs;
		assert.ok(Value.Check(quizInputObject, withoutLesson), "lesson stays optional");
	});

	it("reads as learner-facing prose, ordinary text included", () => {
		assert.equal(callProse(quizCall()), LESSON);
		assert.equal(callProse({ ...quizCall(), name: "explain" }), LESSON);
		assert.equal(callProse({ ...quizCall(), name: "probe" }), undefined, "probe-phase tools carry no lesson");
		assert.equal(callProse(quizCall({ ...quizArgs, lesson: "  " })), undefined);
		assert.deepEqual(userFacingTextOf([{ type: "text", text: "Intro." }, quizCall()]), ["Intro.", LESSON]);
	});

	it("renders as a text part right above the question", () => {
		const parts = projectView([assistant([quizCall()])]).flatMap(m => m.parts).filter(p => p.type !== "step-start");
		assert.deepEqual(parts.map(p => p.type), ["text", "tool-quiz"]);
		assert.equal((parts[0] as { text: string }).text, LESSON);
	});

	it("disappears when the call is rejected or its generation failed", () => {
		assert.deepEqual(viewTexts([assistant([quizCall()]), result(true)]), []);
		assert.deepEqual(viewTexts([assistant([quizCall()], "aborted")]), []);
		assert.deepEqual(viewTexts([assistant([quizCall()]), result(false)]), [LESSON]);
		assert.ok(failedOutputCallIds([assistant([quizCall()]), result(true)]).has("q1"));
	});

	it("counts as delivered prose for the narration guard", async () => {
		const narration = { type: "thinking", thinking: "", thinkingSignature: Buffer.from("\x08narration").toString("base64") };
		const message = { role: "assistant", content: [narration, quizCall()] } as never;
		const decision = await makeNarrationGuard().beforeToolCall!({ assistantMessage: message, toolCall: quizCall() } as never);
		assert.equal(decision, undefined);
	});

	it("tells the model a rejected lesson never reached the learner", async () => {
		const ctx = { chatId: "none", chatStore: { getChat: () => undefined } } as never;
		for (const tool of [teachQuizToolFor(ctx), teachExplainToolFor(ctx)]) {
			const input = tool.name === "quiz" ? quizArgs : { type: "check", nodeId: "kruskal", lesson: LESSON, question: "Why?", correctAnswer: "Because." };
			const res = await tool.execute("q1", input as never);
			const text = (res.content[0] as { text: string }).text;
			assert.match(text, /has not seen this call's lesson/);
		}
		const res = await teachQuizToolFor(ctx).execute("q1", { ...quizArgs, lesson: undefined } as never);
		assert.doesNotMatch((res.content[0] as { text: string }).text, /lesson/);
	});

	it("is carried by widget_check too: schema, parse, prose, view", () => {
		assert.ok(Value.Check(widgetCheckInputObject, widgetCheckArgs));
		assert.equal(parseWidgetCheckInput(widgetCheckArgs)?.lesson, LESSON);
		assert.equal(parseWidgetCheckInput({ ...widgetCheckArgs, lesson: undefined })?.lesson, undefined, "lesson stays optional");
		const call = { ...quizCall(widgetCheckArgs), name: "widget_check" };
		assert.equal(callProse(call), LESSON);
		const parts = projectView([assistant([call])]).flatMap(m => m.parts).filter(p => p.type !== "step-start");
		assert.deepEqual(parts.map(p => p.type), ["text", "tool-widget_check"]);
		assert.equal((parts[0] as { text: string }).text, LESSON);
		assert.deepEqual(viewTexts([assistant([call]), { ...result(true), toolName: "widget_check" } as LhMessage]), []);
	});

	it("tells the model a rejected widget_check lesson never reached the learner", async () => {
		const ctx = { chatId: "none", chatStore: { getChat: () => undefined } } as never;
		const res = await widgetCheckToolFor(ctx).execute("q1", { ...widgetCheckArgs, explanation: "" } as never);
		assert.match((res.content[0] as { text: string }).text, /has not seen this call's lesson/);
	});
});
