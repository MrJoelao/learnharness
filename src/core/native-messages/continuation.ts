/**
 * The continuation fold (Wave D: the SDK's
 * lastAssistantMessageIsCompleteWithToolCalls, natively): does the record
 * END on un-consumed tool results, a dismissal pause, or an owed handoff.
 */

import type { AssistantMessage, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { pluginProblemForCall } from "../plugin-problems.ts";
import { readPluginQuestionCancellation, readPluginQuestionMessageAnnotation } from "../plugin-questions.ts";
import type { LhMessage } from "../native-messages.ts";
import { isNeutralTailMarker, tailIgnoringNeutralMarkers } from "./record-primitives.ts";
import { nativeInputCause } from "./input-cause.ts";
import { pluginQuestionCallsOf, pluginQuestionResultMatches } from "./question-calls.ts";
import { PRACTICE_PROBLEM_TOOL } from "./problem-scan.ts";
import { endsInCommittedSplit } from "../topic-split.ts";

type AssistantRecord = LhMessage & AssistantMessage;
type ToolResultRecord = LhMessage & ToolResultMessage;

/** Is this record message a user-dismissed question result? The full
 *  answer rides the toolResult's `details` (newAnswerResult) — the
 *  dismissal pause and the continuation fold both read it. */
function isDismissedResult(m: LhMessage): boolean {
	if ((m as { role?: string }).role !== "toolResult") return false;
	const details = (m as { details?: unknown }).details as { dismissed?: unknown } | undefined;
	return details?.dismissed === true || readPluginQuestionCancellation((m as ToolResultMessage).details) !== null;
}

/** The dismissal pause (owner design 2026-10-03, "A2"): the record ends
 *  in user dismissal — the session waits for the USER. While paused,
 *  nothing auto-wakes: the continuation fold demands nothing (below) and
 *  the wake pipeline holds job deliveries in the steer queue until the
 *  next send. Derived from the tail — no latch to persist or clear; any
 *  user message flips it off by changing the record. */
export function endsInDismissal(record: readonly LhMessage[]): boolean {
	const messages = tailIgnoringNeutralMarkers(record);
	const last = messages[messages.length - 1];
	return last !== undefined && isDismissedResult(last);
}

/** The recovery click authorizes its immediate replacement turn, not an
 * automatic restart if only the write-ahead error results survived. No new
 * stored latch: explicit input or replacement output changes this tail. */
export function endsInQuestionRecovery(record: readonly LhMessage[]): boolean {
	const messages = tailIgnoringNeutralMarkers(record);
	const last = messages[messages.length - 1];
	return last?.role === "toolResult" && last.isError &&
		(last.details as { questionRecovery?: unknown } | null)?.questionRecovery === true;
}

/** Successful probe_done result MESSAGE ids, in transcript order. A call
 *  from a failed/aborted generation grants no completion authority. Its
 *  later result must match both call id and tool name, must not be an
 *  error, and must not explicitly refuse with details.ok:false. Older
 *  clean acknowledgments without ok:true still count. No history changes. */
function isLiveProbeResult(m: ToolResultRecord, calls: ReadonlySet<string>): boolean {
	return calls.has(m.toolCallId) && !m.isError && (m.details as { ok?: unknown } | null | undefined)?.ok !== false;
}
export function probeDoneResultIds(messages: readonly LhMessage[]): Set<string> {
	const calls = new Set<string>();
	const results = new Set<string>();
	for (const m of messages) {
		if (m.role === "assistant") {
			if (m.stopReason === "error" || m.stopReason === "aborted") continue;
			for (const block of m.content) {
				if (block.type === "toolCall" && block.name === "probe_done") calls.add(block.id);
			}
		} else if (m.role === "toolResult" && m.toolName === "probe_done" && isLiveProbeResult(m, calls)) {
			results.add(m.id);
		}
	}
	return results;
}

/** The probe→teach construction seam (chat-handler and the tool guard):
 *  only a concluded call plus a matching successful result means teach. */
export function hasProbeDone(messages: readonly LhMessage[]): boolean {
	return probeDoneResultIds(messages).size > 0;
}

// The trailing results batch (contiguous modulo neutral record markers such as
// compaction dividers, UI-only plan blocks, and closed side-question notes).
function trailingToolResultStart(messages: readonly LhMessage[]): number | undefined {
	if (messages.at(-1)?.role !== "toolResult") return undefined;
	let start = messages.length - 1;
	while (start > 0 && (messages[start - 1]?.role === "toolResult" || isNeutralTailMarker(messages[start - 1]))) {
		start--;
	}
	return start;
}

/** A clean conclusion at the tail owes the server's handoff, not an
 * automatic client continuation. A later learner answer still owes its
 * reaction, and a delivered handoff or subsequent turn ends this tail. */
export function probeHandoffOwed(record: readonly LhMessage[]): boolean {
	const messages = tailIgnoringNeutralMarkers(record);
	const start = trailingToolResultStart(messages);
	if (start === undefined || messages[start - 1]?.role !== "assistant") return false;
	const concludedIds = probeDoneResultIds(messages.slice(start - 1));
	if (!concludedIds.size) return false;
	const concludedAt = messages.findLastIndex(message => concludedIds.has(message.id));
	return !messages.slice(concludedAt + 1).some((message, index) =>
		nativeInputCause(message, messages.slice(0, concludedAt + 1 + index)) === "learner");
}

/** PRACTICE (owner design, 2026-10-04): a batch acking a problem POSE
 * owes nothing — terminate:true ended that turn DELIBERATELY (the
 * learner's next thinking submission is the next turn), and unlike a
 * question's placeholder this ack PERSISTS (the model reads its own
 * "Problem posed" result later). Without this fold a reload after a
 * pose would wake a phantom continuation turn. */
function acksPosedProblem(messages: readonly LhMessage[], owner: AssistantRecord, results: readonly ToolResultRecord[]): boolean {
	const isPoseAck = (m: ToolResultRecord) => m.toolName === PRACTICE_PROBLEM_TOOL && m.details == null;
	const ownsPluginProblem = (m: ToolResultRecord) => owner.content.some((call, contentIndex) => call.type === "toolCall" && call.id === m.toolCallId && call.name === m.toolName &&
		!!pluginProblemForCall(messages, { messageId: owner.id, contentIndex, toolCallId: call.id, toolName: call.name }));
	return results.some((m) => !m.isError && (isPoseAck(m) || ownsPluginProblem(m)));
}

/** At least one call, and every call has its result (a plugin question only
 * through its exact host result — a dangling question is the dock's domain). */
function allCallsAnswered(owner: AssistantRecord, results: readonly ToolResultRecord[]): boolean {
	const answered = new Set(results.map((m) => m.toolCallId));
	const calls = owner.content.filter((b): b is ToolCall => b.type === "toolCall" && typeof b.id === "string");
	return calls.length > 0 && calls.every((call) => {
		const contentIndex = owner.content.indexOf(call);
		const annotation = readPluginQuestionMessageAnnotation(owner, contentIndex);
		return annotation.status === "absent" || annotation.status === "attempt" ? answered.has(call.id) : results.some(result => pluginQuestionResultMatches(result, {
			messageId: owner.id, contentIndex, toolCallId: call.id, toolName: call.name,
		}, annotation));
	});
}

function hasOpenPluginQuestion(messages: readonly LhMessage[]): boolean {
	return pluginQuestionCallsOf(messages).some(call => call.status === "answerable" || call.status === "unreadable");
}

/**
 * Does the record END on un-consumed tool results — a turn that stopped
 * after its tools ran (a job dispatch's ack, an aborted answer turn),
 * leaving the agent owing a continuation? This is the mount/sync
 * continuation seam's gate (chat.tsx): when true and nothing runs, the
 * client sends {type:"continue"} and the teacher picks up from the record.
 *
 * The pre-Wave-D client asked the SDK's
 * lastAssistantMessageIsCompleteWithToolCalls (last view message is
 * assistant; its last step's tool calls all output-available or
 * output-error; at least one). The native fold over the record: the last
 * message is a toolResult, and the results' OWNING assistant message has
 * at least one call, ALL of them answered (a dangling question — the
 * dock's domain — fails the all-answered rule and never fires a turn,
 * exactly as the SDK's every(output-available) did).
 */
export function needsContinuation(record: readonly LhMessage[]): boolean {
	const messages = tailIgnoringNeutralMarkers(record);
	const start = trailingToolResultStart(messages);
	if (start === undefined || hasOpenPluginQuestion(messages)) return false;
	// The dismissal rule (A2 + owner ruling 2026-10-03, round-1 incident):
	// the batch's LAST resolution decides. Ending on a dismissal = the
	// user signaled STOP — no wake, no reaction owed now; the answers'
	// reactions ride the user's next plain message. Ending on a real
	// answer = the reaction is owed. One law with the pump's pause
	// (endsInDismissal reads the same last result), so continuation,
	// delivery-holding, and the pause can never disagree.
	if (isDismissedResult(messages[messages.length - 1]!) || endsInQuestionRecovery(messages)) return false;
	const owner = messages[start - 1];
	if (owner?.role !== "assistant" || !Array.isArray(owner.content)) return false;
	const results = messages.slice(start).filter((m): m is ToolResultRecord => m.role === "toolResult");
	return !probeHandoffOwed(messages) && !endsInCommittedSplit(messages) && !acksPosedProblem(messages, owner, results) && allCallsAnswered(owner, results);
}
