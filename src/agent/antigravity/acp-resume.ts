import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";

import { PATHS } from "../../../config.ts";
import { validAntigravityResume, type AntigravityResumeReference } from "../../core/antigravity-resume.ts";
import { danglingQuestionOf, nativeAnswerContent, pluginQuestionResultMatches, pluginQuestionCallsOf, toLlmMessages, type LhMessage } from "../../core/native-messages.ts";
import { readPluginQuestionMessageAnnotation, readPluginQuestionAnswer, readPluginQuestionCancellation, samePluginQuestionOccurrence, pluginQuestionCancellationText, type PluginQuestionAnswer, type PluginQuestionSnapshot } from "../../core/plugin-questions.ts";
import type { NativeAnnotatedQuestionAck } from "../plugin-question-tools.ts";
import type { AcpClient, AcpContentBlock } from "./acp-client.ts";
import type { DirectMcpServer } from "./mcp-server.ts";
import { hasAcpPromptContent, toAcpPromptBlocks } from "./transcript.ts";

export function buildAcpPromptBlocks(messages: readonly AgentMessage[]): AcpContentBlock[] {
	return toAcpPromptBlocks(toLlmMessages(messages));
}

export interface LiveAcpChatSession {
	client: AcpClient;
	sessionId: string;
	mcp: DirectMcpServer | null;
	canCloseSession: boolean;
	modelId: string;
	thinkingLevel: ThinkingLevel;
	systemPrompt: string;
	toolSignature: string;
	invalidated?: boolean;
	cleanup(): Promise<boolean>;
}

export type PendingQuestion = { toolCallId: string; tool: string };
/** Host-only proof for the managed plugin input tool contract. */
export type AcpPendingExternalInput = { toolCallId: string; toolName: string };
export type ResumeConfig = Pick<LiveAcpChatSession, "modelId" | "thinkingLevel" | "systemPrompt" | "toolSignature"> & { cwd: string };
export interface ResumeCandidate extends ResumeConfig {
	/** Stable host resume identity; in-memory ownership is still the map key. */
	resumeOwner?: string;
	sessionId: string;
	expected: AgentMessage[];
	ephemeral: boolean;
	externalAck?: AcpPendingExternalInput;
	annotatedAck?: { proof: NativeAnnotatedQuestionAck; resultDigest: string };
}

const LIVE_SESSIONS_KEY = Symbol.for("lh.antigravity.live-acp-sessions");
const RETIRING_SESSIONS_KEY = Symbol.for("lh.antigravity.retiring-acp-sessions");
const CANDIDATES_KEY = Symbol.for("lh.antigravity.resume-candidates");
const EPHEMERAL_KEY = Symbol.for("lh.antigravity.ephemeral-resume");
const WORKSPACES_KEY = Symbol.for("lh.antigravity.claimed-workspaces");
const globalSessions = globalThis as typeof globalThis & { [LIVE_SESSIONS_KEY]?: Map<string, LiveAcpChatSession>; [RETIRING_SESSIONS_KEY]?: Map<string, Promise<boolean>>; [CANDIDATES_KEY]?: Map<string, ResumeCandidate>; [EPHEMERAL_KEY]?: Map<string, AntigravityResumeReference>; [WORKSPACES_KEY]?: Set<string> };
export const liveChatSessions = globalSessions[LIVE_SESSIONS_KEY] ??= new Map();
export const retiringSessions = globalSessions[RETIRING_SESSIONS_KEY] ??= new Map();
export const candidates = globalSessions[CANDIDATES_KEY] ??= new Map();
export const ephemeralReferences = globalSessions[EPHEMERAL_KEY] ??= new Map();
export const claimedWorkspaces = globalSessions[WORKSPACES_KEY] ??= new Set();

export function canonicalMessages(messages: readonly AgentMessage[]): AgentMessage[] {
	return messages.filter(message => message.role !== "system");
}
export function withoutFailedAssistants(messages: readonly AgentMessage[]): AgentMessage[] {
	// Pi's model layer excludes failed generations. Native refusal before
	// mutation may leave a durable error snapshot which a Retry omits from
	// its temporary transcript. Never omit resulting toolResult messages.
	return messages.filter(message => message.role !== "assistant" || (message.stopReason !== "error" && message.stopReason !== "aborted"));
}
function nativeProjection(messages: readonly AgentMessage[]) {
	// Native aggregate usage can arrive after the host has durably committed
	// a tool-only assistant snapshot. It is accounting, not model history.
	return toLlmMessages(withoutFailedAssistants(canonicalMessages(messages))).map(message => {
		if (message.role !== "assistant") return message;
		const { usage: _usage, ...projection } = message;
		return projection;
	});
}
/** v4 binds host annotation authority stripped from the ordinary model projection.
 * Attempts are visibility-only and confer no pending authority. Reject unreadable
 * annotations and orphaned/duplicate bound results instead of accepting a v3 hash. */
