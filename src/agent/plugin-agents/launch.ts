import type { Agent, AgentEvent, AgentTool } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage, Usage } from "@earendil-works/pi-ai";
import { ANTIGRAVITY_PROVIDER } from "../antigravity/constants.ts";
import { createAppAgent } from "../app-agent.ts";
import { commitLiveAcpSession } from "../antigravity/acp-agent.ts";
import type { PluginAgentDefinition, PluginCallPurpose } from "../../core/plugin-agents.ts";
import type { PiEngine } from "../models.ts";
import { usageWasAdmitted } from "../subscription-request-cycle.ts";
import type { Authority } from "./authority.ts";
import { canonicalHistory, insertToolResult, modelHistory } from "./history.ts";
import type { SessionOps } from "./sessions.ts";
import { clone, errorText, type Run, type ServiceState, type Session, type StagedNativeAnswer } from "./shared.ts";

interface LhPluginAgentGlobal {
	__lhPluginAgentActiveRuns?: number;
}

function adjustActivePluginAgentRuns(delta: number): void {
	const g = globalThis as typeof globalThis & LhPluginAgentGlobal;
	g.__lhPluginAgentActiveRuns = Math.max(0, (g.__lhPluginAgentActiveRuns ?? 0) + delta);
}

export function hasActivePluginAgents(): boolean {
	const g = globalThis as typeof globalThis & LhPluginAgentGlobal;
	return (g.__lhPluginAgentActiveRuns ?? 0) > 0;
}

/** Everything one run's parts share. Created once the engine has resolved. */
interface RunContext {
	s: Session;
	d: PluginAgentDefinition;
	run: Run;
	purpose: PluginCallPurpose;
	inputStart: number;
	staged: StagedNativeAnswer | undefined;
	engine: PiEngine;
	nativeAcp: boolean;
	active: () => void;
	inputs: Map<string, unknown>;
	endedByTool: boolean;
	batchStart: number;
}

