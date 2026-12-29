/**
 * THE VIEW MODEL (Wave D, owner-approved 2026-09-26): the client's transcript
 * view — native record messages (+ the live turn's working messages) grouped
 * into today's exact render shape. The golden master is the pre-Wave-D UI
 * (owner fork 1): everything the agent produces is ONE continuous document
 * per run — step separators between the loop's steps, artifact and answered
 * cards inline, the teacher's reaction continuing below an answered quiz.
 *
 * This is the grouping canon of the deleted server-side projection
 * (core/projection.ts, Wave B), moved client-side, app-owned, with zero AI-SDK
 * types — plus the LIVE-TURN layer the projection never had: mid-turn tool
 * execution states (input-streaming → input-available/output-error/output),
 * so the dock mounts only after a call clears the validation boundary
 * (tool_execution_end) and the shimmer names the running activity.
 *
 * GROUPING RULE: one assistant view message per GROUP — consecutive assistant
 * + toolResult messages, bounded by user/marker messages; toolResults attach
 * to the tool part of their call (searching backward — an answered quiz's
 * result lands on the part that asked it, even turns later); a group's id is
 * its FIRST assistant message's id.
 *
 * Plan blocks: a plan-block marker has no message of its own — its data part
 * splices into the preceding assistant group, IN FLOW right after the last
 * successful plan_init call (the presentation moment).
 *
 * Question tools on the wire (owner fork 2): the agent's closing
 * tool_execution_end carries the in-memory "Question posed" placeholder —
 * projectView IGNORES clean question executions (the part stays
 * input-available; the learner's answer arrives as a real toolResult). The
 * placeholder never persists, so settled records never see it.
 *
 * Pure and deterministic: client-safe (no node deps), same input → same view.
 */

import type { AssistantMessage, ImageContent, ToolResultMessage } from "@earendil-works/pi-ai";
import { ANTIGRAVITY_PROVIDER, antigravityPoseErrorId } from "./contracts/antigravity.ts";
import type { LhMarkerMessage, LhMessage } from "./native-messages.ts";
import { activeProblemOf, PRACTICE_PROBLEM_TOOL, PRACTICE_CONCLUDE_TOOL, problemInputForConclude, SEND_TO_USER_TOOL, callProse, failedOutputCallIds, LESSON_QUESTION_TOOLS, pluginQuestionResultMatches } from "./native-messages.ts";
import { nativePoseErrorSnapshot } from "./native-messages/question-calls.ts";
import { readPluginQuestionMessageAnnotation, readPluginQuestionCancellation, type PluginQuestionAnnotationRead } from "./plugin-questions.ts";
import { pluginProblemIndex, type PluginProblemSnapshot } from "./plugin-problems.ts";
import { activeCompactionOf, type CompactionDetails } from "./compaction.ts";
import { QUESTION_TOOLS } from "./pending.ts";
import type { SubagentArtifactData, SubagentResultMeta } from "./contracts/jobs.ts";
import type { PlanBlockData } from "./contracts/chat.ts";
import { messageWidgetFences } from "./widget-fences.ts";
import { withTranscriptViewSource as sourced } from "./transcript-view-source.ts";

/** One projected transcript part consumed by host renderers and phase/input
 * scanners. type selects the part vocabulary; common fields are optional
 * because text, tools and data parts carry different payloads. Additional
 * fields remain unknown through the index signature and require narrowing. */
export interface LhViewPart extends Record<string, unknown> {
	type: string;
	id?: string;
	text?: string;
	state?: string;
	toolCallId?: string;
	/** Native location, retained across display grouping (client-only). */
	sourceMessageId?: string;
	sourceContentIndex?: number;
	/** Must be selected before any generic tool renderer; never a raw trace. */
	pluginQuestion?: Exclude<PluginQuestionAnnotationRead, { status: "absent" }>;
	pluginProblem?: PluginProblemSnapshot;
	input?: unknown;
	output?: unknown;
	rawInput?: unknown;
	errorText?: string;
	/** Text parts holding a ```widget-spec fence: the inputs of widgetId. */
	widgetSource?: WidgetSource;
	/** Native result retained for public plugin renderers and readable fallbacks. */
	result?: Pick<ToolResultMessage, "content" | "details" | "isError">;
	data?: unknown;
}

/** Where a text part's widget fences sit in their native message:
 *  `fenceOffset` widget fences precede this text (messageWidgetFences). */