function annotatedBindings(messages: readonly AgentMessage[]): unknown[] {
	const bindings: unknown[] = [];
	const poses: PluginQuestionSnapshot[] = [];
	const answered = new Set<string>();
	for (const [index, message] of canonicalMessages(messages).entries()) {
		const saved = message as LhMessage;
		if (saved.lhQuestions !== undefined) {
			if (message.role !== "assistant" || !isRecord(saved.lhQuestions)) throw new Error("Invalid annotated question history");
			for (const [key, value] of Object.entries(saved.lhQuestions)) {
				const contentIndex = Number(key);
				if (String(contentIndex) !== key || !Number.isSafeInteger(contentIndex) || contentIndex < 0) throw new Error("Invalid annotated question position");
				const annotation = readPluginQuestionMessageAnnotation(saved, contentIndex);
				if (annotation.status === "attempt") continue;
				if (annotation.status !== "posed") throw new Error("Unreadable annotated question authority");
				poses.push(annotation.snapshot);
				bindings.push({ index, id: saved.id, contentIndex, annotation: value });
			}
		}
		if (saved.lhQuestionOccurrence !== undefined) {
			const pose = poses.find(snapshot => samePluginQuestionOccurrence(snapshot.occurrence, saved.lhQuestionOccurrence!));
			if (!pose || answered.has(pose.questionId) || !validAnnotatedResult(saved, pose)) throw new Error("Invalid annotated question result binding");
			answered.add(pose.questionId);
			bindings.push({ index, id: saved.id, occurrence: saved.lhQuestionOccurrence });
		}
	}
	return bindings;
}
function equalProjection(a: readonly AgentMessage[], b: readonly AgentMessage[]): boolean {
	// Compare the exact durable JSON projection used in the fingerprint.
	// Optional object properties with value undefined (e.g. answer.images)
	// disappear on persistence without changing the model-facing record.
	return encodeProjection(nativeProjection(a)) === encodeProjection(nativeProjection(b)) && encodeProjection(annotatedBindings(a)) === encodeProjection(annotatedBindings(b));
}

function encodeProjection(value: unknown): string {
	return JSON.stringify(value, (_key, entry) => {
		if (entry && typeof entry === "object" && !Array.isArray(entry)) return Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]]));
		return entry;
	});
}
export function hash(value: unknown): string {
	return createHash("sha256").update(encodeProjection(value)).digest("hex");
}
function legacyFingerprint(chatId: string, sessionId: string, config: ResumeConfig, messages: readonly AgentMessage[]): string {
	return hash({ version: 2, chatId, sessionId, cwd: config.cwd, model: config.modelId, thinking: config.thinkingLevel, prompt: config.systemPrompt, tools: config.toolSignature, messages: toLlmMessages(canonicalMessages(messages)) });
}
export function resumeScratchCwd(owner: string): string {
	const scratchId = createHash("sha256").update(JSON.stringify([PATHS.data, owner])).digest("hex");
	return join(tmpdir(), `lh-agy-acp-${scratchId}`);
}
function resumeBinding(chatId: string, sessionId: string, config: Pick<ResumeConfig, "cwd" | "modelId" | "thinkingLevel">, messages: readonly AgentMessage[], promptHash: string, toolsHash: string, annotations: readonly unknown[]): string {
	return hash({ version: annotations.length ? 4 : 3, chatId, sessionId, cwd: config.cwd, model: config.modelId, thinking: config.thinkingLevel, promptHash, toolsHash, messageCount: canonicalMessages(messages).length, messages: nativeProjection(messages), ...(annotations.length ? { annotations } : {}) });
}
export function projectionFingerprint(chatId: string, sessionId: string, config: ResumeConfig, messages: readonly AgentMessage[]): string {
	const promptHash = hash(config.systemPrompt), toolsHash = hash(config.toolSignature);
	const annotations = annotatedBindings(messages);
	return `v${annotations.length ? 4 : 3}:${promptHash}:${toolsHash}:${resumeBinding(chatId, sessionId, config, messages, promptHash, toolsHash, annotations)}`;
}
export function fingerprintMatches(chatId: string, ref: AntigravityResumeReference, config: ResumeConfig, prefix: readonly AgentMessage[]): boolean {
	let annotations: unknown[];
	try { annotations = annotatedBindings(prefix); } catch { return false; }
	if (/^[a-f0-9]{64}$/.test(ref.fingerprint)) return !annotations.length && legacyFingerprint(chatId, ref.sessionId, config, prefix) === ref.fingerprint;
	const match = /^v([34]):([a-f0-9]{64}):([a-f0-9]{64}):([a-f0-9]{64})$/.exec(ref.fingerprint);
	// The old append and registry digests are themselves bound into the
	// verified projection. ACP permits changing these on native resume, but
	// cwd, model, effort, chat identity and synchronized history stay fixed.
	// An absent append is not a documented way to clear previously stored
	// native system instructions. Only a supplied/new nonempty append may
	// change the old prompt digest.
	return !!match && match[1] === (annotations.length ? "4" : "3") && (config.systemPrompt.length > 0 || match[2] === hash(config.systemPrompt)) && resumeBinding(chatId, ref.sessionId, config, prefix, match[2]!, match[3]!, annotations) === match[4];
}

