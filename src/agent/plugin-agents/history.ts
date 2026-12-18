import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import { clone } from "./shared.ts";

/** Find incomplete batches without fabricating tool answers. A later explicit user
 * input is a recovery boundary: the incomplete batch is omitted from model context,
 * but its native messages remain intact on disk. Genuine pending inputs cannot use
 * this escape hatch (send is rejected until they have all been answered). */
export function modelHistory(messages: AgentMessage[]): AgentMessage[] {
	const result: AgentMessage[] = [];
	for (let i = 0; i < messages.length; i++) {
		const message = messages[i]!;
		if (message.role !== "assistant") { result.push(message); continue; }
		const calls = message.content.filter((c) => c.type === "toolCall");
		if (!calls.length) { result.push(message); continue; }
		let end = i + 1;
		while (end < messages.length && messages[end]!.role === "toolResult") end++;
		const results = messages.slice(i + 1, end) as ToolResultMessage[];
		if (calls.every((c) => results.some((r) => r.toolCallId === c.id))) {
			result.push(...messages.slice(i, end));
		} else if (!messages.slice(end).some((m) => m.role === "user")) {
			throw new Error("Unresolved tool calls: unsafe to resume; use .send(id, explicitPrompt, {requestId, purpose:'background'}) to establish a new task context");
		}
		i = end - 1;
	}
	return result;
}

/** Keep the first count messages only where no tool batch is cut in half. */
export function historyPrefix(messages: AgentMessage[], count: number): AgentMessage[] {
	if (!Number.isSafeInteger(count) || count < 0 || count > messages.length) throw new Error("Invalid message count");
	if (messages[count]?.role === "toolResult") throw new Error("Message count splits a tool batch");
	let start = count - 1;
	while (start >= 0 && messages[start]!.role === "toolResult") start--;
	const assistant = messages[start];
	if (assistant?.role === "assistant") {
		const results = new Set(messages.slice(start + 1, count).map((m) => m.role === "toolResult" ? m.toolCallId : ""));
		if (assistant.content.some((c) => c.type === "toolCall" && !results.has(c.id))) throw new Error("Message count splits a tool batch");
	}
	return clone(messages.slice(0, count));
}

export const canonicalHistory = (messages: readonly AgentMessage[]) => messages.filter(message => message.role !== "system");

/** A retry adds no synthetic input. Its tail is the last persisted user message
 * or the exact completed batch following the final assistant call. */
export function nativeRunInputStart(messages: readonly AgentMessage[]): number {
	const canonical = canonicalHistory(messages);
	const last = canonical.at(-1);
	if (last?.role === "user") return canonical.length - 1;
	let start = canonical.length;
	while (canonical[start - 1]?.role === "toolResult") start--;
	const pose = canonical[start - 1];
	if (start < canonical.length && pose?.role === "assistant" && pose.stopReason === "toolUse") {
		const calls = pose.content.filter(block => block.type === "toolCall");
		const results = canonical.slice(start) as ToolResultMessage[];
		const uniqueCalls = new Set(calls.map(call => call.id)).size === calls.length;
		if (calls.length === results.length && uniqueCalls && calls.every(call => !call.argumentsError && results.filter(result => result.toolCallId === call.id && result.toolName === call.name).length === 1)) return start;
	}
	throw new Error("No runnable persisted input; use .send(id, explicitPrompt, {requestId, purpose:'background'}) to start a task");
}

/** Insert a tool result into the batch that follows the assistant message at
 * `assistantIndex`, in the source order of that message's tool calls. */
export function insertToolResult(messages: AgentMessage[], assistantIndex: number, message: ToolResultMessage): void {
	const assistant = messages[assistantIndex];
	const order = assistant?.role === "assistant" ? assistant.content.filter((c) => c.type === "toolCall").map((c) => c.id) : [];
	const insertion = messages.findIndex((m, i) => i > assistantIndex && m.role === "toolResult" && order.indexOf(m.toolCallId) > order.indexOf(message.toolCallId));
	messages.splice(insertion < 0 ? messages.length : insertion, 0, message);
}