export interface WidgetSource {
	messageTimestamp: number;
	fenceOffset: number;
}

/** A view message: user (bubble) or assistant (one continuous run). */
export interface LhViewMessage {
	id: string;
	role: "user" | "assistant";
	parts: LhViewPart[];
	/** The subagentResult meta the steer cards read (marker details). */
	metadata?: unknown;
}

/** A tool call's live execution outcome (from tool_execution_end). */
export interface LiveExecution {
	isError: boolean;
	/** The clean result's details payload (the card's output). */
	output?: unknown;
	/** The failure text (output-error parts). */
	errorText?: string;
	result?: Pick<ToolResultMessage, "content" | "details" | "isError">;
}

/** The live turn's execution layer, maintained by the session hook. */
export interface LiveTurnState {
	/** toolCallId → its execution outcome seen so far. */
	executions: ReadonlyMap<string, LiveExecution>;
	/** True while the turn runs — calls with no execution yet render
	 *  input-streaming (the shimmer); settled dangling calls render
	 *  input-available (the dock mounts from the record). */
	inFlight: boolean;
	/** Ids of the messages THIS consume is streaming (optimistic round 3,
	 *  2026-10-02): an arrived-but-empty streaming message projects one
	 *  empty reasoning part — the thinking row — so the placeholder's
	 *  handoff is seamless; settled empty messages stay hidden. */
	streamingIds: ReadonlySet<string>;
}

function textPart(text: string): LhViewPart {
	return { type: "text", text, state: "done" };
}

/** The result a tool part should show, from a native toolResult. */
function applyResult(part: LhViewPart, result: ToolResultMessage): void {
	if (part.pluginQuestion) {
		// Authored payload/error prose must never escape through generic trace.
		if (result.isError) { part.state = "output-error"; return; }
		part.state = "output-available";
		part.output = result.details;
		return;
	}
	part.result = { content: result.content, details: result.details, isError: result.isError };
	if (result.isError) {
		part.state = "output-error";
		part.rawInput = part.input;
		const text = result.content.find((c) => c.type === "text");
		part.errorText = text && text.type === "text" ? text.text : "The tool call failed.";
	} else {
		part.state = "output-available";
		part.output = result.details;
	}
}

/** Does this assistant group carry a successful plan_init (the splice target)? */
function lastSuccessfulPlanInit(parts: LhViewPart[]): number {
	let idx = -1;
	parts.forEach((p, i) => {
		if (p.type !== "tool-plan_init") return;
		const ok = (p.output as { ok?: unknown } | undefined)?.ok;
		if (ok === true) idx = i;
	});
	return idx;
}

/** Project the native record (+ live turn working list) into the client's
 *  view messages. Pure: the same input always projects to the same list. */