/** Pure host admission/read guard for a durably synchronized v3/v4 prefix.
 * Legacy v2 additionally needs the exact prior prompt/registry and is not
 * usable as standalone authority at a settled-pose read boundary. */
export function verifyAcpResumePrefix(input: {
	owner: string;
	reference: AntigravityResumeReference | undefined;
	messages: readonly AgentMessage[];
	modelId: string;
	thinkingLevel: ThinkingLevel;
}): boolean {
	const { owner, reference, messages, modelId, thinkingLevel } = input;
	try {
		const canonical = canonicalMessages(messages);
		if (!owner || !validAntigravityResume(reference, canonical.length) || reference.messageCount !== canonical.length) return false;
		const annotations = annotatedBindings(canonical);
		const match = /^v([34]):([a-f0-9]{64}):([a-f0-9]{64}):([a-f0-9]{64})$/.exec(reference.fingerprint);
		return !!match && match[1] === (annotations.length ? "4" : "3") && resumeBinding(owner, reference.sessionId, { cwd: resumeScratchCwd(owner), modelId, thinkingLevel }, canonical, match[2]!, match[3]!, annotations) === match[4];
	} catch { return false; }
}

export function sameExternalInput(a: AcpPendingExternalInput | undefined, b: AcpPendingExternalInput | undefined): boolean {
	return !!a && !!b && a.toolCallId === b.toolCallId && a.toolName === b.toolName;
}
export function finalExternalCall(prefix: readonly AgentMessage[], names: readonly string[]): AcpPendingExternalInput | undefined {
	const last = withoutFailedAssistants(prefix).at(-1);
	if (last?.role !== "assistant" || last.stopReason !== "toolUse") return;
	const calls = last.content.filter(block => block.type === "toolCall");
	const call = calls[0];
	if (calls.length !== 1 || !call || !names.includes(call.name) || call.argumentsError) return;
	// Never equate a duplicated call id or an already present result with
	// the external input occurrence at the end of this synchronized prefix.
	if (prefix.flatMap(message => message.role === "assistant" ? message.content.filter(block => block.type === "toolCall" && block.id === call.id) : []).length !== 1 || prefix.some(message => message.role === "toolResult" && message.toolCallId === call.id)) return;
	return { toolCallId: call.id, toolName: call.name };
}
/** Read-only host guard for the declared pending input at a settled native prefix. */
export function verifyAcpExternalInputOccurrence(messages: readonly AgentMessage[], names: readonly string[], pending: AcpPendingExternalInput | undefined): boolean {
	try {
		const canonical = canonicalMessages(messages);
		const occurrence = finalExternalCall(canonical, names);
		if (pending) return sameExternalInput(occurrence, pending);
		const last = withoutFailedAssistants(canonical).at(-1);
		return !occurrence && !(last?.role === "assistant" && last.stopReason === "toolUse" && last.content.some(block => block.type === "toolCall"));
	} catch { return false; }
}
/** Exact host-authored learner result or truthful host cancellation. The
 * appended model content must be the corresponding canonical result, not an
 * arbitrary string paired with otherwise valid private occurrence metadata. */
