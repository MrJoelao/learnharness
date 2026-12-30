/**
 * THE NATIVE MESSAGE RECORD (Wave B, owner-approved 2026-09-26): chat
 * records store pi's own message shapes — the exact history the agent
 * loop builds — instead of AI-SDK UIMessages. Provider, model, usage,
 * stopReason, and thinking signatures are stamped by pi itself; replay is
 * `state.messages = record.messages` + `continue()` — the record IS the
 * agent state.
 *
 * WHY pi MESSAGES LACK OUR `id`: pi's session format gives every ENTRY an
 * id, never the message. This app needs a per-message id for client
 * identity (React keys, append-only adoption, the continuation seam), so
 * every record message carries ONE extra field — `id` — alongside the
 * native shape. `toLlmMessages` strips it at the wire: the provider never
 * sees it (verified single site, below).
 *
 * UI-ONLY CONTENT (owner ruling, fork 1 + the plan's custom-message
 * taxonomy): the probe→teach handoff, sub-agent steers,
 * and plan blocks are LhMarkerMessage — this app's declaration-merged
 * member of pi-agent-core's CustomAgentMessages extension point, shaped
 * exactly like pi's own CustomMessage ({role:"custom", customType,
 * content, display, details}). ONE seam — toLlmMessages, wired as the
 * agent's convertToLlm — owns every model-facing decision: markers
 * flatten to their canonical user text (single-sourced in
 * core/contracts), plan blocks are UI-only and filtered, and dangling
 * tool calls (an aborted turn) get the interrupted-result synthesis the
 * provider protocol demands.
 *
 * Answers (fork 1, owner 2026-09-26): the learner's answer IS the tool
 * call's ToolResultMessage — appended natively at answer time. The
 * synthetic "question posed" placeholder is an in-memory loop device
 * (Wave A's terminate) and is never persisted: the record ends at the
 * unanswered call in the pose→answer window, where no turn can run (the
 * question gate holds steers; a POST would 409).
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ImageContent, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import type { PluginQuestionOccurrence, PluginQuestionOccurrenceMap } from "./plugin-questions.ts";
import { CLAUDE_CODE_PROVIDER } from "./contracts/claude-code.ts";
import { ANTIGRAVITY_PROVIDER } from "./contracts/antigravity.ts";
import {
	COMPACTED_HISTORY_HEADER,
	CONCLUDE_ACK_TEXT,
	HANDOFF_TEXT,
	NEXT_PROBLEM_TEXT,
	THINKING_LABEL,
} from "./contracts/chat.ts";
import { compactAnswerForModel, type QuestionAnswerData } from "./question-core.ts";
import type { WidgetAnswer } from "./widget-answer.ts";
import { randomHex } from "./random-id.ts";
import { activeCompactionOf, keptIndexFor } from "./compaction.ts";
import { nativeAnswerContent, nativeInlineImageContent, resultIdsFrom } from "./native-messages/record-primitives.ts";
import { PRACTICE_CONCLUDE_TOOL, activeProblemOccurrenceOf, pendingProblemDismissalOf } from "./native-messages/problem-scan.ts";
import { pluginQuestionCallsOf, questionCallsOf } from "./native-messages/question-calls.ts";

export { INTERRUPTED_TEXT, toLlmMessages } from "./native-messages/llm-projection.ts";
export { isNeutralTailMarker, isSideQuestionMarker, nativeAnswerContent, nativeInlineImageContent } from "./native-messages/record-primitives.ts";
export { PRACTICE_CONCLUDE_TOOL, PRACTICE_PROBLEM_TOOL, activeProblemOf, activeProblemOccurrenceOf, modelSolutionForConclude, pendingProblemDismissalOf, practiceProblemForCall, problemInputForConclude } from "./native-messages/problem-scan.ts";
export { danglingPluginQuestionOf, danglingQuestionOf, hasUnresolvedQuestion, malformedQuestionsOf, nativePoseBlocked, nativeSubmissionDraftKey, pendingPluginQuestionOf, pendingQuestionOf, pluginQuestionCallsOf, pluginQuestionResultMatches, questionCallsOf } from "./native-messages/question-calls.ts";
export type { PluginQuestionCall, QuestionCall } from "./native-messages/question-calls.ts";
export { nativeInputCause, reconstructRequestCause } from "./native-messages/input-cause.ts";
export type { NativeInputCause, ReconstructedCause, RequestCause } from "./native-messages/input-cause.ts";
export { endsInDismissal, endsInQuestionRecovery, hasProbeDone, needsContinuation, probeDoneResultIds, probeHandoffOwed } from "./native-messages/continuation.ts";

// ─── The record's message type ───────────────────────────────────────────────

/**
 * The app's custom message (declaration-merged into pi-agent-core's
 * CustomAgentMessages below). Shaped like pi's own CustomMessage —
 * `content` is the MODEL-facing text (single-sourced in core/contracts,
 * never fake human speech), `details` is the UI payload (never
 * model-visible), `display` marks messages the UI renders (our projection
 * keys rendering on customType; the flag documents intent).
 */