export function projectView(messages: readonly LhMessage[], live?: LiveTurnState): LhViewMessage[] {
	const out: LhViewMessage[] = [];
	// Single-pass pre-indexing to avoid O(N^2) scans and per-message tail slices.
	const outputErrors = new Map<string, ToolResultMessage>();
	const poseErrorLastIndex = new Map<string, number>();
	const lastWidgetAnswers = new Map<string, unknown>();
	for (let i = 0; i < messages.length; i++) {
		const message = messages[i]!;
		if (message.role === "toolResult" && message.toolName === SEND_TO_USER_TOOL && message.isError) {
			outputErrors.set(message.toolCallId, message);
		} else if (nativePoseErrorSnapshot(message)) {
			poseErrorLastIndex.set(message.id, i);
		} else if (message.role === "custom" && message.customType === "practice-thinking") {
			const details = message.details as { problemCallId?: string; widgetAnswer?: unknown } | undefined;
			if (details?.problemCallId && details.widgetAnswer) {
				lastWidgetAnswers.set(details.problemCallId, details.widgetAnswer);
			}
		}
	}
	const pluginProblems = pluginProblemIndex(messages);
	// A rejected question never reached the learner, so neither did its lesson.
	const failedCalls = failedOutputCallIds(messages);

	const lastAssistant = (): LhViewMessage | undefined => {
		const last = out[out.length - 1];
		return last && last.role === "assistant" ? last : undefined;
	};
	const toolPartsByCallId = new Map<string, LhViewPart[]>();
	const registerToolPart = (part: LhViewPart): void => {
		if (!part.toolCallId || !part.type.startsWith("tool-")) return;
		let stack = toolPartsByCallId.get(part.toolCallId);
		if (!stack) {
			stack = [];
			toolPartsByCallId.set(part.toolCallId, stack);
		}
		stack.push(part);
	};
	const findToolPart = (result: LhMessage & ToolResultMessage): LhViewPart | undefined => {
		const candidates = toolPartsByCallId.get(result.toolCallId);
		if (!candidates) return undefined;
		// NEWEST-FIRST scan among calls sharing this id (the Lacan heal, 2026-10-04).
		for (let p = candidates.length - 1; p >= 0; p--) {
			const part = candidates[p]!;
			if (part.pluginQuestion) {
				const occurrence = { messageId: part.sourceMessageId!, contentIndex: part.sourceContentIndex!, toolCallId: part.toolCallId!, toolName: part.type.slice(5) };
				if (pluginQuestionResultMatches(result, occurrence, part.pluginQuestion) || (result.isError && part.pluginQuestion.status !== "posed")) return part;
				continue;
			}
			if (!result.lhQuestionOccurrence && !readPluginQuestionCancellation(result.details)) return part;
		}
		return undefined;
	};

	// The active compaction (owner round 14): the fold emits the CUT
	// DIVIDER — the longer, at-the-seam marker — immediately BEFORE the
	// first kept message, so the transcript shows exactly where history
	// was summarized away. Everything before it stays visible to the
	// user (full history is never hidden); only the MODEL's context jumps.
	const compaction = activeCompactionOf(messages);
	const activeProblemId = activeProblemOf(messages)?.toolCallId;

	for (const [mi, m] of messages.entries()) {
		const role = (m as { role?: string }).role;

		if (compaction && m.id === compaction.details.firstKeptMessageId) {
			out.push(sourced({
				id: `cut_${compaction.id}`,
				role: "user",
				parts: [
					{
						type: "data-compaction-cut",
						id: `cc_${compaction.id}`,
						data: { content: compaction.content, details: compaction.details },
					},
				],
			}, m, mi));
		}

		if (role === "user") {
			const content = m.content as string | Array<{ type: string; text?: string }>;
			const parts = typeof content === "string" ? [textPart(content)] : content.flatMap((block): LhViewPart[] => {
				if (block.type === "text") return [textPart(block.text as string)];
				if (block.type === "image") return [{ ...block as ImageContent }];
				return [];
			});
			out.push(sourced({ id: m.id, role: "user", parts }, m, mi));
			continue;
		}

		if (role === "custom") {
			const before = out.length;
			projectMarker(m as LhMarkerMessage, mi, out);
			if (out.length > before) sourced(out[before]!, m, mi);
			continue;
		}

		if (role === "toolResult") {
			applyResultTo(findToolPart(m as LhMessage & ToolResultMessage), m as ToolResultMessage);
			continue;
		}

		if (role === "assistant") {
			const assistant = m as AssistantMessage;
			// OWNER RULING (2026-09-26): reasoning ALWAYS renders above the
			// message it belongs to. Providers emit trailing reasoning tokens
			// (GLM fires a final reasoning burst after the answer), which
			// lands the thinking block AFTER the text in the persisted
			// content — presenting arrival order verbatim put the reasoning
			// UNDER the message. The view canon owns presentation order:
			// stable-partition each assistant message, reasoning parts first
			// (their own order kept), then everything else.
			const rest: LhViewPart[] = [];
			const reasoning: LhViewPart[] = [];
			let textN = 0;
			let reasoningN = 0;
			// LIVE IS POSITIVE EVIDENCE (owner, 2026-10-05): a call renders
			// live ONLY when its own message is streaming THIS turn — session
			// busyness alone can never resurrect a settled call (the practice
			// bug: a thinking submission flipped the POSE turn's problem call
			// back to a spinner mid-transcript; live cards belong at the
			// bottom, and this gate is what puts them there by construction).
			const streamingMessage = live?.streamingIds.has(m.id) === true;
			let fencesBefore = 0;
			for (const [contentIndex, block] of assistant.content.entries()) {
				const blockText = block.type === "text" ? block.text : callProse(block);
				const blockFences = blockText?.includes("widget-spec") ? messageWidgetFences([block]).length : 0;
				const widgetSource = blockFences > 0 ? { widgetSource: { messageTimestamp: assistant.timestamp, fenceOffset: fencesBefore } } : {};
				fencesBefore += blockFences;
				if (block.type === "text") {
					rest.push(sourced({ type: "text", id: `${m.id}-t${textN++}`, text: block.text, state: "done", ...widgetSource }, m, mi, contentIndex));
				} else if (block.type === "thinking") {
					if (!streamingMessage && block.thinking.trim().length === 0) continue;
					reasoning.push(sourced({ type: "reasoning", id: `${m.id}-r${reasoningN++}`, text: block.thinking, state: "done" }, m, mi, contentIndex));
				} else if (block.type === "toolCall") {
					const annotation = readPluginQuestionMessageAnnotation(m, contentIndex);
					if (annotation.status !== "absent") {
						const blocked = assistant.provider === ANTIGRAVITY_PROVIDER && (poseErrorLastIndex.get(antigravityPoseErrorId(m.id)) ?? -1) > mi;
						// Source position, not reasoning-partitioned/grouped view index.
						const qPart = sourced({ type: `tool-${block.name}`, toolCallId: block.id,
							sourceMessageId: m.id, sourceContentIndex: contentIndex, pluginQuestion: annotation,
							state: blocked ? "output-error" : annotation.status === "posed" ? "input-available" : streamingMessage ? "input-streaming" : "output-error" }, m, mi, contentIndex);
						registerToolPart(qPart);
						rest.push(qPart);
						continue;
					}
					const part = sourced(toolPartOf(block, live, streamingMessage), m, mi, contentIndex);
					const pluginProblem = pluginProblems.get(`${mi}\u0000${block.id}\u0000${block.name}`) ?? null;
					if (pluginProblem) { part.pluginProblem = pluginProblem; part.input = pluginProblem.input; }
					if ((QUESTION_TOOLS as readonly string[]).includes(block.name)) {
						part.sourceMessageId = m.id;
						part.sourceContentIndex = contentIndex;
					}
					if ((LESSON_QUESTION_TOOLS as readonly string[]).includes(block.name)) {
						const lesson = callProse(block);
						if (lesson !== undefined && !failedCalls.has(block.id) && part.state !== "output-error") {
							rest.push(sourced({ type: "text", id: `${m.id}-t${textN++}`, text: lesson, state: "done", ...widgetSource }, m, mi, contentIndex, "lesson"));
						}
					}
					if (block.name === SEND_TO_USER_TOOL) {
						// Failed/aborted generations never execute their calls;
						// the provider error/abort UI already owns that outcome.
						if (assistant.stopReason === "error" || assistant.stopReason === "aborted") continue;
						const error = outputErrors.get(block.id);
						if (error) applyResult(part, error);
						if (part.state === "output-error") {
							registerToolPart(part);
							rest.push(part);
						} else {
							const text = callProse(block);
							if (text !== undefined) {
								rest.push(sourced({ type: "text", id: `${m.id}-t${textN++}`, text, state: "done", ...widgetSource }, m, mi, contentIndex));
							}
						}
						// No live tool card or acknowledgement: this channel is
						// ordinary prose, including while its arguments stream.
						continue;
					}
					// The conclusion's reveal join (owner round, 2026-10-05): the
					// hero of a conclude card is the modelSolution committed at POSE
					// time — a record fold, enriched here so the card renders pure.
					if (block.name === PRACTICE_CONCLUDE_TOOL) {
						const problemInput = problemInputForConclude(messages, block.id);
						part.reveal = typeof problemInput?.modelSolution === "string" ? problemInput.modelSolution : undefined;
						part.problemInput = problemInput;
					}
					// A concluded (or dismissed) problem keeps the widget answer it was left with.
					if (block.name === PRACTICE_PROBLEM_TOOL && activeProblemId !== block.id) {
						part.widgetAnswer = lastWidgetAnswers.get(block.id);
					}
					registerToolPart(part);
					rest.push(part);
				}
			}
			const parts: LhViewPart[] = [...reasoning, ...rest];
			const stopped = assistant.stopReason === "aborted" && !live?.streamingIds.has(m.id);
			if (stopped) parts.push({ type: "data-stopped", id: `${m.id}-stopped` });
			if (parts.length === 0) {
				// An arrived-but-silent STREAMING message (owner, optimistic
				// round 3, 2026-10-02): the turn's first applied event can
				// carry empty content — project ONE empty reasoning part so
				// the message's ARRIVAL renders the thinking row (chat.tsx's
				// Reasoning streams the active part: the same spinner +
				// shimmer as the placeholder it replaces — the handoff is
				// seamless and the two can never double). Settled empty
				// messages stay hidden (presentation-only).
				if (live?.streamingIds.has(m.id)) {
					parts.push({ type: "reasoning", id: `${m.id}-r0`, text: "", state: "done" });
				} else {
					continue;
				}
			}
			const group = lastAssistant();
			const step = sourced({ type: "step-start", sourceMessageId: m.id }, m, mi);
			if (group) {
				// Same group: the step separator renders between the steps.
				group.parts.push(step, ...parts);
			} else {
				out.push(sourced({ id: m.id, role: "assistant", parts: [step, ...parts] }, m, mi));
			}
			continue;
		}
	}

	return out;
}

