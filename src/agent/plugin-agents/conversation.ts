import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { JsonValue } from "@earendil-works/pi-ai";
import { Value } from "typebox/value";
import { ANTIGRAVITY_PROVIDER } from "../antigravity/constants.ts";
import { sameAntigravityResume, type StoredPluginAgentRecord } from "../../core/antigravity-resume.ts";
import type { PluginAgentDefinition, PluginAgentInputOptions, PluginAgentService, PluginAgentSnapshot, PluginAgentTool, PluginPendingInput } from "../../core/plugin-agents.ts";
import type { Authority } from "./authority.ts";
import { canonicalHistory, insertToolResult, modelHistory, nativeRunInputStart } from "./history.ts";
import type { createLauncher } from "./launch.ts";
import type { SessionOps } from "./sessions.ts";
import { assertNotRestoring, callIdentifier, clone, identifier, type Session } from "./shared.ts";

/** Validate an external answer and format it as a successful tool result. */
function answerResult(tool: PluginAgentTool, value: unknown, native: boolean) {
	if (tool.resultSchema && !Value.Check(tool.resultSchema, value)) throw new Error(`Invalid answer for ${tool.name}`);
	const serialized = JSON.stringify(value);
	if (serialized === undefined) throw new Error("Answer must be JSON serializable");
	const json: JsonValue = JSON.parse(serialized);
	const result = tool.formatResult ? tool.formatResult(clone(json)) : { content: [{ type: "text" as const, text: serialized }], details: json };
	if (result.isError || !Array.isArray(result.content)) throw new Error("Answer formatter must return a successful tool result");
	if (native && !result.content.some(block => block.type === "image" ? block.data.length > 0 : block.type === "text" && block.text.trim().length > 0)) throw new Error("Native external input must carry an explicit learner answer.");
	return result;
}

