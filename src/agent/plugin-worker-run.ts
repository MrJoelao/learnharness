import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolResultMessage, Usage } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { PluginWorkerContext, PluginWorkerDefinition } from "../core/plugin-workers.ts";
import { validatePluginSchema } from "../core/plugin-validation.ts";
import { accumulateJobUsage, piUsageToStep } from "../core/contracts/jobs.ts";
import type { PiEngine } from "./models.ts";
import type { AnyAgentTool } from "./tool-execute.ts";
import { usageWasAdmitted } from "./subscription-request-cycle.ts";
import { runSubagent } from "./subagents/pi-run.ts";
import { ANTIGRAVITY_PROVIDER } from "./antigravity/constants.ts";
import { json } from "./plugin-worker-input.ts";
import { type Host, type Task, TIMEOUT_ERROR, clearTimer, clone, commit, expired, finish, newTask, notify, terminal, text } from "./plugin-worker-task.ts";

type SubagentOptions = Parameters<typeof runSubagent>[1];

/** Per-execution state shared by the run phases. */
interface Run {
	h: Host;
	t: Task;
	engine: PiEngine;
	nativeAcp: boolean;
	batchStart: number;
	active: () => void;
}

function freeze<T>(value: T): T {
	if (value && typeof value === "object") { for (const child of Object.values(value)) freeze(child); Object.freeze(value); }
	return value;
}

async function abortable<T>(value: T | Promise<T>, signal: AbortSignal): Promise<T> {
	const error = () => Object.assign(new Error("Task execution aborted"), { name: "AbortError" });
	if (signal.aborted) throw error();
	let abort!: () => void;
	const cancelled = new Promise<never>((_resolve, reject) => { abort = () => reject(error()); signal.addEventListener("abort", abort, { once: true }); });
	try { return await Promise.race([Promise.resolve(value), cancelled]); }
	finally { signal.removeEventListener("abort", abort); }
}

/** Throws unless the task may still run; expiry fails the task first. */
function guard(h: Host, t: Task): () => void {
	return () => {
		const stopped = h.disposed || t.closed || t.controller.signal.aborted;
		if (stopped || t.poisoned || t.record.status !== "running") throw t.poisoned ?? new Error("Task is no longer running");
		if (expired(t)) { finish(h, t, "failed", TIMEOUT_ERROR); throw new Error(TIMEOUT_ERROR.message); }
	};
}

const modelEngine = (h: Host, t: Task) => abortable(h.deps.engineFor(clone(t.record.model), t.record.purpose, clone(t.record.options)), t.controller.signal);

function wrapTool(tool: AnyAgentTool, names: Set<string>, active: () => void): AnyAgentTool {
	if (typeof tool.name !== "string" || !tool.name.length) throw new Error("Worker tool name is required");
	if (names.has(tool.name)) throw new Error(`Duplicate/reserved worker tool name: ${tool.name}`);
	names.add(tool.name); validatePluginSchema(tool.parameters);
	if (typeof tool.execute !== "function") throw new Error(`Worker tool execute is required: ${tool.name}`);
	return { ...tool, parameters: clone(tool.parameters),
		...(tool.prepareArguments ? { prepareArguments: (...args) => { active(); return tool.prepareArguments!(...args); } } : {}),
		execute: async (...args) => { active(); return tool.execute(...args); } };
}

function submitResultTool(h: Host, t: Task, d: PluginWorkerDefinition, context: PluginWorkerContext, active: () => void, resultValidator: ReturnType<typeof validatePluginSchema>): AnyAgentTool {
	return { name: "submit_result", label: "Submit result", description: "Submit the final task result. Correct schema/semantic errors and retry if the result is rejected.",
		parameters: Type.Object({ result: d.resultSchema }, { additionalProperties: false }), executionMode: "sequential",
		execute: async (_id, args) => {
			active();
			const result = freeze(json((args as { result: unknown }).result));
			try { await d.validateResult?.(result, context); }
			catch (error) { active(); return { content: [{ type: "text", text: text(error) }], details: null, isError: true }; }
			active();
			if (!resultValidator.Check(result)) throw new Error("Result no longer satisfies its schema");
			commit(h, t, { ...t.record, status: "succeeded", result, completedAt: new Date().toISOString(), activity: "result accepted" });
			return { content: [{ type: "text", text: "Task result accepted" }], details: null, terminate: true };
		},
	};
}