export interface LhMarkerMessage {
	/** Record identity (pi messages carry no id — see the file header). */
	id: string;
	role: "custom";
	customType:
		| "graph-context"
		| "probe-handoff"
		| "check-continuation"
		| "subagent-steer"
		| "subagent-abort"
		| "plan-block"
		| "practice-thinking"
		| "plugin-problem-submission"
		| "practice-next"
		| "problem-dismissed"
		| "compaction"
		| "side-question"
		| "side-question-told"
		| "topic-seed";
	/** The model-facing text ("" for plan blocks — UI-only). */
	content: string;
	display: boolean;
	/** Per-customType UI payload. Practice-thinking images also project to
	 * native model blocks; its content string remains the text authority. */
	details: unknown;
	timestamp: number;
}

declare module "@earendil-works/pi-agent-core" {
	interface CustomAgentMessages {
		lhMarker: LhMarkerMessage;
	}
}

/** A record message: a native pi message (or our marker) plus the record id. */
export type LhMessage = (UserMessage | AssistantMessage | ToolResultMessage | LhMarkerMessage) & {
	id: string;
	/** CLI-reported effective context budget, not a catalog model maximum.
	 * App-only metadata: never transmitted as provider/model message content. */
	cliContextWindow?: number;
	/** Antigravity ACP usage_update.used: actual context occupancy, separate
	 * from cumulative prompt usage. App-only metadata; not model input. */
	cliContextUsed?: number;
	/** Host-owned occurrence annotations, never model input. */
	lhQuestions?: PluginQuestionOccurrenceMap;
	/** Exact binding for genuine plugin-question results (details stays public envelope). */
	lhQuestionOccurrence?: PluginQuestionOccurrence;
};

/** Latest response only: never borrow an older process/model's window when
 * a fresh response has no metadata. Compaction invalidates the old report. */
export function cliContextWindowOf(messages: readonly LhMessage[]): { model: string; tokens: number } | null {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!;
		if (message.role === "custom" && message.customType === "compaction") return null;
		if (message.role !== "assistant") continue;
		const tokens = message.cliContextWindow;
		const cliProvider = message.provider === CLAUDE_CODE_PROVIDER || message.provider === ANTIGRAVITY_PROVIDER;
			return cliProvider && typeof tokens === "number" && Number.isSafeInteger(tokens) && tokens > 0
			? { model: `${message.provider}:${message.model}`, tokens } : null;
	}
	return null;
}

/** A record message list is assignable to the agent's context — that IS
 *  the replay (ui-stream/chat-handler assign it to initialState.messages). */
export function asAgentMessages(messages: readonly LhMessage[]): AgentMessage[] {
	return messages as unknown as AgentMessage[];
}

// ─── explicit learner-facing output ─────────────────────────────────────────

export const SEND_TO_USER_TOOL = "send_to_user";

/** Teach question tools that carry their own lesson: the prose leading into
 * the question rides inside the call, so the question is always the last
 * thing the response emits (a model that closes its answer after prose can
 * no longer call a tool). */
export const LESSON_QUESTION_TOOLS = ["quiz", "explain", "widget_check"] as const;

/** The learner-facing prose a tool call carries, without changing the native
 * call: `send_to_user`'s message, or a teach question's `lesson`. Also
 * accepts partial arguments while streaming; malformed/empty inputs carry no
 * prose. This projection is independent of the currently selected model. */
export function callProse(block: unknown): string | undefined {
	if (!block || typeof block !== "object") return undefined;
	const call = block as { type?: unknown; name?: unknown; arguments?: unknown };
	if (call.type !== "toolCall" || !call.arguments || typeof call.arguments !== "object") return undefined;
	const field = call.name === SEND_TO_USER_TOOL ? "message"
		: (LESSON_QUESTION_TOOLS as readonly unknown[]).includes(call.name) ? "lesson" : undefined;
	if (!field) return undefined;
	const text = (call.arguments as Record<string, unknown>)[field];
	return typeof text === "string" && text.trim() ? text : undefined;
}