function validAnnotatedResult(message: LhMessage, snapshot: PluginQuestionSnapshot): boolean {
	try {
		if (message.role !== "toolResult" || !message.lhQuestionOccurrence || !samePluginQuestionOccurrence(message.lhQuestionOccurrence, snapshot.occurrence) || !pluginQuestionResultMatches(message, snapshot.occurrence, { status: "posed", snapshot })) return false;
		const cancelled = readPluginQuestionCancellation(message.details, snapshot);
		if (cancelled) return cancelled.reason !== "unreadable-protocol" && encodeProjection(message.content) === encodeProjection(nativeAnswerContent(pluginQuestionCancellationText(cancelled.reason)));
		if (!readPluginQuestionAnswer(message.details, snapshot)) return false;
		const details = message.details as unknown as PluginQuestionAnswer;
		return encodeProjection(message.content) === encodeProjection(nativeAnswerContent(JSON.stringify({ ...details, images: undefined }), details.images));
	} catch { return false; }
}
function beforeTrailingPlanBlocks(messages: readonly AgentMessage[]): readonly AgentMessage[] {
	// persistTurn may append a UI-only plan card after a same-turn plan_init
	// and question. The native projection has always omitted these markers.
	let end = messages.length;
	while (end > 0 && messages[end - 1]?.role === "custom" && (messages[end - 1] as LhMessage & { customType?: string }).customType === "plan-block") end--;
	return messages.slice(0, end);
}
function finalAnnotatedQuestion(prefix: readonly AgentMessage[]): PluginQuestionSnapshot | undefined {
	const pending = pluginQuestionCallsOf(prefix as LhMessage[]).filter(call => call.status === "answerable" || call.status === "unreadable");
	if (!pending.length) return;
	const snapshot = pending[0]?.snapshot;
	if (pending.length !== 1 || !snapshot || !sameExternalInput(finalExternalCall(beforeTrailingPlanBlocks(prefix), [snapshot.occurrence.toolName]), snapshot.occurrence)) throw new Error("Invalid native annotated question occurrence");
	return snapshot;
}
export function isEmptyExternalAck(message: AgentMessage | undefined, pending: AcpPendingExternalInput): boolean {
	const ack = message?.role === "toolResult" && sameExternalInput(message, pending);
	return ack && !message.isError && message.content.length === 0 && message.details === null;
}

export function commitLiveAcpSession(chatId: string, messages: readonly AgentMessage[], pendingExternalInput?: AcpPendingExternalInput): AntigravityResumeReference | undefined {
	const session = candidates.get(chatId);
	candidates.delete(chatId);
	if (!session) return;
	try {
		const canonical = canonicalMessages(messages);
		let expected = session.expected;
		if (session.externalAck || pendingExternalInput) {
			if (!pendingExternalInput || !sameExternalInput(session.externalAck, pendingExternalInput) || !isEmptyExternalAck(expected.at(-1), pendingExternalInput)) return;
			expected = expected.slice(0, -1);
			if (!sameExternalInput(finalExternalCall(expected, [pendingExternalInput.toolName]), pendingExternalInput) || !sameExternalInput(finalExternalCall(canonical, [pendingExternalInput.toolName]), pendingExternalInput)) return;
		}
		if (session.annotatedAck) {
			if (session.externalAck || pendingExternalInput) return;
			const { proof, resultDigest } = session.annotatedAck;
			const result = expected.at(-1);
			if (result?.role !== "toolResult" || result.isError || !sameExternalInput(result, proof.occurrence) || hash(result) !== resultDigest) return;
			expected = expected.slice(0, -1);
			const last = expected.at(-1), saved = beforeTrailingPlanBlocks(canonical).at(-1) as LhMessage | undefined;
			if (last?.role !== "assistant" || saved?.role !== "assistant" || !saved.id || !sameExternalInput(finalExternalCall(expected, [proof.occurrence.toolName]), proof.occurrence)) return;
			const occurrence = { ...proof.occurrence, messageId: saved.id };
			const snapshot = finalAnnotatedQuestion(canonical);
			const annotation = { ...proof.snapshot, occurrence };
			if (!snapshot || !samePluginQuestionOccurrence(snapshot.occurrence, occurrence) || encodeProjection(saved.lhQuestions?.[String(occurrence.contentIndex)]) !== encodeProjection(annotation)) return;
			// Only this host-proven annotation is added to the raw ACP snapshot;
			// every other saved field still participates in exact equality.
			expected = [...expected.slice(0, -1), { ...last, id: saved.id, lhQuestions: { [String(occurrence.contentIndex)]: annotation } } as AgentMessage];
		}
		if (!equalProjection(expected, canonical)) return;
		const reference = { sessionId: session.sessionId, messageCount: canonical.length, fingerprint: projectionFingerprint(session.resumeOwner ?? chatId, session.sessionId, session, canonical) };
		if (!validAntigravityResume(reference, canonical.length)) return;
		if (session.ephemeral) ephemeralReferences.set(chatId, reference);
		return reference;
	} catch { return; }
}