/** The dock-owned tools: question tools (client-owned results — the dock
 *  mounts on the dangling call) and the practice pose (its ack is FINAL —
 *  details: null, never replaced — and the card + dock read the call's
 *  input; the placeholder must never flip the part to output-available).
 *  PRACTICE (2026-10-04): problem joins the placeholder fork; conclude is
 *  a NORMAL tool part (its result acks with no payload, details null —
 *  but the ConcludeCard reads the call's input, and output-available with
 *  output undefined renders fine). */
function isPlaceholderResultTool(name: string): boolean {
	return (QUESTION_TOOLS as readonly string[]).includes(name) || name === "problem";
}

/** A tool call block → its view part, with the live execution layer.
 * `streamingMessage` — POSITIVE EVIDENCE (owner, 2026-10-05): this call's
 * own message is streaming THIS turn. The input-streaming shimmer keys on
 * it, never on session busyness: a call from a settled message can never
 * render live, whatever else is running. */
function toolPartOf(
	block: { id: string; name: string; arguments?: unknown },
	live: LiveTurnState | undefined,
	streamingMessage: boolean,
): LhViewPart {
	const part: LhViewPart = {
		type: `tool-${block.name}`,
		toolCallId: block.id,
		input: block.arguments,
	};
	const exec = live?.executions.get(block.id);
	const isQuestion = isPlaceholderResultTool(block.name);
	if (exec) {
		if (exec.result) part.result = exec.result;
		if (exec.isError) {
			// An invalid call NEVER becomes input-available — the dock's mount
			// gate keys on the clean execution end (the live modal-realism
			// crash: a malformed quiz must never mount).
			part.state = "output-error";
			part.rawInput = block.arguments;
			part.errorText = exec.errorText ?? "The tool call failed.";
		} else if (isQuestion) {
			// Fork 2: the clean "Question posed" placeholder is IGNORED —
			// question tools are client-owned; the dock mounts on the clean
			// end, the answer arrives as a real toolResult.
			part.state = "input-available";
		} else {
			part.state = "output-available";
			part.output = exec.output;
		}
	} else {
		// No execution yet: live ONLY on positive evidence — the call's own
		// message is streaming this turn (its arguments may literally be
		// mid-write). Anything else is a dangling call from a settled
		// message — the dock's pending state, never a shimmer.
		part.state = streamingMessage ? "input-streaming" : "input-available";
	}
	return part;
}