function carriesProse(name: string): boolean {
	return name === SEND_TO_USER_TOOL || (LESSON_QUESTION_TOOLS as readonly string[]).includes(name);
}

/** Learner-facing prose, in content order. Only prose-carrying calls join
 * ordinary text here — thinking and all other tool inputs stay out.
 * Shared by coverage/extraction and Markdown; native history stays intact. */
export function userFacingTextOf(content: unknown, failedOutputCalls?: ReadonlySet<string>): string[] {
	if (typeof content === "string") return content.trim() ? [content] : [];
	if (!Array.isArray(content)) return [];
	const out: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		if (block.type === "toolCall" && failedOutputCalls?.has(block.id)) continue;
		const text = block.type === "text" ? block.text : callProse(block);
		if (typeof text === "string" && text.trim()) out.push(text);
	}
	return out;
}

/** Failed prose-carrying calls remain retry context, not delivered teaching:
 * a rejected call never reached the learner. Truncated calls can have
 * valid-looking partial arguments. Failed/aborted generations do not
 * execute their calls at all, so may have no result. */
export function failedOutputCallIds(messages: readonly LhMessage[]): ReadonlySet<string> {
	const failed = new Set<string>();
	for (const message of messages) {
		if (message.role === "toolResult" && carriesProse(message.toolName) && message.isError) {
			failed.add(message.toolCallId);
		} else if (message.role === "assistant" && (message.stopReason === "error" || message.stopReason === "aborted")) {
			for (const block of message.content) {
				if (block.type === "toolCall" && carriesProse(block.name)) failed.add(block.id);
			}
		}
	}
	return failed;
}

// ─── id minting ──────────────────────────────────────────────────────────────

/** The app-wide message id shape (same as the UIMessage-era mint). */
export function newMessageId(): string {
	return `msg_${Date.now().toString(36)}_${randomHex(4)}`;
}

// ─── constructors (the input-event → native append mapping lives in
//     core/input-events.ts; steers in core/contracts/jobs.ts) ─────────────────

/** A learner-authored user message (text input, verdict note). */
export function newUserMessage(text: string, images?: readonly ImageContent[]): LhMessage & UserMessage {
	return {
		id: newMessageId(),
		role: "user",
		content: nativeInlineImageContent(text, images),
		timestamp: Date.now(),
	};
}

/** A steered user message (mid-turn composer steering, owner 2026-10-03):
 *  a plain user message with the CLIENT-minted steer id — the same object
 *  rides agent.steer(), the live stream's message events, and the settled
 *  record, so the optimistic queued indicator and the transcript card
 *  upsert by one identity. */
export function newUserSteer(text: string, id: string, images?: readonly ImageContent[]): LhMessage & UserMessage {
	return { id, role: "user", content: nativeInlineImageContent(text, images), timestamp: Date.now() };
}

/** The learner's answer — the question call's tool result (fork 1).
 *  TWO AUDIENCES (owner, tool-result diet 2026-10-02): the MODEL sees the
 *  compact learner-only record (compactAnswerForModel — the call's own
 *  arguments already carry the question/options/explanation/commitment;
 *  restating them doubled every answer's tokens), while `details` keeps
 *  the FULL graded QuestionAnswerData for the record and the UI. */
export function newAnswerResult(
	toolCallId: string,
	toolName: string,
	answer: unknown,
	next?: string,
): LhMessage & ToolResultMessage {
	return {
		id: newMessageId(),
		role: "toolResult",
		toolCallId,
		toolName,
		content: nativeAnswerContent(JSON.stringify({ ...compactAnswerForModel(answer as QuestionAnswerData), ...(next ? { next } : {}) }), (answer as QuestionAnswerData).images),
		// 0.87.1 narrowed ToolResultMessage.details to JsonRepresentation —
		// our payloads are JSON-safe answer structures, so the cast is honest.
		details: answer as ToolResultMessage["details"],
		isError: false,
		timestamp: Date.now(),
	};
}

/** The probe→teach handoff wake: scaffolding, not speech — the model reads
 *  HANDOFF_TEXT, the UI renders the quiet system line. */
export function newHandoffMessage(chatId: string): LhMarkerMessage {
	return {
		id: `steer_probe_${chatId}`,
		role: "custom",
		customType: "probe-handoff",
		content: HANDOFF_TEXT,
		display: true,
		details: { chatId },
		timestamp: Date.now(),
	};
}