function workerTools(h: Host, t: Task, d: PluginWorkerDefinition, context: PluginWorkerContext, active: () => void): AnyAgentTool[] {
	const resultValidator = validatePluginSchema(d.resultSchema);
	const names = new Set(["submit_result"]);
	const tools = (d.tools?.(context) ?? []).map(tool => wrapTool(tool, names, active));
	tools.push(submitResultTool(h, t, d, context, active, resultValidator));
	return tools;
}

/** ACP reports the aggregate after tool checkpoints, not once per assistant
 * snapshot, so the model selection is re-checked before every request. */
async function nativeBeforeRequest(r: Run): Promise<void> {
	r.active();
	const current = await modelEngine(r.h, r.t);
	r.active();
	if (current.model.provider !== r.engine.model.provider || current.model.id !== r.engine.model.id || current.level !== r.engine.level) throw new Error("Native worker model selection changed during the task");
}

function accountUsage({ h, t }: Run, usage: Usage): void {
	try { h.deps.onUsage?.(clone(t.record.model), clone(usage)); }
	catch (error) { // Accounting writes are host persistence, never a model-correctable error.
		const failure = new Error(`Plugin task accounting storage failed: ${text(error)}`);
		try { finish(h, t, "failed", { code: "storage_error", message: failure.message }); }
		finally { t.poisoned ??= failure; t.controller.abort(); notify(h, t); }
		throw failure;
	}
}

function onNativeUsage(r: Run, usage: Usage): void {
	const { h, t, engine } = r;
	// The successful result remains durable.
	if (h.disposed || t.closed || t.poisoned) return;
	commit(h, t, { ...t.record, usage: accumulateJobUsage(t.record.usage, `${engine.model.provider}:${engine.model.id}`, piUsageToStep(usage)) });
	accountUsage(r, usage);
}

function saveResult({ h, t, batchStart }: Run, message: ToolResultMessage): void {
	const messages = [...t.record.messages];
	const old = messages.findIndex((m, i) => i > batchStart && m.role === "toolResult" && m.toolCallId === message.toolCallId);
	if (old >= 0) messages[old] = clone(message);
	else {
		const assistant = messages[batchStart];
		const order = assistant?.role === "assistant" ? assistant.content.filter(c => c.type === "toolCall").map(c => c.id) : [];
		const insertion = messages.findIndex((m, i) => i > batchStart && m.role === "toolResult" && order.indexOf(m.toolCallId) > order.indexOf(message.toolCallId));
		messages.splice(insertion < 0 ? messages.length : insertion, 0, clone(message));
	}
	commit(h, t, { ...t.record, messages });
}

function onPartial({ h, t }: Run, message: AssistantMessage): void {
	t.partial = message;
	if (t.flush) return;
	t.flush = setTimeout(() => { if (!h.disposed && !t.closed) notify(h, t); }, 100);
	t.flush.unref?.();
}

function onAssistantEnd(r: Run, m: AssistantMessage): void {
	const { h, t } = r;
	t.partial = undefined; r.batchStart = t.record.messages.length;
	const called = m.content.filter(c => c.type === "toolCall").map(c => c.id);
	const usage = !r.nativeAcp && m.stopReason !== "aborted" && usageWasAdmitted(m.usage);
	commit(h, t, { ...t.record, messages: [...t.record.messages, m], turns: t.record.turns + 1,
		...(usage ? { usage: accumulateJobUsage(t.record.usage, `${m.provider}:${m.model}`, piUsageToStep(m.usage)) } : {}) });
	if (usage) accountUsage(r, m.usage);
	if (new Set(called).size === called.length) return;
	const message = "Duplicate tool call IDs in response";
	finish(h, t, "failed", { code: "run_error", message });
	throw new Error(message);
}

