/**
 * checkOwed: when a built-in lesson style owes the learner a graded question.
 * Pure structure over the record, never the words the model wrote.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";
import { inputAppends, NEXT_QUESTION_NOTE, type ChatInput, type TurnInput } from "../src/core/input-events.ts";
import { checkOwed } from "../src/agent/teaching-check.ts";

const tree = { nodes: [{ id: "a" }, { id: "b" }], edges: [{ from: "a" }] };
const assistant = (id: string, ...calls: Array<{ name: string; nodeId?: string }>) => ({
	id, role: "assistant", stopReason: "toolUse", timestamp: 1,
	content: calls.map(call => ({ type: "toolCall", id: `${id}-${call.name}`, name: call.name, arguments: call.nodeId ? { nodeId: call.nodeId } : {} })),
}) as unknown as LhMessage;
const result = (id: string, toolName: string, details?: unknown) => ({ id, role: "toolResult", toolCallId: id, toolName, isError: false, content: [], details, timestamp: 1 }) as unknown as LhMessage;
const user = (id: string) => ({ id, role: "user", content: "ok", timestamp: 1 }) as unknown as LhMessage;
const answer = (fields: object): TurnInput => ({ type: "answer", toolCallId: "t", answer: { kind: "quiz", dontKnow: false, answers: [], questionText: "?", answeredAt: "", ...fields } as never });
const planned = [assistant("p", { name: "plan_init" }), result("pr", "plan_init")];

describe("checkOwed", () => {
	it("owes the first lesson's check after the plan is presented", () => {
		assert.equal(checkOwed(planned, tree, { type: "text", text: "go" }), true);
		assert.equal(checkOwed([...planned, assistant("q", { name: "ask_user_question" })], tree, answer({ kind: "ask" })), true);
		assert.equal(checkOwed([...planned, assistant("q", { name: "quiz", nodeId: "a" })], tree, { type: "text", text: "why?" }), false);
	});

	it("owes a check after every miss, and after a hit until the last node has been checked", () => {
		const asked = [...planned, assistant("q", { name: "quiz", nodeId: "a" })];
		assert.equal(checkOwed(asked, tree, answer({ correct: false })), true);
		assert.equal(checkOwed(asked, tree, answer({ dontKnow: true })), true);
		assert.equal(checkOwed(asked, tree, answer({ correct: true })), true);
		assert.equal(checkOwed([...asked, assistant("r", { name: "quiz", nodeId: "b" })], tree, answer({ correct: true })), false);
	});

	it("owes nothing for a dismissal, a fork question or a server steer", () => {
		const asked = [...planned, assistant("q", { name: "quiz", nodeId: "a" })];
		assert.equal(checkOwed(asked, tree, answer({ dismissed: true, correct: false })), false);
		assert.equal(checkOwed(asked, tree, answer({ kind: "ask" })), false);
		assert.equal(checkOwed(asked, tree, { type: "steers", steers: [] }), false);
	});

	it("derives the same answer when the turn is retried or continued from the record", () => {
		const missed = [...planned, assistant("q", { name: "quiz", nodeId: "a" }), result("q-r", "quiz", { kind: "quiz", dontKnow: true }), assistant("s", { name: "send_to_user" }), result("s-r", "send_to_user")];
		assert.equal(checkOwed(missed, tree, { type: "retry" }), true);
		assert.equal(checkOwed(missed, tree, { type: "continue" }), true);
		assert.equal(checkOwed([...planned, user("u")], tree, { type: "retry" }), true);
		assert.equal(checkOwed([...planned, assistant("q", { name: "quiz", nodeId: "a" }), user("u")], tree, { type: "retry" }), false);
	});
});

describe("the teacher's graded answer result", () => {
	const quizCall = (nodeId: string) => ({
		id: "q", role: "assistant", stopReason: "toolUse", timestamp: 1,
		content: [{ type: "toolCall", id: "call", name: "quiz", arguments: { question: "?", options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }], correctAnswer: "yes", explanation: "e", type: "check", nodeId } }],
	}) as unknown as LhMessage;
	const answerInput = (fields: object): Extract<ChatInput, { type: "answer" }> => ({ type: "answer", toolCallId: "call", answer: { kind: "quiz", dontKnow: false, answers: [{ index: 0, label: "x" }], questionText: "?", answeredAt: "", ...fields } as never });
	const modelText = (messages: LhMessage[]) => JSON.parse((messages[0] as { content: Array<{ text: string }> }).content[0]!.text) as { next?: string; correct?: boolean };

	it("tells the model to continue to the next question after a miss or while plan nodes remain", () => {
		const record = { messages: [...planned, quizCall("a")], tree };
		assert.equal(modelText(inputAppends(record, answerInput({ correct: true }))).next, NEXT_QUESTION_NOTE);
		assert.equal(modelText(inputAppends(record, answerInput({ correct: false }))).next, NEXT_QUESTION_NOTE);
		assert.equal(modelText(inputAppends(record, answerInput({ dontKnow: true }))).next, NEXT_QUESTION_NOTE);
	});

	it("adds nothing once the final node is checked, without a plan, or in practice", () => {
		const done = { messages: [...planned, assistant("r", { name: "quiz", nodeId: "a" }), result("r-quiz", "quiz"), quizCall("b")], tree };
		assert.equal(modelText(inputAppends(done, answerInput({ correct: true }))).next, undefined);
		assert.equal(modelText(inputAppends(done, answerInput({ correct: false }))).next, NEXT_QUESTION_NOTE);
		assert.equal(modelText(inputAppends({ messages: [quizCall("a")] }, answerInput({ correct: true }))).next, undefined);
		assert.equal(modelText(inputAppends({ messages: [...planned, quizCall("a")], tree, kind: "practice" }, answerInput({ correct: false }))).next, undefined);
	});

	it("keeps the learner's graded record unchanged for the UI", () => {
		const [message] = inputAppends({ messages: [...planned, quizCall("a")], tree }, answerInput({ correct: true }));
		assert.equal((message as { details: { correct: boolean } }).details.correct, true);
		assert.equal("next" in ((message as { details: object }).details), false);
	});
});
