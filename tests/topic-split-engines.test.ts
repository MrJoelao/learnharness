/**
 * Phase 2.4: every conversation engine accepts the seeded transcript of a started
 * topic chat (topic-seed marker, synthetic probe_done call + result, handoff steer).
 * Each test runs the seed through that engine's own conversion path, offline: no
 * model call, no CLI, no user data.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeContext, type Message, type Model, type TranscriptContext } from "@earendil-works/pi-ai";
import { streamSimple as streamAnthropic } from "@earendil-works/pi-ai/api/anthropic-messages";
import { streamSimple as streamOpenAIResponses } from "@earendil-works/pi-ai/api/openai-responses";
import { piModels } from "../src/agent/models.ts";
import { chatGPTHistory, chatGPTPayload } from "../src/agent/chatgpt-stream.ts";
import { selectAcpHistoryHandoff } from "../src/agent/antigravity/handoff.ts";
import { toAcpPromptBlocks } from "../src/agent/antigravity/transcript.ts";
import { toClaudeInput } from "../src/agent/claude-code/transcript.ts";
import { buildProbeHandoffSteer } from "../src/core/contracts.ts";
import { asAgentMessages, hasProbeDone, needsContinuation, toLlmMessages } from "../src/core/native-messages.ts";
import { topicSeedMessages } from "../src/server/topic-split.ts";

const CHAT = "chat_tp_0123456789abcdef";
const assessment = { strands: [{ strand: "Foundations: no prior knowledge, start from the basics", assessment: "Nothing yet." }], summary: "Fresh start." };
const seed = topicSeedMessages(CHAT, { topicTitle: "Limits", goal: "Understand limits.", assessment });
const handoff = buildProbeHandoffSteer(CHAT);
const record = [...seed, handoff];

/** What a started chat sends: the saved seed plus the handoff steer, as the SDK's wire list. */
const wire = (): Message[] => toLlmMessages(asAgentMessages(record));

test("the seed makes the transcript concluded and leaves nothing owed to the client", () => {
	assert.equal(hasProbeDone(seed), true);
	assert.equal(needsContinuation(seed), false);
});

test("pi API wire list: user marker, assistant call, matching result, user handoff, no record ids", () => {
	const messages = wire();
	assert.deepEqual(messages.map((m) => m.role), ["user", "assistant", "toolResult", "user"]);
	const [marker, call, result] = messages as [Message & { role: "user" }, Message & { role: "assistant" }, Message & { role: "toolResult" }];
	assert.match(JSON.stringify(marker.content), /Lesson topic: Limits\. Goal: Understand limits\./);
	const block = call.content[0]!;
	assert.equal(block.type === "toolCall" && block.name, "probe_done");
	assert.equal(block.type === "toolCall" && block.id, result.toolCallId);
	assert.equal(call.stopReason, "toolUse");
	for (const message of messages) assert.equal("id" in message, false);
});

function capture(): { fetch: typeof fetch; bodies: Array<Record<string, unknown>> } {
	const bodies: Array<Record<string, unknown>> = [];
	const fetchStub: typeof fetch = async (input, init) => {
		bodies.push(JSON.parse(await new Request(input, init).text()) as Record<string, unknown>);
		return new Response("", { status: 400 });
	};
	return { fetch: fetchStub, bodies };
}

function contextFor(messages: Message[]): TranscriptContext {
	return normalizeContext({ systemPrompt: "Teacher prompt", messages, tools: [] });
}

test("pi API / Anthropic Messages: the request body pairs tool_use with its tool_result", async () => {
	const model = piModels().getModels("anthropic")[0] as Model<"anthropic-messages">;
	const { fetch: fetchStub, bodies } = capture();
	await streamAnthropic(model, contextFor(wire()), { apiKey: "sk-scratch", fetch: fetchStub }).result();
	assert.equal(bodies.length, 1);
	const turns = bodies[0]!.messages as Array<{ role: string; content: unknown }>;
	const blocks = turns.flatMap((t) => Array.isArray(t.content) ? t.content as Array<{ type: string; id?: string; tool_use_id?: string; name?: string }> : []);
	const use = blocks.find((b) => b.type === "tool_use");
	assert.equal(use?.name, "probe_done");
	assert.equal(blocks.find((b) => b.type === "tool_result")?.tool_use_id, use?.id);
	const roles = turns.map((t) => t.role);
	assert.equal(roles[0], "user", "the conversation opens with the learner-side marker");
	assert.equal(roles.at(-1), "user", "and ends with the handoff");
});

test("pi API / OpenAI Responses: function_call and function_call_output share the call id", async () => {
	const model = piModels().getModel("openai", "gpt-5") as Model<"openai-responses">;
	const { fetch: fetchStub, bodies } = capture();
	await streamOpenAIResponses(model, contextFor(wire()), { apiKey: "sk-scratch", fetch: fetchStub }).result();
	const input = bodies[0]!.input as Array<{ type?: string; role?: string; call_id?: string; name?: string }>;
	const call = input.find((item) => item.type === "function_call");
	assert.equal(call?.name, "probe_done");
	assert.equal(input.find((item) => item.type === "function_call_output")?.call_id, call?.call_id);
	assert.equal(input.at(-1)?.role, "user");
});

test("ChatGPT: the stateless Responses payload keeps the pair and the handoff", async () => {
	const base = piModels().getModel("openai", "gpt-5") as Model<"openai-responses">;
	const logical = { ...base, provider: "chatgpt" } as unknown as Model<"openai-responses">;
	const history = chatGPTHistory(contextFor(wire()), logical);
	assert.equal(history.messages.filter((m) => m.role !== "system").length, 4);
	const { fetch: fetchStub, bodies } = capture();
	await streamOpenAIResponses(base, history, {
		apiKey: "scratch-oauth",
		fetch: fetchStub,
		onPayload: (raw) => chatGPTPayload(raw, base.id),
	}).result();
	const input = bodies[0]!.input as Array<{ type?: string; role?: string; call_id?: string }>;
	const call = input.find((item) => item.type === "function_call");
	assert(call, "the synthetic call is replayed");
	assert.equal(input.find((item) => item.type === "function_call_output")?.call_id, call.call_id);
	assert.equal(input.at(-1)?.role, "user");
});

test("Claude Code: the single user message replays marker, call and result in order", () => {
	const { userContent } = toClaudeInput(wire());
	const text = userContent.map((block) => block.type === "text" ? block.text : "").join("\n\n");
	const order = ["Lesson topic: Limits", "[tool call probe_done]", "[tool result probe_done]"].map((needle) => text.indexOf(needle));
	assert(order.every((at) => at >= 0), "marker, call and result are all replayed");
	assert.deepEqual([...order].sort((a, b) => a - b), order);
	assert.equal(text.includes(CHAT), false, "no record id leaks into the prompt");
});

test("Antigravity ACP: the history handoff carries the topic as host context and the exact call and result", () => {
	const history = asAgentMessages(seed);
	const blocks = selectAcpHistoryHandoff(history);
	assert(blocks && blocks[0]?.type === "text");
	const lines = blocks[0].text.split("\n").slice(1).map((line) => JSON.parse(line) as { role: string; kind?: string; content?: unknown; name?: string; callId?: string });
	assert.deepEqual(lines.map((l) => l.role), ["host context", "assistant", "tool result"]);
	assert.equal(lines[0]!.kind, "topic-seed");
	assert.equal(lines[2]!.name, "probe_done");
	const prompt = toAcpPromptBlocks(toLlmMessages(asAgentMessages([handoff])));
	assert(prompt.length > 0, "the handoff steer is the current prompt");
});