/** The transitions that accept input and start a run: send, answer, run. */
export function createConversation(authority: Authority, ops: SessionOps, launch: ReturnType<typeof createLauncher>): Pick<PluginAgentService, "send" | "answer" | "run"> {
	const { open, snapshot, commit, session, definition } = ops;
	const accept = (s: Session, options: PluginAgentInputOptions) => {
		open();
		identifier(options?.requestId, "request id");
		if (options.purpose !== undefined && options.purpose !== "user" && options.purpose !== "background") throw new Error("Invalid call purpose");
		if (s.poisoned) throw s.poisoned;
		definition(s);
		if (s.record.acceptedInputs.includes(options.requestId)) return false;
		if (s.run) throw new Error("Plugin agent session is busy");
		return true;
	};
	const accepted = (s: Session, options: PluginAgentInputOptions, patch: Partial<StoredPluginAgentRecord>, nativeAdmission = false) => {
		commit(s, { ...s.record, ...patch, error: undefined, acceptedInputs: [...s.record.acceptedInputs, options.requestId] }, { nativeAdmission });
	};
	/** Answer a pending native input: the run is reserved now, but the answer is
	 * accepted only at the runtime's verified native-mutation boundary. A failed
	 * local admission must leave the occurrence available for the learner to retry. */
	const answerNative = (s: Session, d: PluginAgentDefinition, pending: PluginPendingInput, nativeInput: { toolCallId: string; toolName: string }, messages: AgentMessage[], options: PluginAgentInputOptions) => {
		if (!accept(s, options)) return snapshot(s);
		if (definition(s) !== d || !s.record.pending.includes(pending)) throw new Error("External input changed before admission");
		authority.requirePendingAuthority(s, d);
		// Use the prepared arguments saved for this exact occurrence, not
		// the raw call in canonical history or a new preparation callback.
		const preparedInput = clone(pending.input) as JsonValue;
		modelHistory(messages); // No unpaired earlier tool batch can ride a new native task.
		const inputStart = canonicalHistory(s.record.messages).length;
		// Snapshot plugin-authored formatter data and input identity before
		// awaiting the engine: the committed answer must be precisely the
		// one whose copy the runtime validated, not later plugin mutation.
		const stagedMessages = clone(messages);
		const stagedOptions = { requestId: options.requestId, purpose: options.purpose };
		const baseRecord = s.record;
		return new Promise<PluginAgentSnapshot>((resolve, reject) => {
			launch(s, d, stagedOptions.purpose ?? "user", inputStart, {
				proof: nativeInput, preparedInput, messages: stagedMessages, committed: false, reject,
				accept: observed => {
					if (s.record !== baseRecord || !sameAntigravityResume(s.record.antigravityResume, observed)) throw new Error("External input changed before admission");
					authority.requirePendingAuthority(s, d);
					accepted(s, stagedOptions, { messages: stagedMessages, pending: [], status: "running", antigravityResume: undefined });
					resolve(snapshot(s));
				},
			});
		});
	};
	return {
		async send(id, text, options) {
			assertNotRestoring();
			const s = session(id);
			if (!accept(s, options)) return snapshot(s);
			if (typeof text !== "string" || !text.trim()) throw new Error("Explicit nonempty prompt required");
			if (s.record.pending.length) throw new Error("External inputs are pending; answer all pending calls before sending");
			const d = definition(s);
			const native = d.model.provider === ANTIGRAVITY_PROVIDER;
			if (native) authority.assertCurrentRecord(s);
			const inputStart = canonicalHistory(s.record.messages).length;
			accepted(s, options, { status: "running", messages: [...s.record.messages, { role: "user", content: text, timestamp: Date.now() }] }, native);
			launch(s, d, options.purpose ?? "user", inputStart);
			return snapshot(s);
		},
		async answer(id, toolCallId, value, options) {
			assertNotRestoring();
			const s = session(id); callIdentifier(toolCallId);
			if (!accept(s, options)) return snapshot(s);
			const pending = s.record.pending.find((p) => p.toolCallId === toolCallId);
			if (!pending) throw new Error(`Pending input not found: ${toolCallId}`);
			const d = definition(s);
			const tool = d.tools?.find((t) => t.name === pending.toolName && t.kind === "input");
			if (!tool) throw new Error(`Input tool unavailable: ${pending.toolName}`);
			const nativeInput = d.model.provider === ANTIGRAVITY_PROVIDER ? { toolCallId, toolName: pending.toolName } : undefined;
			if (nativeInput || authority.nativePending(s)) authority.requirePendingAuthority(s, d);
			const result = answerResult(tool, value, !!nativeInput);
			const remaining = s.record.pending.filter((p) => p !== pending);
			// Source-order tool results, regardless of the order external answers arrive.
			const messages = [...s.record.messages];
			let start = messages.length - 1;
			while (start >= 0 && messages[start]!.role !== "assistant") start--;
			insertToolResult(messages, start, { role: "toolResult", toolCallId, toolName: tool.name,
				content: result.content, details: result.details === undefined ? undefined : JSON.parse(JSON.stringify(result.details)), usage: result.usage, isError: false, timestamp: Date.now() });
			if (nativeInput) return answerNative(s, d, pending, nativeInput, messages, options);
			accepted(s, options, { messages, pending: remaining, status: remaining.length ? "waiting" : "running" });
			if (!remaining.length) launch(s, d, options.purpose ?? "user", canonicalHistory(messages).length - 1);
			return snapshot(s);
		},
		async run(id, options) {
			assertNotRestoring();
			const s = session(id);
			if (!accept(s, options)) return snapshot(s);
			if (s.record.pending.length) throw new Error("External inputs are pending; answer all pending calls before resuming");
			modelHistory(s.record.messages); // Reject unsafe side-effect replay before acceptance.
			if (!s.record.messages.length || s.record.messages.at(-1)?.role === "assistant") throw new Error("No runnable persisted input; use .send(id, explicitPrompt, {requestId, purpose:'background'}) to start a task");
			const d = definition(s);
			const native = d.model.provider === ANTIGRAVITY_PROVIDER;
			let inputStart = 0;
			if (native) {
				authority.assertCurrentRecord(s);
				inputStart = nativeRunInputStart(s.record.messages);
			}
			accepted(s, options, { status: "running" }, native);
			launch(s, d, options.purpose ?? "background", inputStart);
			return snapshot(s);
		},
	};
}