export function createLauncher(state: ServiceState, authority: Authority, ops: SessionOps) {
	const { deps, definitions } = state;
	const { commit, notify } = ops;

	const accountUsage = ({ s, d }: RunContext, usage: Usage) => {
		try { deps.onUsage?.(clone(d.model), clone(usage)); } catch {
			// Accounting cannot rewrite committed output; keep failures visible.
			console.error("[plugin-agents] Plugin accounting failure", { definitionId: d.id, sessionId: s.record.id });
		}
	};

	const buildTools = (rc: RunContext): AgentTool[] => (rc.d.tools ?? []).map((tool) => ({
		name: tool.name, label: tool.name, description: tool.description,
		parameters: tool.parameters, prepareArguments: tool.prepareArguments,
		execute: async (id, args, signal, onUpdate) => {
			rc.active();
			if (tool.kind === "input") {
				rc.inputs.set(id, clone(args));
				// Runtime-only sentinel: never emitted as a persisted tool result.
				return { content: [], details: null, terminate: true };
			}
			return tool.execute!(id, args, signal, onUpdate);
		},
	}));

	const buildAgent = (rc: RunContext, tools: AgentTool[]): Agent => {
		const { s, d, purpose, inputStart, staged, engine, nativeAcp, active } = rc;
		let turns = 0;
		const reference = s.record.antigravityResume;
		const savedMessages = staged?.messages ?? s.record.messages;
		const runnable = modelHistory(savedMessages);
		const omitHistoryIndices = new Set<number>();
		if (nativeAcp && runnable.length !== savedMessages.length) {
			const included = new Set(runnable);
			canonicalHistory(savedMessages).slice(0, inputStart).forEach((message, index) => {
				if (!included.has(message)) omitHistoryIndices.add(index);
			});
		}
		return createAppAgent({
			sessionId: s.record.id,
			initialState: {
				systemPrompt: d.instructions, model: engine.model,
				thinkingLevel: engine.level ?? d.model.thinkingLevel,
				// Native fingerprints and handoff indices address the durable
				// history; omit unsafe old batches from handoff context only.
				messages: clone(nativeAcp ? savedMessages : runnable), tools,
			},
			streamFn: engine.streamFn,
			prepareRequest: async () => {
				active();
				if (s.record.pending.length && (!staged || staged.committed)) throw new Error("Cannot request model while external input is unresolved");
				if (nativeAcp) {
					const current = await deps.engineFor(clone(d.model), purpose);
					active();
					if (current.model.provider !== engine.model.provider || current.model.id !== engine.model.id || current.level !== engine.level) throw new Error("Native plugin agent model selection changed during the run");
					authority.assertCurrentRecord(s);
				}
			},
			finishTurn: () => {
				active();
				turns++;
				if (s.record.pending.length || rc.endedByTool || (d.maxTurns !== undefined && turns >= d.maxTurns)) return { action: "end" };
			},
		}, { onUsage: (usage) => accountUsage(rc, usage), runAcp: deps.runAcp, ...(nativeAcp ? {
			chatId: authority.nativeSessionKey(s), resumeOwner: authority.nativeOwner(s),
			resume: reference, invalidateResume: () => { active(); ops.clearResume(s, reference); },
			historyHandoff: { inputStart, ...(omitHistoryIndices.size ? { omitHistoryIndices } : {}) },
			externalInputToolNames: authority.inputToolNames(d),
			pendingExternalInput: staged?.proof,
			preparedExternalInput: staged?.preparedInput,
			beforeExternalInputMutation: staged && (verified => {
				active();
				staged.accept(verified);
				staged.committed = true;
			}),
		} : {}) });
	};

	const saveResult = (rc: RunContext, message: ToolResultMessage) => {
		const { s, batchStart } = rc;
		const messages = [...s.record.messages];
		const old = messages.findIndex((m, i) => i > batchStart && m.role === "toolResult" && m.toolCallId === message.toolCallId);
		if (old >= 0) messages[old] = clone(message);
		else insertToolResult(messages, batchStart, clone(message));
		commit(s, { ...s.record, messages });
	};

	const onMessageEnd = (rc: RunContext, event: Extract<AgentEvent, { type: "message_end" }>) => {
		const { s, nativeAcp } = rc;
		const m = event.message;
		if (m.role === "assistant") {
			rc.inputs.clear();
			s.partial = undefined;
			rc.batchStart = s.record.messages.length;
			const ids = m.content.filter((c) => c.type === "toolCall").map((c) => c.id);
			commit(s, { ...s.record, messages: [...s.record.messages, m],
				...(m.stopReason === "error" ? { error: m.errorMessage ?? "Provider error" } : {}) });
			if (new Set(ids).size !== ids.length) throw new Error("Duplicate tool call IDs in assistant response");
			// This awaited native subscription is the side-effect write barrier.
			if (!nativeAcp && m.stopReason !== "aborted" && usageWasAdmitted(m.usage)) accountUsage(rc, m.usage);
		} else if (m.role === "toolResult" && !rc.inputs.has(m.toolCallId)) saveResult(rc, m);
	};

	const onToolEnd = (rc: RunContext, event: Extract<AgentEvent, { type: "tool_execution_end" }>) => {
		const { s, d, inputs } = rc;
		const tool = d.tools?.find((t) => t.name === event.toolName);
		if (inputs.has(event.toolCallId) && !event.isError) {
			commit(s, { ...s.record, pending: [...s.record.pending, {
				toolCallId: event.toolCallId, toolName: event.toolName, input: inputs.get(event.toolCallId),
			}] });
		} else {
			inputs.delete(event.toolCallId);
			// Checkpoint immediately, even while sibling tools are still running.
			saveResult(rc, { role: "toolResult", toolCallId: event.toolCallId, toolName: event.toolName,
				content: event.result.content ?? [], details: event.result.details, usage: event.result.usage,
				isError: event.isError, ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }), timestamp: Date.now() });
		}
		if (!event.isError && tool?.endRun) rc.endedByTool = true;
	};

	const onEvent = (rc: RunContext, event: AgentEvent) => {
		const { s, run, staged } = rc;
		rc.active();
		// Preflight can emit an assistant error. Until the native
		// mutation barrier, neither output nor answer is durable.
		if (staged && !staged.committed) return;
		if (event.type === "message_update") {
			// Keep ONE SDK-owned latest partial; copy only on observation/flush.
			if (event.message.role !== "assistant") return;
			s.partial = event.message;
			if (!s.timer) {
				s.timer = setTimeout(() => { if (!state.disposed && !run.cancelled) notify(s); }, 100);
				s.timer.unref?.();
			}
		} else if (event.type === "message_end") onMessageEnd(rc, event);
		else if (event.type === "tool_execution_end") onToolEnd(rc, event);
	};

	/** Record the run's outcome once the agent has stopped. */
	const settle = (rc: RunContext, agent: Agent) => {
		const { s, staged, nativeAcp } = rc;
		if (staged && !staged.committed) {
			const failure = agent.state.messages.findLast(message => message.role === "assistant" && message.stopReason === "error");
			throw new Error(failure?.role === "assistant" ? failure.errorMessage ?? "Native external input admission failed" : "Native external input admission failed");
		}
		const last = [...s.record.messages].reverse().find((m) => m.role === "assistant");
		const status = last?.role === "assistant" && last.stopReason === "error" ? "error"
			: last?.role === "assistant" && last.stopReason === "aborted" ? "interrupted"
			: s.record.pending.length ? "waiting" : "idle";
		if (nativeAcp && (status === "idle" || status === "waiting")) {
			const pending = s.record.pending[0];
			const proof = pending && { toolCallId: pending.toolCallId, toolName: pending.toolName };
			authority.assertCurrentRecord(s);
			const synchronized = s.record.pending.length <= 1 ? commitLiveAcpSession(authority.nativeSessionKey(s), s.record.messages, proof) : undefined;
			// Publish success/waiting and its native continuation authority
			// together. A saved answer or tool effect is not proof that
			// the native session synchronized successfully.
			if (synchronized) commit(s, { ...s.record, status, antigravityResume: synchronized });
			else commit(s, { ...s.record, antigravityResume: undefined, status: "error", error: proof
				? "Native session could not synchronize the pending input; the input occurrence remains saved."
				: "Native session could not synchronize this run for continuation; its completed output remains saved." });
		} else commit(s, { ...s.record, status });
	};

	return (s: Session, d: PluginAgentDefinition, purpose: PluginCallPurpose, inputStart: number, staged?: StagedNativeAnswer) => {
		const run: Run = { controller: new AbortController(), native: d.model.provider === ANTIGRAVITY_PROVIDER, cancelled: false, staged };
		s.run = run; // Reserve the writer before engine resolution or any other await.
		adjustActivePluginAgentRuns(1);
		const active = () => {
			const retired = state.disposed || s.run !== run || run.cancelled || run.controller.signal.aborted;
			if (retired || s.poisoned || definitions.get(d.id) !== d) {
				throw new Error("Plugin agent run cancelled or unavailable");
			}
		};
		void (async () => {
			try {
				const engine = await deps.engineFor(clone(d.model), purpose);
				active();
				const nativeAcp = engine.model.provider === ANTIGRAVITY_PROVIDER;
				if ((nativeAcp || d.model.provider === ANTIGRAVITY_PROVIDER) && (engine.model.provider !== d.model.provider || engine.model.id !== d.model.id)) throw new Error("Native plugin agent model selection changed");
				if (nativeAcp) authority.assertCurrentRecord(s);
				if (staged) authority.requirePendingAuthority(s, d);
				const rc: RunContext = { s, d, run, purpose, inputStart, staged, engine, nativeAcp, active,
					inputs: new Map(), endedByTool: false, batchStart: s.record.messages.length };
				const agent = buildAgent(rc, buildTools(rc));
				run.agent = agent;
				agent.subscribe((event) => onEvent(rc, event));
				await agent.continue();
				active();
				settle(rc, agent);
			} catch (error) {
				if (staged && !staged.committed) {
					// A local refusal preserves the canonical pending input and
					// request ID, so the same answer may be retried after recovery.
					staged.reject(s.poisoned ?? error);
				} else if (!state.disposed && !run.cancelled && !s.poisoned) {
					try { commit(s, { ...s.record, status: "error", error: errorText(error) }); } catch { /* commit already failed closed */ }
				}
			} finally {
				adjustActivePluginAgentRuns(-1);
				if (s.run === run) s.run = undefined;
				if (!state.disposed) { s.partial = undefined; notify(s); }
			}
		})();
	};
}
