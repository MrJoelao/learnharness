import type { Agent, AgentEvent, AgentMessage, AgentState } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ImageContent, JsonValue, ToolCall } from "@earendil-works/pi-ai";

import type { AntigravityResumeReference } from "../../core/antigravity-resume.ts";
import type { PluginQuestionOccurrence } from "../../core/plugin-questions.ts";
import type { NativeAnnotatedQuestionAck } from "../plugin-question-tools.ts";
import type { LessonReplayRefusal } from "./acp-prompt.ts";
import { AcpRun, defaultRunAcp, type RunAcpBinary } from "./acp-run.ts";
import { closeLiveAcpSession, type AcpPendingExternalInput } from "./acp-resume.ts";
import type { AcpHistoryHandoffOptions } from "./handoff.ts";

export { ACP_ARGS, acpStopReason, acpUsage, createAssistantSnapshot, defaultRunAcp, isLearnHarnessPermissionRequest } from "./acp-run.ts";
export type { RunAcpBinaryOptions, RunAcpBinary } from "./acp-run.ts";
export { buildAcpPromptBlocks, closeLiveAcpSession, commitLiveAcpSession, hasEphemeralAcpResume, verifyAcpExternalInputOccurrence, verifyAcpResumePrefix } from "./acp-resume.ts";
export type { AcpPendingExternalInput } from "./acp-resume.ts";

export interface AcpFrontendOptions {
	/** Unique live/candidate ownership key (service instance + record, for managed agents). */
	chatId?: string;
	/** Host-only durable binding identity. Must name the same actual record across
	 * service restarts; never used as an in-memory authority or map key. */
	resumeOwner?: string;
	onUsage?: (usage: AssistantMessage["usage"], model: string) => void;
	runAcp?: RunAcpBinary;
	/** Permit for each native inference span. Local MCP execution does not hold it. */
	acquireRequest?: (signal: AbortSignal) => Promise<() => void>;
	resume?: AntigravityResumeReference;
	invalidateResume?: () => void;
	normalizeAssistant?: (message: AssistantMessage) => AssistantMessage;
	onPromptDispatched?: (messages: readonly AgentMessage[]) => void;
	/** Managed plugin host's declared input tools, not plugin-supplied predicates. */
	externalInputToolNames?: readonly string[];
	/** Main tutoring host only: a successful turn must have visible text or an
	 * actual admitted LearnHarness tool call, not merely native actions. */
	requireVisibleReply?: boolean;
	/** Main teaching host's exact ledger-owned annotated question tools. */
	annotatedQuestionToolNames?: readonly string[];
	attestAnnotatedQuestionAck?: (assistant: AssistantMessage, call: ToolCall, result: unknown) => NativeAnnotatedQuestionAck | undefined;
	/** Supplied only by the host's explicit answer operation. */
	pendingExternalInput?: AcpPendingExternalInput;
	/** Saved prepared arguments for that occurrence, not newly executed preparation. */
	preparedExternalInput?: JsonValue;
	/** Synchronous host acceptance of a staged, locally verified external answer.
	 * Atomically accept the answer and invalidate the exact observed reference
	 * (possibly missing on a fresh handoff). A thrown refusal leaves both unchanged. */
	beforeExternalInputMutation?: (reference: AntigravityResumeReference | undefined) => void;
	/** Durable host only. Canonical prefix preceding the current request,
	 * excluding the SDK system message. Archived context is never appended
	 * to the host transcript as a synthetic message. A durable host may omit
	 * historical indices its ordinary model projection already excludes. */
	historyHandoff?: {
		inputStart: number;
		/** Main tutoring host only: budget text when the prompt replays history. */
		tutoringReplay?: true;
		/** Report this scoped local refusal before the host settles ownership. */
		onReplayRefused?: (refusal: LessonReplayRefusal) => void;
		omitHistoryIndices?: ReadonlySet<number>;
		/** Main host's already validated sibling calls and real saved results. */
		requiredBatch?: { calls: readonly PluginQuestionOccurrence[]; resultMessageIds: readonly string[] };
	};
	/** Side-thread host only: quote the lesson/anchor on first dispatch and
	 * current working context on each dispatch, without inventing saved turns. */
	sidePromptContext?: { before?: string; after?: string; freshLesson?: () => Pick<AcpHistoryHandoffOptions, "lessonContext" | "lessonTurns"> };
}

type Listener = (event: AgentEvent, signal: AbortSignal) => void | Promise<void>;