/** Host callers must supply their service-scoped native session key. */
export function hasEphemeralAcpResume(chatId: string): boolean {
	return ephemeralReferences.has(chatId) && !liveChatSessions.has(chatId) && !retiringSessions.has(chatId);
}

export async function closeLiveAcpSession(chatId: string): Promise<void> {
	candidates.delete(chatId);
	ephemeralReferences.delete(chatId);
	const live = liveChatSessions.get(chatId);
	if (live) { live.invalidated = true; await live.cleanup(); }
	await retiringSessions.get(chatId);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function synchronizedDelta(prefix: AgentMessage[], delta: AgentMessage[], pendingQuestion: PendingQuestion | undefined, externalNames: readonly string[], pendingExternalInput?: AcpPendingExternalInput): AgentMessage[] | null {
	// A still-valid reference survived only local refusals. Failed assistant
	// snapshots after its prefix are UI history, not forwarded native turns.
	delta = withoutFailedAssistants(delta);
	if (delta.some(message => message.role === "assistant" || (message.role === "custom" && (message as LhMessage & { customType?: string }).customType === "compaction"))) return null;
	const results = delta.filter(message => message.role === "toolResult");
	const last = withoutFailedAssistants(prefix).at(-1);
	const declaresExternalCall = last?.role === "assistant" && last.content.some(block => block.type === "toolCall" && externalNames.includes(block.name));
	let annotated: PluginQuestionSnapshot | undefined;
	try { annotated = finalAnnotatedQuestion(prefix); } catch { return null; }
	if (annotated) {
		const unexpectedDelivery = pendingQuestion || pendingExternalInput || declaresExternalCall;
		if (unexpectedDelivery || results.length !== 1 || !validAnnotatedResult(results[0] as LhMessage, annotated)) return null;
		// A saved answer/cancellation can be followed by real user input or
		// admitted host delivery markers; never forward the old synthetic ACK.
		return hasAcpPromptContent(buildAcpPromptBlocks(delta)) ? delta : null;
	}
	if (pendingExternalInput || declaresExternalCall) {
		const answer = results[0];
		const externalStale = !pendingExternalInput || pendingQuestion || !sameExternalInput(finalExternalCall(prefix, externalNames), pendingExternalInput);
		if (externalStale || delta.length !== 1 || !answer || !sameExternalInput(answer, pendingExternalInput) || answer.isError || !answer.content.some(block => block.type === "image" ? block.data.length > 0 : block.type === "text" && block.text.trim().length > 0)) return null;
		return delta;
	}
	// A question's acknowledged MCP call was already delivered to AGY; only
	// the actual, occurrence-bound learner result may enter its next prompt.
	if (pendingQuestion) {
		const pending = danglingQuestionOf(withoutFailedAssistants(prefix) as LhMessage[]);
		if (!pending || pending.toolCallId !== pendingQuestion.toolCallId || pending.tool !== pendingQuestion.tool) return null;
		const answered = results.some(message => message.toolCallId === pending.toolCallId && message.toolName === pending.tool && !message.isError && message.details != null);
		if (results.length !== 1 || !answered) return null;
	} else if (results.length || (last?.role === "assistant" && last.stopReason === "toolUse" && last.content.some(block => block.type === "toolCall"))) return null;
	return hasAcpPromptContent(buildAcpPromptBlocks(delta)) ? delta : null;
}