function applyResultTo(part: LhViewPart | undefined, result: ToolResultMessage): void {
	if (part) {
		// Fork 2 (owner, Wave D): the clean "Question posed" placeholder
		// (details: null — tool-execute questionResult) is client-owned
		// question territory. The dock mounts on the dangling call; the
		// AnsweredCard renders only the learner's REAL answer (details set).
		// Flipping the part to output-available on the placeholder would hand
		// AnsweredCard a null and crash the render (the live crash, 2026-09-26).
		const tool = part.type.startsWith("tool-") ? part.type.slice("tool-".length) : part.type;
		const isQuestion = isPlaceholderResultTool(tool);
		if (!result.isError && ((isQuestion && result.details == null) || part.pluginProblem)) {
			// The placeholder fork (fork 2) stands: the clean pose/ask ack carries
			// no card data — NEVER output-available. But the call IS settled
			// (the practice bug, 2026-10-05: this early-return left the part on
			// whatever toolPartOf guessed, which mid-turn resurrected a settled
			// problem as a live spinner). input-available is the settled truth:
			// the ProblemCard reads the call's input, the dock keys on the
			// native fold — neither wants the ack's (null) payload.
			part.state = "input-available";
			return;
		}
		applyResult(part, result);
	}
	// A result with no visible part (e.g. a call whose assistant message
	// rendered nothing) is dropped from the view — the record keeps it.
}