function onToolEnd(r: Run, event: Extract<AgentEvent, { type: "tool_execution_end" }>): void {
	saveResult(r, { role: "toolResult", toolCallId: event.toolCallId, toolName: event.toolName, content: event.result.content ?? [], details: event.result.details,
		usage: event.result.usage, isError: event.isError, ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }), timestamp: Date.now() });
}

function onEvent(r: Run, event: AgentEvent): void {
	const { h, t } = r;
	if (h.disposed || t.closed || t.poisoned || t.controller.signal.aborted) throw t.poisoned ?? new Error("Task writer is closed");
	switch (event.type) {
		case "message_update":
			if (event.message.role === "assistant") onPartial(r, event.message);
			return;
		case "message_end":
			if (event.message.role === "assistant") onAssistantEnd(r, event.message);
			else if (event.message.role === "toolResult") saveResult(r, event.message);
			return;
		case "tool_execution_start":
			if (!terminal(t.record)) commit(h, t, { ...t.record, activity: `tool: ${event.toolName}` });
			return;
		case "tool_execution_end":
			onToolEnd(r, event);
			return;
		default:
	}
}

function subagentOptions(r: Run, d: PluginWorkerDefinition): SubagentOptions {
	const { h, t } = r;
	return { engine: r.engine, systemPrompt: d.instructions, messages: clone(t.record.messages), maxTurns: t.record.maxTurns, abortSignal: t.controller.signal,
		runAcp: h.deps.runAcp,
		beforeRequest: r.nativeAcp ? () => nativeBeforeRequest(r) : r.active,
		shouldStop: () => terminal(t.record),
		...(r.nativeAcp ? { onUsage: (usage: Usage) => onNativeUsage(r, usage) } : {}),
		onEvent: (event: AgentEvent) => onEvent(r, event),
	};
}

function concludeRun({ h, t, active }: Run): void {
	if (terminal(t.record)) return;
	active();
	const exhausted = t.record.maxTurns !== undefined && t.record.turns >= t.record.maxTurns;
	finish(h, t, "failed", exhausted
		? { code: "max_turns", message: "Worker exhausted maxTurns without an accepted result" }
		: { code: "no_result", message: "Worker finished without submitting a result" });
}

function settleFailure(h: Host, t: Task, error: unknown): void {
	if (terminal(t.record) || t.poisoned || h.disposed) return;
	try { finish(h, t, "failed", expired(t) ? TIMEOUT_ERROR : { code: "run_error", message: text(error) }); } catch { /* Storage poison is already visible. */ }
}

/** The awaits stay inline here: each phase boundary is a real suspension point. */
export async function execute(h: Host, t: Task, d: PluginWorkerDefinition): Promise<void> {
	try {
		if (h.disposed || terminal(t.record)) return;
		const active = guard(h, t);
		commit(h, t, { ...t.record, status: "running", activity: "starting" });
		active();
		const engine = await modelEngine(h, t);
		active();
		const context: PluginWorkerContext = Object.freeze({ taskId: t.record.id, input: freeze(json(t.record.input)), signal: t.controller.signal });
		const tools = workerTools(h, t, d, context, active);
		const nativeAcp = engine.model.provider === ANTIGRAVITY_PROVIDER;
		t.nativeRunning = nativeAcp;
		const run: Run = { h, t, engine, nativeAcp, active, batchStart: t.record.messages.length };
		await runSubagent(tools, subagentOptions(run, d));
		concludeRun(run);
	} catch (error) {
		settleFailure(h, t, error);
	} finally {
		clearTimer(t, "flush");
		t.partial = undefined;
		t.closed = true;
		notify(h, t);
	}
}
