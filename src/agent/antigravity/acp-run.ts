import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";

import type { Agent, AgentContext, AgentEvent, AgentMessage, AgentState, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, Model, StopReason, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";

import packageMetadata from "../../../package.json" with { type: "json" };
import { externalCliEnv } from "../../core/auth-env.ts";
import { isAntigravityQuotaNotice } from "../../core/turn-error.ts";
import { validAntigravityResume, type AntigravityResumeReference } from "../../core/antigravity-resume.ts";
import { ANTIGRAVITY_TOOL_REQUEST_UNANSWERED } from "../../core/contracts/antigravity.ts";
import type { LhMessage } from "../../core/native-messages.ts";
import { QUESTION_TOOLS } from "../../core/pending.ts";
import { createPendingAssistantMessage, markUnadmittedUsage } from "../subscription-request-cycle.ts";
import type { AcpFrontendOptions } from "./acp-agent.ts";
import { AcpClient, type AcpContentBlock, type AcpPromptResult, type AcpSessionUpdate, type AcpUsage } from "./acp-client.ts";
import { buildFreshPrompt, buildResumePrompt, LessonReplayRefusal } from "./acp-prompt.ts";
import {
	buildAcpPromptBlocks, candidates, canonicalMessages, claimedWorkspaces, ephemeralReferences, finalExternalCall, hash, isEmptyExternalAck, isRecord,
	liveChatSessions, projectionFingerprint, resumeScratchCwd, retiringSessions, sameExternalInput,
	type AcpPendingExternalInput, type LiveAcpChatSession, type PendingQuestion, type ResumeCandidate, type ResumeConfig,
} from "./acp-resume.ts";
import { getAntigravityBinary } from "./binary.ts";
import { antigravityRuntimeAllowed } from "./catalog.ts";
import { AntigravityError } from "./constants.ts";
import { assertAntigravityRuntime } from "./installation.ts";
import { ACP_MCP_SERVER_NAME, createDirectMcpServer, type DirectMcpCallbacks, type DirectMcpServer } from "./mcp-server.ts";
import { selectAntigravityModel } from "./model-selection.ts";
import { createAcpScratchDirectory } from "./scratch-directory.ts";
import { ensureNonEmptyAcpPrompt, hasAcpPromptContent } from "./transcript.ts";
import { agyDiagnostic, agyDiagnosticEnabled, createAgyActionDiagnostics } from "./diagnostics.ts";

export type RunAcpBinaryOptions = { cwd: string; env: NodeJS.ProcessEnv };
export type RunAcpBinary = (args: string[], options: RunAcpBinaryOptions) => ChildProcessWithoutNullStreams | null;

const CANCEL_GRACE_MS = 5_000;
export const ACP_ARGS = ["acp", "--stdio", "--include-default-customizations=false", "--sandbox", "--process-per-session"];

export function acpStopReason(reason: string | undefined): Exclude<StopReason, "pending" | "toolUse"> {
	switch (reason) {
		case "end_turn": case "stop_sequence": return "stop";
		case "max_tokens": case "max_turn_requests": return "length";
		case "cancelled": return "aborted";
		default: return "error";
	}
}

const RUNTIME_UNAVAILABLE = "Antigravity is not enabled or the native model catalog is unavailable";
const RETIREMENT_FAILED = "Antigravity process retirement could not be confirmed; its native session cannot be safely resumed";
const APP_STOP_UNCONFIRMED = "Antigravity did not confirm the application-ended native turn; its session cannot be safely resumed";
const UNSYNCHRONIZED_END = "Antigravity finished with an unsynchronized native session; its session cannot be safely resumed";
const FILE_TOOL_GUIDANCE = "For learner files, use the LearnHarness file tools. If no LearnHarness file tool can read it or the result is unreadable, tell the learner what happened and ask for the file in a supported format. Don’t use a shell command to work around it.";
class NativeResumeUnavailable extends Error {}

export function defaultRunAcp(args: string[], options: RunAcpBinaryOptions): ChildProcessWithoutNullStreams | null {
	if (!antigravityRuntimeAllowed()) throw new Error(RUNTIME_UNAVAILABLE);
	const binary = getAntigravityBinary();
	// On POSIX the owned group includes AGY's per-session worker. Never send
	// group signals to an injected runner or an arbitrary existing process.
	return binary ? spawn(binary, args, { cwd: options.cwd, env: { ...options.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" }, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"], windowsHide: true }) : null;
}

export function createAssistantSnapshot(model: Model<Api>): AssistantMessage & Pick<LhMessage, "cliContextWindow" | "cliContextUsed"> {
	return createPendingAssistantMessage(model);
}

export function acpUsage(usage: AcpUsage): AssistantMessage["usage"] {
	const input = usage.inputTokens ?? 0;
	const output = (usage.outputTokens ?? 0) + (usage.thoughtTokens ?? 0);
	const cacheRead = usage.cachedReadTokens ?? 0;
	const cacheWrite = usage.cachedWriteTokens ?? 0;
	return { input, output, cacheRead, cacheWrite, totalTokens: usage.totalTokens ?? (input + output + cacheRead + cacheWrite), cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
}

/** Only explicitly identified LearnHarness MCP tools may receive permission. */
export function isLearnHarnessPermissionRequest(params: Record<string, unknown>, activeTools: readonly { name: string }[]): boolean {
	const toolCall = params.toolCall as { name?: unknown; title?: unknown } | undefined;
	// A display title is not an identity. Native AGY may omit the name;
	// such a permission request cannot be safely approved by this host.
	const names = activeTools.map(tool => `mcp_${ACP_MCP_SERVER_NAME}_${tool.name}`);
	if (typeof toolCall?.name !== "string" || !names.includes(toolCall.name)) return false;
	// The observed native "Run <exact name>" title cannot authorize a
	// call, but an explicit conflicting registered identity is a refusal.
	return !names.some(name => name !== toolCall.name && toolCall.title === `Run ${name}`);
}

function validResumeResponse(value: unknown, sessionId: string): value is Record<string, unknown> {
	// ACP resume succeeds with a result object, optional session config and
	// metadata. The ID is implicit; if supplied it must agree with the request.
	const validField = (key: string, entry: unknown): boolean => {
		switch (key) {
			case "sessionId": return entry === sessionId;
			case "configOptions": return Array.isArray(entry) && entry.every(isRecord);
			case "models": case "modes": case "_meta": return isRecord(entry);
			default: return false;
		}
	};
	return isRecord(value) && Object.entries(value).every(([key, entry]) => validField(key, entry));
}

const drain = (queue: AgentMessage[], mode: "all" | "one-at-a-time") => queue.splice(0, mode === "all" ? queue.length : 1);

function readChunkText(update: AcpSessionUpdate): string | undefined {
	if (update.sessionUpdate !== "agent_message_chunk" && update.sessionUpdate !== "agent_thought_chunk") return;
	const content = update.content;
	if (!isRecord(content) || content.type !== "text" || typeof content.text !== "string" || !content.text) return;
	return content.text;
}

function terminalError(reason: StopReason, silentReply: boolean | undefined, unapprovedToolRequest: boolean): string | undefined {
	// Still a failed turn for retry and resume: a host notice must not
	// become fabricated assistant text in the native transcript.
	if (silentReply) return unapprovedToolRequest ? ANTIGRAVITY_TOOL_REQUEST_UNANSWERED : "Antigravity ended the turn without a reply or question";
	if (reason === "error") return "Antigravity did not complete the request";
	if (reason === "aborted") return "Request was aborted";
}


export class AcpRun {
	private readonly initialCount: number;
	private model: Model<Api>;
	private level: ThinkingLevel;
	private live: LiveAcpChatSession | undefined;
	private current: ReturnType<typeof createAssistantSnapshot> | undefined;
	private blockIndex: number | undefined;
	private contextWindow: number | undefined;
	private contextUsed: number | undefined;
	private toolAssistant: AssistantMessage | undefined;
	private pendingQuestion: PendingQuestion | undefined;
	private externalAck: AcpPendingExternalInput | undefined;
	private annotatedAck: ResumeCandidate["annotatedAck"];
	private appStopped = false;
	private lateWork = false;
	private turnOpen = false;
	private dispatched = false;
	private promptAdmitted = false;
	private candidate: ResumeCandidate | undefined;
	private retired: boolean | undefined;
	private uncertain = false;
	private releasePermit: (() => void) | undefined;
	private cancelTimer: ReturnType<typeof setTimeout> | undefined;
	private unsubscribe: (() => void) | undefined;
	private detachClose: (() => void) | undefined;
	private updateTail = Promise.resolve();
	private updateError: unknown;
	private steeringTask: Promise<void> | undefined;
	private inTool = false;
	private terminal = false;
	private toolStarts = 0;
	private unapprovedToolRequest = false;
	private claimedWorkspace: string | undefined;
	private workspaceMayHaveWriter = false;
	private actionDiagnostics: ReturnType<typeof createAgyActionDiagnostics> | undefined;
	private readonly bufferedUpdates: Array<() => void> = [];
	private readonly connection = new AbortController();
	private latest: Promise<AcpPromptResult> | undefined;
	private readonly outstanding = new Set<Promise<AcpPromptResult>>();
	private latestWirePrompt: symbol | undefined;
	private readonly wirePending = new Set<symbol>();

	private readonly promptUsages: AcpUsage[] = [];
	private readonly permitSignal: AbortSignal;
	private mutationStarted = false;

	constructor(
		private readonly base: Agent,
		private readonly state: AgentState,
		private readonly opts: AcpFrontendOptions,
		private readonly runAcp: RunAcpBinary,
		private readonly resume: { reference: AntigravityResumeReference | undefined },
		private readonly steering: AgentMessage[],
		private readonly followUps: AgentMessage[],
		private readonly signal: AbortSignal,
		private readonly publish: (event: AgentEvent, signal: AbortSignal) => Promise<void>,
	) {
		this.initialCount = state.messages.length;
		this.model = state.model;
		this.level = state.thinkingLevel;
		this.permitSignal = AbortSignal.any([signal, this.connection.signal]);
	}

	private context(): AgentContext {
		return { messages: [...this.state.messages], tools: [...this.state.tools] };
	}

	private emit(event: AgentEvent): Promise<void> {
		if (event.type === "tool_execution_start") this.toolStarts++;
		return this.publish(event, this.signal);
	}

	private serialize<T>(work: () => Promise<T>): Promise<T> {
		const task = this.updateTail.then(work);
		this.updateTail = task.then(() => {}, error => { this.updateError = error; this.live?.client.close(); });
		return task;
	}

	private async append(message: AgentMessage) {
		await this.emit({ type: "message_start", message });
		await this.emit({ type: "message_end", message });
	}

	private async startTurn() {
		if (this.turnOpen) return;
		this.turnOpen = true;
		await this.emit({ type: "turn_start" });
	}

	private async ensureAssistant() {
		if (!this.current) {
			await this.startTurn();
			this.current = createAssistantSnapshot(this.model);
			if (this.contextWindow !== undefined) this.current.cliContextWindow = this.contextWindow;
			if (this.contextUsed !== undefined) this.current.cliContextUsed = this.contextUsed;
			await this.emit({ type: "message_start", message: this.current });
		}
		return this.current;
	}

	private async finishBlock() {
		if (!this.current || this.blockIndex === undefined) return;
		const block = this.current.content[this.blockIndex];
		if (block?.type === "text") await this.emit({ type: "message_update", message: this.current, assistantMessageEvent: { type: "text_end", contentIndex: this.blockIndex, content: block.text, partial: this.current } });
		if (block?.type === "thinking") await this.emit({ type: "message_update", message: this.current, assistantMessageEvent: { type: "thinking_end", contentIndex: this.blockIndex, content: block.thinking, partial: this.current } });
		this.blockIndex = undefined;
	}

	/** The CLI reports an exhausted quota as ordinary reply text. When the
	 * whole turn is exactly that notice, drop it from the reply and return
	 * it as the failure message instead. */
	private takeQuotaNotice(): string | undefined {
		const assistant = this.current;
		if (this.toolStarts || !assistant || !assistant.content.length || assistant.content.some((block) => block.type === "toolCall")) return;
		const text = assistant.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("").trim();
		if (!isAntigravityQuotaNotice(text)) return;
		assistant.content = [];
		this.blockIndex = undefined;
		return text;
	}

	private async flushAssistant(reason: StopReason, error?: string, usage?: AcpUsage) {
		const assistant = await this.ensureAssistant();
		await this.finishBlock();
		assistant.stopReason = reason;
		if (error) assistant.errorMessage = error;
		if (usage) assistant.usage = acpUsage(usage);
		if (!this.promptAdmitted) markUnadmittedUsage(assistant.usage);
		this.current = undefined;
		const normalized = this.opts.normalizeAssistant?.(assistant) ?? assistant;
		await this.emit({ type: "message_end", message: normalized });
		return normalized;
	}

	private async finishTurn(assistant: AssistantMessage, toolResults: ToolResultMessage[] = []) {
		const turn = { message: assistant, toolResults, context: this.context(), newMessages: this.state.messages.slice(this.initialCount) };
		const decision = await this.base.finishTurn?.(turn, this.signal);
		await this.emit({ type: "turn_end", message: assistant, toolResults });
		this.turnOpen = false;
		return decision;
	}

	private release() {
		this.releasePermit?.();
		this.releasePermit = undefined;
	}
	private async acquire() {
		const { acquireRequest } = this.opts;
		if (!this.releasePermit && acquireRequest) this.releasePermit = await acquireRequest(this.permitSignal);
		this.permitSignal.throwIfAborted();
	}

	private cancel() {
		if (!this.live) return;
		this.live.client.notify("session/cancel", { sessionId: this.live.sessionId });
		this.cancelTimer ??= setTimeout(() => this.live?.client.close(), CANCEL_GRACE_MS);
	}

	private readonly onAbort = () => {
		this.release();
		this.cancel();
		void this.live?.mcp?.endTurn();
	};

	private async applyPreparation() {
		const prepared = await this.base.prepareRequest?.({ context: this.context(), model: this.model, thinkingLevel: this.level }, this.signal);
		if (prepared?.context) {
			this.state.messages = prepared.context.messages;
			if (prepared.context.tools) this.state.tools = prepared.context.tools;
		}
		if (prepared?.model) this.model = prepared.model;
		if (prepared?.thinkingLevel) this.level = prepared.thinkingLevel;
		this.signal.throwIfAborted();
	}

	private sendPrompt(blocks: AcpContentBlock[]) {
		const { onUsage } = this.opts;
		if (!this.live) throw new Error("Missing ACP session");
		this.unapprovedToolRequest = false;
		this.dispatched = true;
		const source = [...this.state.messages];
		const wirePrompt = this.latestWirePrompt = Symbol();
		this.wirePending.add(wirePrompt);
		const request = this.live.client.request<AcpPromptResult>("session/prompt", { sessionId: this.live.sessionId, prompt: ensureNonEmptyAcpPrompt(blocks) }, {
			onSent: () => { this.promptAdmitted = true; this.opts.onPromptDispatched?.(source); },
			onResponseReceived: () => { this.wirePending.delete(wirePrompt); },
		}).then(async result => {
			// Superseded prompt responses do not end the run; their usage, if
			// actually reported, is still accounted for once per response.
			if (result?.usage) { this.promptUsages.push(result.usage); onUsage?.(acpUsage(result.usage), `${this.model.provider}:${this.model.id}`); }
			await this.base.onProviderStreamEvent?.({ stopReason: result?.stopReason, usage: result?.usage }, this.model);
			return result;
		});
		this.latest = request;
		this.outstanding.add(request);
		const forget = () => { this.outstanding.delete(request); this.wirePending.delete(wirePrompt); };
		void request.then(forget, forget);
		return request;
	}

	private readonly scheduleSteer = () => {
		const busy = this.steeringTask || this.inTool || this.appStopped;
		const blocked = busy || this.terminal || this.signal.aborted;
		if (!this.latest || !this.steering.length || blocked) return;
		this.steeringTask = this.serialize(async () => {
			if (this.appStopped || this.terminal || this.signal.aborted || this.inTool) return;
			if (this.current) {
				const decision = await this.finishTurn(await this.flushAssistant("stop"));
				if (decision?.action === "end") { this.appStopped = true; this.cancel(); return; }
			}
			const messages = drain(this.steering, this.base.steeringMode);
			const before = this.state.messages.length;
			for (const message of messages) await this.append(message);
			this.promptAdmitted = false;
			await this.applyPreparation();
			if (this.live && (this.model.id !== this.live.modelId || this.level !== this.live.thinkingLevel)) throw new Error("Antigravity cannot change a model during a running prompt");
			const blocks = buildAcpPromptBlocks(this.state.messages.slice(before));
			if (!hasAcpPromptContent(blocks)) return;
			await this.acquire();
			if (!this.signal.aborted && !this.appStopped) this.sendPrompt(blocks);
		}).catch(() => {}).finally(() => { this.steeringTask = undefined; this.scheduleSteer(); });
	};

	private invalidate(durableAlreadyInvalidated = false) {
		const { chatId } = this.opts;
		// Durable invalidation must succeed before any native mutation.
		// A staged durable answer consumes that reference atomically with
		// the accepted occurrence, never in a second store write.
		if (!durableAlreadyInvalidated) this.opts.invalidateResume?.();
		this.resume.reference = undefined;
		if (chatId) {
			candidates.delete(chatId);
			ephemeralReferences.delete(chatId);
		}
	}

	private beforeNativeMutation(resumeRef: AntigravityResumeReference | undefined, target: AntigravityResumeReference | undefined, handoff: AcpFrontendOptions["historyHandoff"]) {
		const { chatId } = this.opts;
		if (!this.mutationStarted) {
			// Registration/occurrence and current reference checks immediately
			// precede the host acceptance. No await through consumption and spawn.
			let durableAnswerAccepted = false;
			if (this.opts.beforeExternalInputMutation) {
				if (!this.opts.pendingExternalInput || !chatId || (!target && !handoff)) throw new Error("Antigravity external input authority is no longer current");
				const durable = !!this.opts.invalidateResume;
				if (durable ? !this.opts.resumeOwner || this.resume.reference !== resumeRef : !target || ephemeralReferences.get(chatId) !== target) throw new Error("Antigravity external input authority is no longer current");
				// Same atomic acceptance whether the native conversation is
				// resumed or rebuilt. A fallback never accepts the answer twice.
				this.opts.beforeExternalInputMutation(resumeRef);
				durableAnswerAccepted = durable;
			}
			this.invalidate(durableAnswerAccepted);
			this.mutationStarted = true;
		}
	}

	private async openSession(
		config: ResumeConfig,
		tools: AgentState["tools"],
		resumeRef: AntigravityResumeReference | undefined,
		handoff: AcpFrontendOptions["historyHandoff"],
		target?: AntigravityResumeReference,
	): Promise<LiveAcpChatSession> {
		const { chatId } = this.opts;
		const runAcp = this.runAcp;
		const { cwd: tempDir, systemPrompt } = config;
		if (chatId && (await retiringSessions.get(chatId) === false || liveChatSessions.has(chatId))) throw new Error("The previous Antigravity process did not stop; its session cannot be safely resumed");
		const removeScratchDirectory = await createAcpScratchDirectory(tempDir, !!(this.opts.resumeOwner ?? chatId));
		let client: AcpClient | undefined;
		let mcp: DirectMcpServer | null = null;
		let cleanPromise: Promise<boolean> | undefined;
		const cleanup = () => {
			if (cleanPromise) return cleanPromise;
			const retiring = Promise.resolve().then(async () => client ? client.closeAndWait() : !this.workspaceMayHaveWriter);
			const cleaned = cleanPromise = Promise.resolve().then(async () => {
				await mcp?.close().catch(() => {});
				const stopped = await retiring;
				if (stopped) {
					this.workspaceMayHaveWriter = false;
					await removeScratchDirectory?.();
				}
				return stopped;
			});
			if (chatId) {
				retiringSessions.set(chatId, cleaned);
				void cleaned.then(stopped => { if (stopped && retiringSessions.get(chatId) === cleaned) retiringSessions.delete(chatId); });
			}
			return cleaned;
		};
		try {
			if (tools.length) mcp = await createDirectMcpServer(tools);
			this.signal.throwIfAborted();
			if (runAcp === defaultRunAcp && !antigravityRuntimeAllowed()) throw new Error(RUNTIME_UNAVAILABLE);
			if (chatId && (liveChatSessions.has(chatId) || retiringSessions.has(chatId))) throw new Error(RETIREMENT_FAILED);
			const env = externalCliEnv();
			this.beforeNativeMutation(resumeRef, target, handoff);
			const child = runAcp([...ACP_ARGS], { cwd: tempDir, env });
			if (!child) throw new Error(AntigravityError.NotInstalled);
			this.workspaceMayHaveWriter = true;
			client = new AcpClient(child, undefined, runAcp === defaultRunAcp && process.platform !== "win32");
			const initialized = await client.request<{ agentCapabilities?: { mcpCapabilities?: { http?: boolean }; sessionCapabilities?: { resume?: object; close?: object } } }>("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: packageMetadata.name, version: packageMetadata.version } }, { signal: this.signal, timeoutMs: 90_000 });
			assertAntigravityRuntime(initialized);
			if (mcp && initialized.agentCapabilities?.mcpCapabilities?.http !== true) throw new Error("Antigravity does not advertise HTTP MCP support");
			if (chatId && !isRecord(initialized.agentCapabilities?.sessionCapabilities?.resume)) throw new Error("Antigravity does not advertise native session resume");
			const canCloseSession = isRecord(initialized.agentCapabilities?.sessionCapabilities?.close);
			if (chatId && !canCloseSession) throw new Error("Antigravity does not advertise native session close required for resume");
			// AGY defaults to lazy MCP discovery; request only our configured
			// server eagerly on both new and resume, not global eager loading.
			const setup = { cwd: tempDir, mcpServers: mcp ? [mcp.mcpServer] : [], ...(systemPrompt || mcp ? { _meta: { antigravity: { ...(systemPrompt ? { systemPrompt: { append: systemPrompt } } : {}), ...(mcp ? { eagerMcpServers: [ACP_MCP_SERVER_NAME] } : {}) } } } : {}) };
			let created: { sessionId?: string };
			if (target) {
				// Resume restores native history and reconnects the current MCP
				// registry. We verify the host binding, not hidden CLI history.
				let restored: Record<string, unknown>;
				try { restored = await client.request<Record<string, unknown>>("session/resume", { ...setup, sessionId: target.sessionId }, { signal: this.signal, timeoutMs: 90_000 }); }
				catch (error) {
					if (this.signal.aborted) throw error;
					throw new NativeResumeUnavailable("Antigravity could not resume the saved session");
				}
				if (!validResumeResponse(restored, target.sessionId)) throw new NativeResumeUnavailable("Antigravity did not confirm the restored session");
				created = { ...restored, sessionId: target.sessionId };
			} else {
				created = await client.request<{ sessionId?: string }>("session/new", setup, { signal: this.signal, timeoutMs: 90_000 });
			}
			if (typeof created?.sessionId !== "string" || !created.sessionId) throw new Error("agy acp returned no session id");
			if (chatId && (created.sessionId.length > 1024 || /[\u0000-\u001f\u007f]/.test(created.sessionId))) throw new Error("agy acp returned an invalid session id");
			await selectAntigravityModel(client, created, this.model.id, this.level, { signal: this.signal });
			// A fresh native setup must complete authenticated discovery of
			// this run's exact registry before any prompt can be admitted.
			await mcp?.waitForToolList(this.signal);
			client.onClose(() => { void cleanup(); });
			return { client, sessionId: created.sessionId, mcp, canCloseSession, ...config, cleanup };
		} catch (error) {
			if (!await cleanup()) throw new Error(RETIREMENT_FAILED);
			throw error;
		}
	}

	private handlePermissionRequest(params: Record<string, unknown>, tools: AgentState["tools"]) {
		if (this.dispatched && params.sessionId === this.live?.sessionId) this.actionDiagnostics?.observe(params.toolCall);
		const turnOpen = !this.terminal && !this.uncertain && !this.appStopped && !this.signal.aborted;
		const ready = this.dispatched && turnOpen && params.sessionId === this.live?.sessionId;
		if (!this.live || !ready) return false;
		const allowed = isLearnHarnessPermissionRequest(params, tools);
		// ACP does not identify which prompt sent the request when a steer
		// overlaps the replaced prompt. Omit the specific notice if ambiguous.
		const unambiguous = this.latestWirePrompt && this.wirePending.size === 1 && this.wirePending.has(this.latestWirePrompt);
		if (!allowed && unambiguous && isRecord(params.toolCall)) this.unapprovedToolRequest = true;
		return allowed;
	}

	private handleSessionUpdate(update: AcpSessionUpdate, sessionId?: string) {
		if (sessionId !== this.live?.sessionId || !this.dispatched || this.uncertain) return;
		if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") this.actionDiagnostics?.observe(update);
		if (this.terminal) {
			if (["agent_message_chunk", "agent_thought_chunk", "tool_call"].includes(update.sessionUpdate)) this.lateWork = true;
			return;
		}
		if (this.base.onProviderStreamEvent && ["usage_update", "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update"].includes(update.sessionUpdate)) {
			void this.serialize(async () => { await this.base.onProviderStreamEvent?.(update, this.model); }).catch(() => {});
		}
		if (update.sessionUpdate === "usage_update") {
			if (typeof update.size === "number" && Number.isSafeInteger(update.size) && update.size > 0) this.contextWindow = update.size;
			if (typeof update.used === "number" && Number.isSafeInteger(update.used) && update.used > 0) this.contextUsed = update.used;
			if (this.current) {
				if (this.contextWindow !== undefined) this.current.cliContextWindow = this.contextWindow;
				if (this.contextUsed !== undefined) this.current.cliContextUsed = this.contextUsed;
			}
			return;
		}
		if (this.appStopped && update.sessionUpdate === "tool_call") this.lateWork = true;
		const text = readChunkText(update);
		if (text === undefined) return;
		if (this.appStopped) this.lateWork = true;
		if (this.appStopped || this.signal.aborted) return;
		const accept = () => {
			void this.serialize(() => this.applyChunk(update, text)).catch(() => {});
		};
		if (this.inTool) this.bufferedUpdates.push(accept);
		else accept();
	}

	private async applyChunk(update: AcpSessionUpdate, text: string) {
		const assistant = await this.ensureAssistant();
		const type = update.sessionUpdate === "agent_message_chunk" ? "text" : "thinking";
		if (this.blockIndex !== undefined && assistant.content[this.blockIndex]?.type !== type) await this.finishBlock();
		if (this.blockIndex === undefined) {
			this.blockIndex = assistant.content.length;
			assistant.content.push(type === "text" ? { type, text: "" } : { type, thinking: "" });
			await this.emit({ type: "message_update", message: assistant, assistantMessageEvent: { type: type === "text" ? "text_start" : "thinking_start", contentIndex: this.blockIndex, partial: assistant } });
		}
		const block = assistant.content[this.blockIndex];
		if (block?.type === "text") block.text += text;
		else if (block?.type === "thinking") block.thinking += text;
		await this.emit({ type: "message_update", message: assistant, assistantMessageEvent: { type: type === "text" ? "text_delta" : "thinking_delta", contentIndex: this.blockIndex, delta: text, partial: assistant } });
	}

	private toolCallbacks(externalNames: readonly string[], annotatedNames: readonly string[]): DirectMcpCallbacks {
		return {
			beforeToolCall: this.base.beforeToolCall,
			afterToolCall: this.base.afterToolCall,
			onToolStart: toolCall => this.handleToolStart(toolCall),
			onToolUpdate: (toolCall, partialResult) => this.serialize(() => this.emit({ type: "tool_execution_update", toolCallId: toolCall.id, toolName: toolCall.name, args: toolCall.arguments, partialResult })),
			onToolEnd: outcome => this.handleToolEnd(outcome, externalNames, annotatedNames),
			onTransportFailure: error => {
				this.uncertain = true;
				this.updateError = error;
				this.inTool = false;
				this.bufferedUpdates.length = 0;
				this.connection.abort();
				this.live?.client.close();
			},
			onToolResponse: sent => {
				this.inTool = false;
				if (!sent || this.uncertain || this.signal.aborted) { this.bufferedUpdates.length = 0; return; }
				for (const accept of this.bufferedUpdates.splice(0)) accept();
				this.scheduleSteer();
			},
			onStop: () => { this.inTool = false; this.cancel(); },
		};
	}

	private handleToolStart(toolCall: ToolCall) {
		this.inTool = true;
		this.release();
		return this.serialize(async () => {
			const assistant = await this.ensureAssistant();
			await this.finishBlock();
			assistant.content.push(toolCall);
			await this.emit({ type: "message_update", message: assistant, assistantMessageEvent: { type: "toolcall_end", contentIndex: assistant.content.length - 1, toolCall, partial: assistant } });
			this.toolAssistant = await this.flushAssistant("toolUse");
			await this.emit({ type: "tool_execution_start", toolCallId: toolCall.id, toolName: toolCall.name, args: toolCall.arguments });
			return { assistantMessage: this.toolAssistant, context: this.context() };
		});
	}

	private handleToolEnd(outcome: Parameters<DirectMcpCallbacks["onToolEnd"]>[0], externalNames: readonly string[], annotatedNames: readonly string[]) {
		return this.serialize(async () => {
			const { toolCall, result, isError, durationMs } = outcome;
			const assistant = this.toolAssistant;
			const proof = assistant && !isError && annotatedNames.includes(toolCall.name) ? this.opts.attestAnnotatedQuestionAck?.(assistant, toolCall, result) : undefined;
			const ackContentDigest = proof && hash([result.content, result.details]);
			await this.emit({ type: "tool_execution_end", toolCallId: toolCall.id, toolName: toolCall.name, result, isError, durationMs });
			const message: ToolResultMessage = { role: "toolResult", toolCallId: toolCall.id, toolName: toolCall.name, content: result.content, details: result.details, isError, timestamp: Date.now() };
			const resultDigest = proof && ackContentDigest === hash([message.content, message.details]) ? hash(message) : undefined;
			await this.append(message);
			const decision = assistant ? await this.finishTurn(assistant, [message]) : undefined;
			this.toolAssistant = undefined;
			if (!this.signal.aborted && (decision?.action === "end" || (decision?.action !== "continue" && result.terminate))) {
				this.appStopped = true;
				if (this.bufferedUpdates.length) this.lateWork = true;
				this.bufferedUpdates.length = 0;
				if (!isError && (QUESTION_TOOLS as readonly string[]).includes(toolCall.name)) this.pendingQuestion = { toolCallId: toolCall.id, tool: toolCall.name };
				if (externalNames.includes(toolCall.name)) {
					const pending = { toolCallId: toolCall.id, toolName: toolCall.name };
					if (result.terminate === true && isEmptyExternalAck(message, pending) && sameExternalInput(finalExternalCall(canonicalMessages(this.state.messages).slice(0, -1), externalNames), pending)) this.externalAck = pending;
					else this.lateWork = true; // No unproven external-input resume.
				}
				if (annotatedNames.includes(toolCall.name)) {
					const provenAck = proof && resultDigest && result.terminate === true && sameExternalInput(message, proof.occurrence);
					if (provenAck && sameExternalInput(finalExternalCall(canonicalMessages(this.state.messages).slice(0, -1), annotatedNames), proof.occurrence) && hash(message) === resultDigest) this.annotatedAck = { proof, resultDigest };
					else this.lateWork = true; // Never omit a lookalike or unproven ACK.
				}
				return true;
			}
			if (proof) throw new Error(UNSYNCHRONIZED_END); // A real pose must stop, not continue the native prompt.
			if (!this.signal.aborted && !this.uncertain) {
				if (assistant) {
					const next = await this.base.prepareNextTurnWithContext?.({ message: assistant, toolResults: [message], context: this.context(), newMessages: this.state.messages.slice(this.initialCount) }, this.signal) ?? await this.base.prepareNextTurn?.(this.signal);
					if (next?.context || next?.model || next?.thinkingLevel) throw new Error("Antigravity cannot replace a live native session context");
					if (next?.messages) this.steering.push(...next.messages);
				}
				// Validate the prospective post-tool context and run worker
				// preparation before AGY can consume the host result. New
				// context messages still require an explicit steer prompt;
				// this is not an exact native model-request boundary.
				const nextContext = this.context();
				nextContext.messages.push(...this.steering);
				const prepared = await this.base.prepareRequest?.({ context: nextContext, model: this.model, thinkingLevel: this.level }, this.signal);
				if (prepared?.context || prepared?.model || prepared?.thinkingLevel) throw new Error("Antigravity cannot replace a live native session context");
				await this.acquire();
			}
			return false;
		});
	}

	private prepareSession(resumeOwner: string | undefined) {
		const tools = this.state.tools;
		const externalNames = (this.opts.externalInputToolNames ?? []).filter(name => tools.some(tool => tool.name === name) && !(QUESTION_TOOLS as readonly string[]).includes(name));
		const annotatedNames = (this.opts.annotatedQuestionToolNames ?? []).filter(name => tools.some(tool => tool.name === name) && !(QUESTION_TOOLS as readonly string[]).includes(name) && !externalNames.includes(name));
		const toolSignature = JSON.stringify(tools.map(t => ({ name: t.name, description: t.description, parameters: t.parameters, outputSchema: t.outputSchema })));
		const guideFiles = this.opts.requireVisibleReply && tools.some(tool => tool.name === "read" || tool.name === "pdf");
		const systemPrompt = guideFiles ? [this.state.systemPrompt, FILE_TOOL_GUIDANCE].filter(Boolean).join("\n\n") : this.state.systemPrompt;
		const tempDir = resumeScratchCwd(resumeOwner ?? randomUUID());
		// A runtime chat ID can change while the durable owner's cwd stays
		// the same. Claim before opening ACP, across fallback and retirement.
		if (resumeOwner) {
			if (claimedWorkspaces.has(tempDir)) throw new Error("Antigravity's working folder is in use, or a previous process could not be confirmed stopped");
			claimedWorkspaces.add(tempDir);
			this.claimedWorkspace = tempDir;
		}
		const config = { modelId: this.model.id, thinkingLevel: this.level, systemPrompt, toolSignature, cwd: tempDir };
		const canonical = canonicalMessages(this.state.messages);
		const handoff = this.opts.historyHandoff;
		const { chatId } = this.opts;
		const durableOwnerMissing = !chatId || !this.opts.invalidateResume;
		const inputBoundaryInvalid = handoff && (!Number.isSafeInteger(handoff.inputStart) || handoff.inputStart < 0 || handoff.inputStart > canonical.length);
		if (handoff && (durableOwnerMissing || inputBoundaryInvalid)) throw new Error("Antigravity history handoff requires a durable owner and exact input boundary");
		return { config, annotatedNames, promptContext: { canonical, tools, externalNames, opts: this.opts, chatId, handoff } };
	}

	private buildResumeCandidate(chatId: string, sessionId: string, resumeOwner: string | undefined, config: ResumeConfig, requireSynchronizedEnd: () => void): ResumeCandidate {
		try {
			const expected = structuredClone(canonicalMessages(this.state.messages).filter(message => !(this.pendingQuestion && message.role === "toolResult" && message.toolCallId === this.pendingQuestion.toolCallId && message.toolName === this.pendingQuestion.tool)));
			// Refuse a projection which cannot itself be encoded as a valid
			// reference. A host may still prove its own canonical equality.
			if (this.annotatedAck && hash(expected.at(-1)) !== this.annotatedAck.resultDigest) throw new Error(UNSYNCHRONIZED_END);
			const reference = { sessionId, messageCount: expected.length, fingerprint: projectionFingerprint(resumeOwner ?? chatId, sessionId, config, expected) };
			if (!validAntigravityResume(reference, expected.length)) throw new Error(UNSYNCHRONIZED_END);
			requireSynchronizedEnd();
			return { ...config, resumeOwner, sessionId, ephemeral: !this.opts.invalidateResume, externalAck: this.externalAck, annotatedAck: this.annotatedAck, expected };
		} catch { this.uncertain = true; throw new Error(UNSYNCHRONIZED_END); }
	}

	private publishSettlement() {
		const { live } = this;
		const { chatId } = this.opts;
		if (chatId && live && liveChatSessions.get(chatId) === live) {
			liveChatSessions.delete(chatId);
			if (this.retired && this.candidate) candidates.set(chatId, this.candidate);
		}
		if (this.actionDiagnostics) agyDiagnostic("acp.turn", { ...this.actionDiagnostics.summary(), toolStarts: this.toolStarts, candidate: !!this.candidate, retired: this.retired ?? false });
	}

	async run(input: AgentMessage[], registerSteer: (callback: () => void) => void): Promise<void> {
		const { chatId } = this.opts;
		const runAcp = this.runAcp;
		this.signal.addEventListener("abort", this.onAbort, { once: true });
		registerSteer(this.scheduleSteer);
		try {
			await this.emit({ type: "agent_start" });
			for (const message of [...input, ...drain(this.steering, this.base.steeringMode)]) await this.append(message);
			const resumeRef = this.resume.reference ?? (chatId && !this.opts.invalidateResume ? ephemeralReferences.get(chatId) : undefined);
			// Local preparation/refusal does not modify native history. Preserve
			// the old reference until we prove a mismatch or begin native setup.
			if (runAcp === defaultRunAcp && !antigravityRuntimeAllowed()) throw new Error(RUNTIME_UNAVAILABLE);
			if (this.opts.resumeOwner !== undefined && (!chatId || !this.opts.resumeOwner)) throw new Error("Antigravity durable resume requires a scoped host owner");
			const resumeOwner = this.opts.resumeOwner ?? chatId;
			await this.applyPreparation();
			const { promptContext, annotatedNames, config } = this.prepareSession(resumeOwner);
			const { handoff, tools, externalNames } = promptContext;
			const resumeBlocks = buildResumePrompt(promptContext, resumeRef, resumeOwner, config, this.model.provider);
			const freshBlocks = () => {
				if (!handoff && resumeRef) {
					this.invalidate();
					throw new Error("Antigravity saved session does not match this chat or its current context");
				}
				return buildFreshPrompt(promptContext);
			};
			let blocks = resumeBlocks ?? freshBlocks();
			try {
				this.live = await this.openSession(config, tools, resumeRef, handoff, resumeBlocks ? resumeRef : undefined);
			} catch (error) {
				// Only a confirmed-retired, pre-prompt resume attempt can fall
				// back. New process, fresh bearer, at most one prompt dispatch.
				if (!handoff || !(error instanceof NativeResumeUnavailable) || this.signal.aborted) throw error;
				blocks = freshBlocks();
				this.live = await this.openSession(config, tools, resumeRef, handoff);
			}
			const live = this.live;
			if (chatId) liveChatSessions.set(chatId, live);
			this.detachClose = live.client.onClose(() => this.connection.abort());
			if (agyDiagnosticEnabled()) this.actionDiagnostics = createAgyActionDiagnostics(tools.map(tool => `mcp_${ACP_MCP_SERVER_NAME}_${tool.name}`));

			live.client.setPermissionHandler(params => this.handlePermissionRequest(params, tools));
			this.signal.throwIfAborted();
			this.unsubscribe = live.client.onUpdate((update, sessionId) => this.handleSessionUpdate(update, sessionId));
			await this.acquire();
			live.mcp?.beginTurn(tools, this.toolCallbacks(externalNames, annotatedNames));
			this.sendPrompt(blocks);
			this.scheduleSteer();
			let result: AcpPromptResult;
			for (;;) {
				const request = this.latest!;
				try { result = await request; }
				catch (error) {
					if (!this.appStopped) throw error;
					// A host stop tool may already have durably committed its effect.
					// That is not proof AGY confirmed the terminal prompt response.
					if (chatId) { this.uncertain = true; throw new Error(APP_STOP_UNCONFIRMED); }
					// One-shot workers keep their already accepted result contract.
					result = {}; this.lateWork = true;
				}
				await this.steeringTask;
				if (request !== this.latest) continue;
				await this.updateTail;
				if (this.updateError) throw this.updateError;
				if (!this.appStopped && !this.signal.aborted && (this.steering.length || this.followUps.length) && acpStopReason(result?.stopReason) === "stop") {
					const decision = this.current ? await this.finishTurn(await this.flushAssistant("stop", undefined, result?.usage)) : undefined;
					if (decision?.action === "end") { this.appStopped = true; break; }
					if (!this.steering.length) this.steering.push(...drain(this.followUps, this.base.followUpMode));
					this.scheduleSteer();
					await this.steeringTask;
					if (request !== this.latest) continue;
				}
				break;
			}
			this.terminal = true;
			if (chatId && this.appStopped && result?.stopReason !== "cancelled" && result?.stopReason !== "end_turn") {
				this.uncertain = true;
				throw new Error(APP_STOP_UNCONFIRMED);
			}
			if (this.inTool && !this.signal.aborted) {
				this.uncertain = true;
				this.bufferedUpdates.length = 0;
				throw new Error("Antigravity ended the prompt before its MCP tool response settled");
			}
			await live.mcp?.endTurn();
			await this.updateTail;
			// AGY ends the replaced prompt before the current steer completes.
			// A runtime that violates that contract cannot be safely resumed.
			if (this.outstanding.size) { this.lateWork = true; live.client.close(); await Promise.allSettled(this.outstanding); }
			let reason = this.signal.aborted ? "aborted" : this.appStopped ? "stop" : acpStopReason(result?.stopReason);
			// Native prompt success is independent of transport liveness. EOF
			// after the response cannot silently skip the required close ACK.
			const successfulNativeEnd = !this.signal.aborted && (acpStopReason(result?.stopReason) === "stop" || (this.appStopped && result?.stopReason === "cancelled"));
			clearTimeout(this.cancelTimer);
			this.release();
			let closeAcknowledged = false;
			if (successfulNativeEnd && live.canCloseSession) {
				try { await live.client.closeSession(live.sessionId); closeAcknowledged = true; }
				catch { this.uncertain = true; throw new Error("Antigravity did not acknowledge native session close"); }
			}
			// Retire before reporting successful settlement, even for one-shot
			// runs. Do not publish history from an unresolved writer.
			this.retired = await live.cleanup();
			if (!this.retired) { this.uncertain = true; throw new Error(RETIREMENT_FAILED); }
			const requireSynchronizedEnd = () => {
				if (!chatId) return;
				if (this.signal.aborted) { this.uncertain = true; throw new Error("Request was aborted"); }
				const unacknowledged = !successfulNativeEnd || !closeAcknowledged;
				const failedWork = this.uncertain || this.lateWork || this.updateError;
				const unsynchronized = unacknowledged || failedWork || live?.invalidated;
				const stoppedOutOfTurn = this.appStopped && result?.stopReason !== "cancelled" && result?.stopReason !== "end_turn";
				if (unsynchronized || liveChatSessions.get(chatId) !== live || stoppedOutOfTurn) {
					this.uncertain = true;
					throw new Error(UNSYNCHRONIZED_END);
				}
			};
			if (this.signal.aborted) reason = "aborted";
			// A successful close/retirement is necessary, not sufficient. Any
			// known work outside the synchronized transcript forbids success.
			if (reason === "stop") requireSynchronizedEnd();
			const quotaNotice = reason === "stop" ? this.takeQuotaNotice() : undefined;
			if (quotaNotice) reason = "error";
			const silentReply = reason === "stop" && this.opts.requireVisibleReply && !this.toolStarts && ![...this.state.messages.slice(this.initialCount), this.current].some(message => message?.role === "assistant" && message.content.some(block => block.type === "text" && !!block.text.trim()));
			if (silentReply) reason = "error";
			const noAssistantOutput = !this.state.messages.slice(this.initialCount).some(message => message.role === "assistant");
			const failedReason = !this.appStopped && (reason === "error" || reason === "aborted" || reason === "length");
			const silentOrEmpty = silentReply || this.current || noAssistantOutput;
			if (silentOrEmpty || failedReason || (chatId && reason === "aborted")) {
				await this.finishTurn(await this.flushAssistant(reason, quotaNotice ?? terminalError(reason, silentReply, this.unapprovedToolRequest), result?.usage));
			} else {
				const assistant = this.state.messages.slice(this.initialCount).findLast((message): message is ReturnType<typeof createAssistantSnapshot> => message.role === "assistant");
				if (assistant) {
					const usage = this.promptUsages.at(-1);
					if (usage) assistant.usage = acpUsage(usage);
					if (this.contextWindow !== undefined) assistant.cliContextWindow = this.contextWindow;
					if (this.contextUsed !== undefined) assistant.cliContextUsed = this.contextUsed;
				}
			}
			if (chatId && reason === "stop") {
				// Awaited terminal observers may revoke ownership or abort. Recheck
				// immediately before constructing the candidate, with no await to
				// final publication. Host canonical equality/publication is separate.
				requireSynchronizedEnd();
				this.candidate = this.buildResumeCandidate(chatId, live.sessionId, resumeOwner, config, requireSynchronizedEnd);
			}
		} catch (error) {
			this.terminal = true;
			this.connection.abort();
			await this.live?.mcp?.endTurn();
			await this.updateTail;
			this.retired ??= await this.live?.cleanup();
			if (this.retired === false || (chatId && this.appStopped)) this.uncertain = true;
			const failure = this.retired === false ? new Error(RETIREMENT_FAILED) : this.updateError ?? error;
			if (!this.dispatched && !this.signal.aborted && failure instanceof LessonReplayRefusal) this.opts.historyHandoff?.onReplayRefused?.(failure);
			if (!this.appStopped || this.signal.aborted || this.uncertain) await this.finishTurn(await this.flushAssistant(this.signal.aborted ? "aborted" : "error", failure instanceof Error ? failure.message : String(failure)));
		} finally {
			this.release();
			clearTimeout(this.cancelTimer);
			this.signal.removeEventListener("abort", this.onAbort);
			this.detachClose?.();
			this.live?.client.setPermissionHandler(() => false);
			// A successful path already has bounded retirement proof. Do not
			// yield between its last authority check and candidate publication.
			this.retired ??= await this.live?.cleanup();
			this.unsubscribe?.();
			this.publishSettlement();
			// Release only when no process can still write into the workspace.
			if (this.claimedWorkspace && !this.workspaceMayHaveWriter) claimedWorkspaces.delete(this.claimedWorkspace);
		}
		await this.emit({ type: "agent_end", messages: this.state.messages.slice(this.initialCount) });
	}
}