/** The first message of a started topic chat: the topic the lesson is about.
 *  Scaffolding, not learner speech; the id is deterministic from the chat. */
export function topicSeedMarker(chatId: string, topic: { topicTitle: string; goal: string }): LhMarkerMessage {
	return {
		id: `topic_seed_${chatId}`,
		role: "custom",
		customType: "topic-seed",
		content: `Lesson topic: ${topic.topicTitle}. Goal: ${topic.goal}`,
		display: true,
		details: { topicTitle: topic.topicTitle, goal: topic.goal },
		timestamp: Date.now(),
	};
}

/** The hidden second request when a lesson ends on plain text without its
 *  owed check: model-facing scaffolding only. No view case renders it. */
export const CHECK_CONTINUATION_TEXT = "Continue: pose the graded question this step owes by calling quiz or explain.";

export function newCheckContinuationMessage(): LhMarkerMessage {
	return {
		id: newMessageId(),
		role: "custom",
		customType: "check-continuation",
		content: CHECK_CONTINUATION_TEXT,
		display: false,
		details: null,
		timestamp: Date.now(),
	};
}

/** The plan presentation block: pure UI history (a frozen snapshot), no
 *  model face — toLlmMessages filters it. `planCallId` keys idempotent
 *  emission (one block per successful plan_init call). */
export function newPlanBlockMessage(
	planCallId: string,
	block: unknown,
): LhMarkerMessage {
	return {
		id: `pb_${Date.now().toString(36)}_${randomHex(4)}`,
		role: "custom",
		customType: "plan-block",
		content: "",
		display: true,
		details: { planCallId, block },
		timestamp: Date.now(),
	};
}

/** One picked proposition of the graph-context marker (the learner's map
 *  pick — name + statement as the learner SAW them at pick time). */
export interface GraphContextPick {
	id: string;
	name: string;
	statement: string;
	retestKind?: "hypercorrection";
}

/** The session's map context (owner, 2026-10-04): a SEPARATE custom
 *  message BEFORE the learner's first user message — the picked
 *  propositions plus the reasoning chains among them (pre-formatted
 *  lines, formatChainLine shape). The model reads `content` (flattened
 *  to a user message by toLlmMessages like every marker); `details`
 *  feeds the transcript's collapsible GraphContextCard. No more seed
 *  text glued into the first prompt. */
export function newGraphContextMessage(picks: readonly GraphContextPick[], chains: readonly string[]): LhMarkerMessage {
	// IDS FIRST (owner round 9, 2026-10-05 — the mastery-trace contract):
	// each proposition is introduced ONCE with its id, name, and statement;
	// the problem tool's `target` field takes these ids (names normalize to
	// ids at the seam). Chains below stay NAMES — they are comprehension
	// context, not tags; names read, ids reference.
	const hasHypercorrection = picks.some((p) => p.retestKind === "hypercorrection");
	const lines = [
		// PREAMBLE LAW (owner, 2026-10-10): custom markers flatten to
		// USER-role messages on the wire (toLlmMessages) — this text arrives
		// in the learner's voice channel, so it must not read like a system
		// broadcast. The bracket convention (NEXT_PROBLEM_TEXT's kin) marks
		// it honestly as injected session context, not learner speech.
		"[Session context] — picked from the learner's knowledge map when starting this session:",
		"",
		"Propositions (id — name: statement; the problem tool's target field uses these ids):",
		...picks.map((p) =>
			p.retestKind === "hypercorrection"
				? `- [${p.id}] ${p.name}: ${p.statement} [hypercorrection retest: prior high-confidence miss — test on a fresh surface and verify autonomous transfer]`
				: `- [${p.id}] ${p.name}: ${p.statement}`,
		),
	];
	if (hasHypercorrection) {
		lines.push(
			"",
			"Hypercorrection retest note: items marked [hypercorrection retest] come from recent high-confidence errors. Open with a problem on a fresh surface (never the original wording or framing) to verify autonomous transfer without announcing it is a retest.",
		);
	}
	if (chains.length > 0) {
		lines.push("", "Reasoning chains among them (premises → conclusion):", ...chains.map((c) => `- ${c}`));
	}
	return {
		id: newMessageId(),
		role: "custom",
		customType: "graph-context",
		content: lines.join("\n"),
		display: true,
		details: { propositions: picks, chains },
		timestamp: Date.now(),
	};
}