/** Native ACP owns model scheduling. The wrapper uses only Pi's public state,
 * hooks and event contract, and owns its own queues/liveness. No Pi agent loop
 * is run in parallel with AGY. */
export function createAcpFrontendAgent(base: Agent, onUsageOrOpts?: ((usage: AssistantMessage["usage"], model: string) => void) | AcpFrontendOptions, runAcpArg?: RunAcpBinary): Agent {
	const opts: AcpFrontendOptions = typeof onUsageOrOpts === "function" ? { onUsage: onUsageOrOpts, runAcp: runAcpArg } : onUsageOrOpts ?? {};
	const { chatId } = opts;
	const runAcp = opts.runAcp ?? defaultRunAcp;
	const resume = { reference: opts.resume };
	const listeners = new Set<Listener>();
	const steering: AgentMessage[] = [];
	const followUps: AgentMessage[] = [];
	let active: { controller: AbortController; done: Promise<void>; steer: () => void } | undefined;
	let streamingMessage: AgentMessage | undefined;
	let errorMessage: string | undefined;
	const pendingToolCalls = new Set<string>();
	const state = new Proxy(base.state, {
		get(target, prop) {
			switch (prop) {
				case "isStreaming": return !!active;
				case "streamingMessage": return streamingMessage;
				case "errorMessage": return errorMessage;
				case "pendingToolCalls": return pendingToolCalls;
				default: return Reflect.get(target, prop, target);
			}
		},
		set(target, prop, value) { return Reflect.set(target, prop, value, target); },
	});

	const emit = async (event: AgentEvent, signal: AbortSignal) => {
		switch (event.type) {
			case "message_start": case "message_update": streamingMessage = event.message; break;
			case "message_end": streamingMessage = undefined; state.messages.push(event.message); break;
			case "tool_execution_start": pendingToolCalls.add(event.toolCallId); break;
			case "tool_execution_end": pendingToolCalls.delete(event.toolCallId); break;
			case "turn_end": if (event.message.role === "assistant" && event.message.stopReason === "error") errorMessage = event.message.errorMessage; break;
		}
		for (const listener of listeners) await listener(event, signal);
	};

	function start(input: AgentMessage[] = []): Promise<void> {
		if (active) return Promise.reject(new Error("Agent is already running"));
		const controller = new AbortController();
		const currentRun = { controller, done: Promise.resolve(), steer: () => {} };
		active = currentRun;
		errorMessage = undefined;
		currentRun.done = Promise.resolve().then(() => {
			const run = new AcpRun(base, state, opts, runAcp, resume, steering, followUps, controller.signal, emit);
			return run.run(input, callback => { currentRun.steer = callback; });
		}).finally(() => {
			active = undefined;
			streamingMessage = undefined;
			pendingToolCalls.clear();
		});
		return currentRun.done;
	}

	return new Proxy(base, {
		get(target, prop, receiver) {
			switch (prop) {
				case "state": return state as AgentState;
				case "signal": return active?.controller.signal;
				case "subscribe": return (listener: Listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
				case "abort": return () => active?.controller.abort();
				case "waitForIdle": return () => active?.done ?? Promise.resolve();
				case "steer": return (message: AgentMessage) => { steering.push(message); active?.steer(); };
				case "followUp": return (message: AgentMessage) => { followUps.push(message); };
				case "clearSteeringQueue": return () => { steering.length = 0; };
				case "clearFollowUpQueue": return () => { followUps.length = 0; };
				case "clearAllQueues": return () => { steering.length = followUps.length = 0; };
				case "hasQueuedMessages": return () => !!(steering.length || followUps.length);
				case "peekQueuedMessages": return () => steering.length ? steering.slice(0, base.steeringMode === "all" ? undefined : 1) : followUps.slice(0, base.followUpMode === "all" ? undefined : 1);
				case "reset": return () => { if (active) throw new Error("Agent is already running"); steering.length = followUps.length = 0; base.reset(); if (chatId) void closeLiveAcpSession(chatId); };
				case "prompt": return (input: string | AgentMessage | AgentMessage[], images: ImageContent[] = []) => start(typeof input === "string" ? [{ role: "user", content: [{ type: "text", text: input }, ...images], timestamp: Date.now() }] : Array.isArray(input) ? input : [input]);
				case "continue": return () => start();
				default: return Reflect.get(target, prop, receiver);
			}
		},
	});
}
