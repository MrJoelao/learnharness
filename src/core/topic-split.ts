/**
 * Topic split (pure, browser-safe): everything is derived from the durable
 * transcript. The prober's tools have no effects; a successful
 * `split_into_topics` result carries the frozen SplitCommit, and the server
 * materializes child chats from it once the turn is saved.
 *
 * No hashing here: deterministic ids live in the server (node:crypto).
 */

import type { ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { Value } from "typebox/value";
import { Type } from "typebox";
import type { ChatRecord } from "./contracts/chat.ts";
import type { ProbeAssessment } from "./contracts/probe.ts";
import {
	PREPARE_TOPIC_TOOL,
	SPLIT_INTO_TOPICS_TOOL,
	pendingStartSchema,
	splitCommitSchema,
	studyGroupLinkSchema,
	materialRangeSchema,
} from "./contracts/topic-split.ts";
import type { LhMessage } from "./native-messages.ts";
import { tailIgnoringNeutralMarkers, trailingToolResultStart } from "./native-messages/record-primitives.ts";
import { parseAskInput, parsePrepareTopicInput } from "./tool-parts.ts";

export type MaterialRange =
	| { kind: "pages"; sourceId: string; fromPage: number; toPage: number }
	| { kind: "whole"; sourceId: string };
export interface PreparedTopic { topicId: string; title: string; goal: string; material: MaterialRange[]; assessment: ProbeAssessment }
export interface PendingStart { topicTitle: string; goal: string; assessment: ProbeAssessment }
export interface StudyGroupLink { groupId: string }
/** order = the order of the topic question's options */
export interface SplitCommit { subject: string; topics: PreparedTopic[] }

export const TOPIC_OPTION_VALUE = /^t\d{1,2}$/;
export const MAX_TOPICS_HARD = 20;

/** Model id stamped on the synthetic assistant message (probe_done) that seeds a started topic chat. */
export const SEED_PROBE_DONE_MODEL = "synthetic-probe-done";

/** The topic-seed marker as markdown (session export, side-chat lesson): title and goal. */
export function topicSeedMarkdown(details: unknown): string | null {
	const { topicTitle, goal } = (details ?? {}) as { topicTitle?: unknown; goal?: unknown };
	if (typeof topicTitle !== "string" || typeof goal !== "string") return null;
	return `### Lesson topic\n\n**${topicTitle.trim()}**\n\n${goal.trim()}`;
}

// ─── transcript scans ────────────────────────────────────────────────────────

function liveCalls(messages: readonly LhMessage[]): Map<string, ToolCall> {
	const calls = new Map<string, ToolCall>();
	for (const m of messages) {
		if (m.role !== "assistant" || m.stopReason === "error" || m.stopReason === "aborted") continue;
		for (const block of m.content) if (block.type === "toolCall") calls.set(block.id, block);
	}
	return calls;
}

function detailsOf(result: ToolResultMessage): Record<string, unknown> | null {
	return result.details !== null && typeof result.details === "object" ? result.details as Record<string, unknown> : null;
}

/** Results of a tool that ran clean (not an error, no explicit refusal) for a live call. */
function okResults(messages: readonly LhMessage[], tool: string): Array<{ call: ToolCall; result: ToolResultMessage }> {
	const calls = liveCalls(messages);
	const out: Array<{ call: ToolCall; result: ToolResultMessage }> = [];
	for (const m of messages) {
		if (m.role !== "toolResult" || m.toolName !== tool || m.isError || detailsOf(m)?.ok !== true) continue;
		const call = calls.get(m.toolCallId);
		if (call?.name === tool) out.push({ call, result: m });
	}
	return out;
}

type TopicQuestion = { offered: string[]; chosen: string[] };

/** The topic question: the last ANSWERED multiSelect ask_user_question whose
 *  option values ALL match TOPIC_OPTION_VALUE. Other multiSelects do not replace it. */
export function topicQuestion(messages: readonly LhMessage[]): TopicQuestion | null {
	return lastTopicQuestion(messages)?.question ?? null;
}

function lastTopicQuestion(messages: readonly LhMessage[]): { question: TopicQuestion; at: number } | null {
	const calls = liveCalls(messages);
	let found: { question: TopicQuestion; at: number } | null = null;
	for (const [at, m] of messages.entries()) {
		if (m.role !== "toolResult" || m.toolName !== "ask_user_question" || m.isError) continue;
		const call = calls.get(m.toolCallId);
		const details = detailsOf(m);
		if (call?.name !== "ask_user_question" || !details || details.dismissed === true || !Array.isArray(details.answers)) continue;
		const input = parseAskInput(call.arguments);
		if (input?.multiSelect !== true || !input.options?.length) continue;
		const offered = input.options.map((o) => (o.value?.trim() || o.label.trim()));
		if (!offered.every((v) => TOPIC_OPTION_VALUE.test(v))) continue;
		const picked = new Set((details.answers as Array<{ value?: unknown }>).map((a) => a.value));
		found = { question: { offered, chosen: offered.filter((v) => picked.has(v)) }, at };
	}
	return found;
}

/** Successful prepare_topic calls since the last answered topic question (asking
 *  again may give an id another meaning), the last one winning per topicId. */
export function preparedTopics(messages: readonly LhMessage[]): Map<string, PreparedTopic> {
	const topics = new Map<string, PreparedTopic>();
	const since = messages.slice((lastTopicQuestion(messages)?.at ?? -1) + 1);
	for (const { call } of okResults(since, PREPARE_TOPIC_TOOL)) {
		const topic = parsePrepareTopicInput(call.arguments);
		if (topic) topics.set(topic.topicId, topic);
	}
	return topics;
}

/** The split that succeeded in the transcript, with the commit frozen in its result. */
export function committedSplit(messages: readonly LhMessage[]): SplitCommit | null {
	for (const { result } of okResults(messages, SPLIT_INTO_TOPICS_TOOL).reverse()) {
		const commit = detailsOf(result)?.commit;
		if (Value.Check(splitCommitSchema, commit)) return commit as SplitCommit;
	}
	return null;
}

/** Cheap tail check: the trailing tool-result batch holds a successful split. */
export function endsInCommittedSplit(messages: readonly LhMessage[]): boolean {
	const tail = tailIgnoringNeutralMarkers(messages);
	const start = trailingToolResultStart(tail);
	return start !== undefined && tail.slice(start).some((m) => m.role === "toolResult" && m.toolName === SPLIT_INTO_TOPICS_TOOL && !m.isError && detailsOf(m)?.ok === true);
}

/** Why a split would be refused now (empty = fine). */
export function splitProblems(messages: readonly LhMessage[]): string[] {
	if (committedSplit(messages)) return ["A split was already recorded for this session."];
	const question = topicQuestion(messages);
	if (!question) return ["The learner has not answered a topic question (a multiSelect ask_user_question whose option values are t1, t2, ...)."];
	if (question.chosen.length === 0) return ["The learner chose no topic: continue with normal probing instead of splitting."];
	if (question.chosen.length > MAX_TOPICS_HARD) return [`At most ${MAX_TOPICS_HARD} topics can be created; ${question.chosen.length} were chosen.`];
	const prepared = preparedTopics(messages);
	const missing = question.chosen.filter((id) => !prepared.has(id));
	const extra = [...prepared.keys()].filter((id) => !question.chosen.includes(id));
	return [
		...(missing.length ? [`Missing prepare_topic for chosen topics: ${missing.join(", ")}. Only calls made after the last topic question count: if you asked it again, call prepare_topic again for every chosen topic.`] : []),
		...(extra.length ? [`prepare_topic was called for topics the learner did not choose: ${extra.join(", ")}.`] : []),
	];
}

/** Sealed: dormant (pendingStart) or a split not yet retired. A sealed chat takes no turns. */
export function isSealed(record: Pick<ChatRecord, "pendingStart" | "messages">): boolean {
	return record.pendingStart !== undefined || endsInCommittedSplit(record.messages);
}

// ─── pages ───────────────────────────────────────────────────────────────────

/** A document the topic material is cut from. */
export interface TopicDocument { name: string; markdown: string }
export type TopicDocuments = ReadonlyMap<string, TopicDocument>;

export interface PageSlice { page: number; text: string }

const PAGE_MARKER = /^--- Page (\d+) ---$/gm;

/** Pages from the `--- Page N ---` markers (only pages with text carry one, so gaps are normal). */
export function pageIndex(markdown: string): PageSlice[] {
	const marks = [...markdown.matchAll(PAGE_MARKER)].map((m) => ({ page: Number(m[1]), start: m.index }));
	return marks.map((mark, i) => ({ page: mark.page, text: markdown.slice(mark.start, marks[i + 1]?.start ?? markdown.length).trimEnd() }));
}

export type PageSliceResult = { ok: true; text: string } | { ok: false; error: string };

/** Pages from..to inclusive, validated against the first and last marker present. */
export function slicePages(markdown: string, fromPage: number, toPage: number): PageSliceResult {
	const index = pageIndex(markdown);
	if (index.length === 0) return { ok: false, error: "the document has no page markers; use the whole document" };
	if (!Number.isInteger(fromPage) || !Number.isInteger(toPage) || fromPage > toPage) return { ok: false, error: `invalid page range ${fromPage}-${toPage}` };
	const first = index[0]!.page, last = index[index.length - 1]!.page;
	if (fromPage < first || toPage > last) return { ok: false, error: `pages ${fromPage}-${toPage} are outside the document's pages ${first}-${last}` };
	const text = index.filter((p) => p.page >= fromPage && p.page <= toPage).map((p) => p.text).join("\n\n");
	return text ? { ok: true, text } : { ok: false, error: `pages ${fromPage}-${toPage} have no text` };
}

function rangeLabel(range: MaterialRange): string {
	return range.kind === "pages" ? `pp. ${range.fromPage}\u2013${range.toPage}` : "";
}

/** Problems of one range against the available documents (empty = fine). */
function rangeProblems(range: MaterialRange, docs: TopicDocuments): string[] {
	const doc = docs.get(range.sourceId);
	if (!doc) return [`unknown sourceId "${range.sourceId}"`];
	if (range.kind === "whole") return [];
	const sliced = slicePages(doc.markdown, range.fromPage, range.toPage);
	return sliced.ok ? [] : [`${doc.name}: ${sliced.error}`];
}

export function preparedTopicProblems(topic: PreparedTopic, docs: TopicDocuments): string[] {
	return topic.material.flatMap((range) => rangeProblems(range, docs));
}

/** The topic's own material file: each range under a heading with its document name and pages. */
export function topicMaterial(topic: PreparedTopic, docs: TopicDocuments): { ok: true; text: string } | { ok: false; error: string } {
	const problems = preparedTopicProblems(topic, docs);
	if (problems.length) return { ok: false, error: problems.join("; ") };
	const pieces = topic.material.map((range) => {
		const doc = docs.get(range.sourceId)!;
		const body = range.kind === "whole" ? doc.markdown.trim() : (slicePages(doc.markdown, range.fromPage, range.toPage) as { text: string }).text;
		return `# ${[doc.name, rangeLabel(range)].filter(Boolean).join(", ")}\n\n${body}`;
	});
	return { ok: true, text: pieces.join("\n\n") };
}

// ─── record boundary ─────────────────────────────────────────────────────────

/** Drop topic fields a record may not carry (the read/create boundary): pendingStart
 *  on a practice chat, on a chat with messages, or failing its schema; malformed
 *  studyGroup / replacesChatId / topicSplitMaterializedAt / document origin.
 *  Returns the same object when nothing was dropped; `dropped` names what went. */
export function sanitizeTopicFields<T extends ChatRecord>(record: T): { record: T; dropped: string[] } {
	const dropped: string[] = [];
	const out: T = { ...record };
	if (out.pendingStart !== undefined && (out.kind === "practice" || out.messages.length > 0 || !Value.Check(pendingStartSchema, out.pendingStart))) {
		delete out.pendingStart;
		dropped.push("pendingStart");
	}
	if (out.studyGroup !== undefined && !Value.Check(studyGroupLinkSchema, out.studyGroup)) {
		delete out.studyGroup;
		dropped.push("studyGroup");
	}
	if (out.replacesChatId !== undefined && (typeof out.replacesChatId !== "string" || out.replacesChatId === "")) {
		delete out.replacesChatId;
		dropped.push("replacesChatId");
	}
	if (out.topicSplitMaterializedAt !== undefined && typeof out.topicSplitMaterializedAt !== "string") {
		delete out.topicSplitMaterializedAt;
		dropped.push("topicSplitMaterializedAt");
	}
	if (out.sourceDocuments?.some((d) => d.origin !== undefined && !Value.Check(originSchema, d.origin))) {
		out.sourceDocuments = out.sourceDocuments.map(({ origin, ...doc }) => origin === undefined || Value.Check(originSchema, origin) ? { ...doc, ...(origin ? { origin } : {}) } : doc);
		dropped.push("origin");
	}
	if (out.sourceDocuments?.some((d) => d.originNames !== undefined && !Value.Check(originNamesSchema, d.originNames))) {
		out.sourceDocuments = out.sourceDocuments.map(({ originNames, ...doc }) => originNames !== undefined && Value.Check(originNamesSchema, originNames) ? { ...doc, originNames } : doc);
		dropped.push("originNames");
	}
	return { record: dropped.length ? out : record, dropped };
}

const originSchema = Type.Array(materialRangeSchema);
const originNamesSchema = Type.Array(Type.String({ minLength: 1 }), { minItems: 1 });
