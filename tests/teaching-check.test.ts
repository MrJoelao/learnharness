/**
 * checkOwed: when a built-in lesson style owes the learner a graded question.
 * Pure structure over the record, never the words the model wrote.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { TurnInput } from "../src/core/input-events.ts";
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