/** A marker's projected message (handoff/steers) or splice (plan block). */
function projectMarker(marker: LhMarkerMessage, messageIndex: number, out: LhViewMessage[]): void {
	switch (marker.customType) {
		case "graph-context": {
			// The session's map context (owner, 2026-10-04): user-side —
			// a minimal collapsible card ABOVE the first user message;
			// never a text bubble (scaffolding, like the thinking card).
			out.push({
				id: marker.id,
				role: "user",
				parts: [{ type: "data-graph-context", id: `gc_${marker.id}`, data: marker.details }],
			});
			return;
		}
		case "probe-handoff": {
			out.push({
				id: marker.id,
				role: "user",
				parts: [{ type: "data-probe-handoff", id: `ph_${marker.id}`, data: marker.details }],
			});
			return;
		}
		case "topic-seed": {
			out.push({
				id: marker.id,
				role: "user",
				parts: [{ type: "data-topic-seed", id: `ts_${marker.id}`, data: marker.details }],
			});
			return;
		}
		case "subagent-steer": {
			const meta = marker.details as SubagentResultMeta;
			const artifact = marker.details as {
				kind: SubagentArtifactData["kind"];
				result: SubagentArtifactData["result"];
				ui?: SubagentArtifactData["ui"];
			};
			out.push({
				id: marker.id,
				role: "user",
				metadata: { subagentResult: meta },
				parts: [
					textPart(marker.content),
					{
						type: "data-subagent-artifact",
						id: `sa_${marker.id}`,
						data: { kind: artifact.kind, result: artifact.result, ui: artifact.ui },
					},
				],
			});
			return;
		}
		case "subagent-abort": {
			const meta = marker.details as SubagentResultMeta & { aborted: true };
			out.push({
				id: marker.id,
				role: "user",
				metadata: { subagentResult: meta },
				parts: [textPart(marker.content), { type: "data-subagent-aborted", id: `sa_${marker.id}`, data: meta }],
			});
			return;
		}
		case "plugin-problem-submission": {
			out.push({ id: marker.id, role: "user", parts: [{ type: "data-plugin-problem-submission", id: `ps_${marker.id}`, data: marker.details }] });
			return;
		}
		case "practice-thinking": {
			// The learner's working trace / committed answer (practice
			// sessions): a user-side card keyed on the structured details
			// (problemCallId, commit, text) — the register lives in the card,
			// not re-parsed from content.
			out.push({
				id: marker.id,
				role: "user",
				parts: [{ type: "data-practice-thinking", id: `pt_${marker.id}`, data: marker.details }],
			});
			return;
		}
		case "practice-next": {
			// The learner's explicit move-on signal (owner round 16): a compact
			// centered system line — the mono-caps chrome register, not prose.
			// The model reads the marker's content; the transcript never shows
			// it (the label is chrome, single-sourced in the renderer).
			out.push({
				id: marker.id,
				role: "user",
				parts: [{ type: "data-practice-next", id: `pn_${marker.id}`, data: null }],
			});
			return;
		}
		case "side-question":
		case "side-question-told":
			// Raw context entries do not split the teaching segment or render
			// loud transcript pills. Its quiet speech-bubble reopens the saved
			// conversation in the floating/docked companion.
			return;
		case "problem-dismissed":
			// UI-only (the ask-style dismissal): the synthesized conclude
			// pair — which rides the NEXT input — carries the record's face.
			return;
		case "compaction": {
			// THE MOMENT DIVIDER (owner round 14): minimal centered small
			// text at the compaction moment — where the user currently is
			// (the marker appends at the record's tail). Clicking opens the
			// full summary. The cut divider is emitted by the fold loop at
			// the kept boundary (see projectView).
			out.push({
				id: marker.id,
				role: "user",
				parts: [
					{
					type: "data-compaction",
					id: `cm_${marker.id}`,
					data: { content: marker.content, details: marker.details as CompactionDetails },
				},
				],
			});
			return;
		}
		case "plan-block": {
			// No message of its own: splice into the preceding assistant
			// group, IN FLOW after the last successful plan_init call.
			const group = out[out.length - 1];
			if (!group || group.role !== "assistant") return;
			const idx = lastSuccessfulPlanInit(group.parts);
			if (idx === -1) return;
			const { block } = marker.details as { planCallId: string; block: PlanBlockData };
			group.parts.splice(idx + 1, 0, sourced({ type: "data-plan-block", id: marker.id, data: block }, marker, messageIndex));
			return;
		}
	}
}