/** The learner's thinking submission (ONE send lane, owner round
 *  2026-10-05): the register is no longer declared by a button — the
 *  model READS the text to tell working traces from claimed answers. The
 *  content label is the single "Your thinking"; `details` keeps the raw
 *  payload for the transcript card. One problem may carry many
 *  submissions. */
export function newThinkingMessage(problemCallId: string, text: string, images?: readonly ImageContent[], widgetAnswer?: WidgetAnswer): LhMarkerMessage {
	return {
		id: newMessageId(),
		role: "custom",
		customType: "practice-thinking",
		content: [`${THINKING_LABEL}:`, ...(widgetAnswer ? [`Submitted through the problem's widget: ${widgetAnswer.summary || "(no summary)"}`, `Widget value: ${JSON.stringify(widgetAnswer.value)}`] : []), text].join("\n"),
		display: true,
		details: { problemCallId, text, ...(widgetAnswer ? { widgetAnswer } : {}), ...(images?.length ? { images: images.map(image => ({ ...image })) } : {}) },
		timestamp: Date.now(),
	};
}

/** The learner's explicit move-on signal (owner round 16): appended by
 *  the next input (the composer band's chip, or Enter on an empty
 *  composer during the between-problems pause). The content is the
 *  single-sourced NEXT_PROBLEM_TEXT — the model's unambiguous go-ahead;
 *  the transcript renders its own compact line off the marker (never
 *  the content). */
export function newNextMessage(): LhMarkerMessage {
	return {
		id: newMessageId(),
		role: "custom",
		customType: "practice-next",
		content: NEXT_PROBLEM_TEXT,
		display: true,
		details: {},
		timestamp: Date.now(),
	};
}

/** The problem-dismissal marker (ask-style discard, owner 2026-10-04):
 *  UI-ONLY — toLlmMessages filters it. The model's face arrives later, at
 *  the user's next input, as the synthesized conclude pair
 *  (concludedByDismissalPair below) — the agent sees the dismissal as a
 *  conclude call it "made" with outcome "dismissed", so the slot-freed
 *  state and the dismissal read through the one vocabulary it owns. */
export function newProblemDismissedMarker(problemCallId: string): LhMarkerMessage {
	return {
		id: newMessageId(),
		role: "custom",
		customType: "problem-dismissed",
		content: "",
		display: true,
		details: { problemCallId },
		timestamp: Date.now(),
	};
}

const DISMISSAL_CONCLUDE_SOURCE = { api: "faux", provider: "synthetic", model: "synthetic-conclude" } as const;
const dismissalConcludeCallId = (problemCallId: string): string => `call_conc_${problemCallId}`;

/** The dismissal's deferred conclude (owner ruling 2026-10-04): the pair
 *  prepended to the user's NEXT input — a synthetic assistant message
 *  carrying a conclude call (outcome "dismissed") plus its ack result, so
 *  both the record and the model context read the problem as concluded
 *  by dismissal, slot freed. Pure; ids are deterministic off the problem
 *  call id (idempotent shape — the pending-dismissal gate guarantees the
 *  pair appends at most once per marker). */
export function concludedByDismissalPair(
	problemCallId: string,
): [LhMessage & AssistantMessage, LhMessage & ToolResultMessage] {
	const callId = dismissalConcludeCallId(problemCallId);
	const now = Date.now();
	// The stamps are placeholders by design: history serialization reads
	// ONLY the content blocks (verified in pi-ai's converters), and the
	// app's money channel is the parallel turns log, never message
	// objects — so "synthetic" never corrupts a wire view or a cost fold.
	const syntheticStamps = {
		...DISMISSAL_CONCLUDE_SOURCE,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "toolUse",
	} as const;
	return [
		{
			id: newMessageId(),
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: PRACTICE_CONCLUDE_TOOL, arguments: { outcome: "dismissed" } }],
			timestamp: now,
			...syntheticStamps,
		},
		{
			id: newMessageId(),
			role: "toolResult",
			toolCallId: callId,
			toolName: PRACTICE_CONCLUDE_TOOL,
			content: [{ type: "text", text: CONCLUDE_ACK_TEXT }],
			details: { outcome: "dismissed", problemCallId },
			isError: false,
			timestamp: now,
		},
	];
}

function isDismissalConcludeSource(message: AssistantMessage): boolean {
	return message.api === DISMISSAL_CONCLUDE_SOURCE.api && message.provider === DISMISSAL_CONCLUDE_SOURCE.provider && message.model === DISMISSAL_CONCLUDE_SOURCE.model;
}

/** Find the one host dismissal pair at the head of the new input, if proven.
 *  The dismissal marker may already be in the adopted prefix, or may have
 *  just landed. Preflight can append the active compaction before the pair;
 *  no fresh input or output can precede it in the same write-ahead batch.
 *  A steer left by an earlier wake is a separate attempt. If it is not
 *  already adopted, fail closed and let full reconciliation show the pair. */
export function writeAheadDismissalConcludeIndex(record: readonly LhMessage[], from: number): number {
	let index = from;
	while (index < record.length && record[index]!.role !== "assistant") index++;
	const conclude = record[index], ack = record[index + 1];
	if (conclude?.role !== "assistant" || !isDismissalConcludeSource(conclude) ||
		conclude.stopReason !== "toolUse" || !Array.isArray(conclude.content) || conclude.content.length !== 1 ||
		ack?.role !== "toolResult" || ack.toolName !== PRACTICE_CONCLUDE_TOOL || ack.isError !== false ||
		!conclude.id || !ack.id || conclude.id === ack.id) return -1;
	const call = conclude.content[0];
	const details = ack.details as { outcome?: unknown; problemCallId?: unknown } | null | undefined;
	if (call?.type !== "toolCall" || call.name !== PRACTICE_CONCLUDE_TOOL || call.arguments?.outcome !== "dismissed" ||
		details?.outcome !== "dismissed" || typeof details.problemCallId !== "string" || !details.problemCallId ||
		call.id !== dismissalConcludeCallId(details.problemCallId) || ack.toolCallId !== call.id) return -1;
	const before = record.slice(0, index);
	const marker = before.findLastIndex(message => message.role === "custom" && message.customType === "problem-dismissed");
	if (pendingProblemDismissalOf(before) !== details.problemCallId) return -1;
	const head = Math.max(from, marker + 1);
	if (index !== head) {
		if (index !== head + 1) return -1;
		const compaction = activeCompactionOf(record);
		const summaryHeader = `${COMPACTED_HISTORY_HEADER}\n\n`;
		if (!compaction || record[head] !== compaction || !compaction.id || compaction.display !== true ||
			typeof compaction.content !== "string" || !compaction.content.startsWith(summaryHeader) ||
			!compaction.content.slice(summaryHeader.length).trim() ||
			record.some((message, offset) => offset !== head && message.id === compaction.id)) return -1;
		const kept = keptIndexFor(before, compaction);
		if (kept <= 0 || kept >= head) return -1; // preflight kept a real tail before writing the marker
	}
	if (record.some((message, offset) => offset !== index && offset !== index + 1 && (
		message.id === conclude.id || message.id === ack.id || (offset >= from && message.role === "assistant" && isDismissalConcludeSource(message))
	))) return -1;
	return index;
}

/** The widget answer of the learner's newest submission on a problem, or undefined when none carried one. */
export function lastWidgetAnswerOf(messages: readonly LhMessage[], problemCallId: string): WidgetAnswer | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if ((m as { role?: string }).role !== "custom" || (m as LhMarkerMessage).customType !== "practice-thinking") continue;
		const details = (m as LhMarkerMessage).details as { problemCallId?: string; widgetAnswer?: WidgetAnswer } | undefined;
		if (details?.problemCallId === problemCallId && details.widgetAnswer) return details.widgetAnswer;
	}
	return undefined;
}

// ─── native scans (the UIMessage-era pending/phase seams, natively) ──────────

/** Current learner-facing AGY poses, retaining exact historical owner IDs.
 * Native continuation authority is checked by the host against its ref. */
export function nativePoseSources(messages: readonly LhMessage[]): (LhMessage & AssistantMessage)[] {
	if (!messages.some(message => message.role === "assistant" && message.provider === ANTIGRAVITY_PROVIDER)) return [];
	const ids = new Set([
		...questionCallsOf(messages).filter(call => call.status === "answerable").map(call => call.messageId),
		...pluginQuestionCallsOf(messages).filter(call => call.status === "answerable" || call.status === "unreadable").map(call => call.occurrence.messageId),
		activeProblemOccurrenceOf(messages)?.messageId,
	]);
	return messages.filter((message): message is LhMessage & AssistantMessage => message.role === "assistant" && message.provider === ANTIGRAVITY_PROVIDER && ids.has(message.id));
}

/** Every toolResult id in the record — answer-event validation (the call
 *  must be a DANGLING question call, not an already-answered one). */
export function answeredCallIds(messages: readonly LhMessage[]): Set<string> {
	return resultIdsFrom(messages);
}

