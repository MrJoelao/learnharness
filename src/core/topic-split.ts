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
import { ANTIGRAVITY_PROVIDER } from "./contracts/antigravity.ts";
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

export function supportsTopicPlanner(provider: string): boolean {
	return provider !== ANTIGRAVITY_PROVIDER;
}

export type MaterialRange =
	| { kind: "pages"; sourceId: string; fromPage: number; toPage: number }
	| { kind: "lines"; sourceId: string; fromLine: number; toLine: number }
	| { kind: "whole"; sourceId: string };
export interface SplitDraftDocument {
	sourceId: string;
	name: string;
	/** Physical PDF page count (or marker count for marker-bearing non-PDF files). */
	pages?: number;
	/** Count of extracted `--- Page N ---` text markers when distinct or known. */
	textPages?: number;
	lines?: number;
	nonblankLines?: number;
}
export interface TopicDraft { id: string; title: string; goal: string; material: MaterialRange[] }
export interface SplitDraft { draftId: string; subject: string; topics: TopicDraft[]; documents: SplitDraftDocument[] }
export interface PreparedTopic { topicId: string; title: string; goal: string; material: MaterialRange[]; assessment: ProbeAssessment }
export interface PendingStart { topicTitle: string; goal: string; assessment?: ProbeAssessment }
export interface StudyGroupLink { groupId: string }
/** order = the order of the topic question's options */
export interface SplitCommit { subject: string; topics: PreparedTopic[] }

export const TOPIC_OPTION_VALUE = /^t\d{1,2}$/;
export const MAX_TOPICS_HARD = 20;
export const NONBLANK_LINES_PER_EQUIVALENT_PAGE = 40;
export const SPLIT_SUGGEST_EQUIVALENT_PAGES = 60;

/** Model id stamped on the synthetic assistant message (probe_done) that seeds a started topic chat. */
export const SEED_PROBE_DONE_MODEL = "synthetic-probe-done";

/** Fixed assessment for "Start from zero": skips probing and hands straight to the Teacher. */
export const FROM_ZERO_ASSESSMENT: ProbeAssessment = {
	strands: [{ strand: "Foundations", assessment: "No prior knowledge, start from the basics" }],
};

export type PendingSeedTurn = "probe" | "teacher";

/** Whether a chat's transcript sits right after its durable topic-start seed
 *  with no first turn completed yet:
 *  - `[topic-seed]` → `"probe"` (neutral marker: requires explicit resume)
 *  - `[topic-seed, synthetic probe_done, toolResult]` → `"teacher"` (handoff owed)
 *  - `[topic-seed, synthetic probe_done, toolResult, probe-handoff]` → `"teacher"` (handoff saved, turn never finished) */
export function pendingSeedTurn(chatId: string, messages: readonly LhMessage[]): PendingSeedTurn | null {
	const core = tailIgnoringNeutralMarkers(messages);
	if (core.length === 0) return null;
	const first = core[0]!;
	if (first.role !== "custom" || first.customType !== "topic-seed") return null;
	if (first.id !== `topic_seed_${chatId}`) return null;
	if (core.length === 1) return "probe";
	const second = core[1];
	const third = core[2];
	if (
		second?.role !== "assistant" ||
		second.model !== SEED_PROBE_DONE_MODEL ||
		third?.role !== "toolResult" ||
		third.toolName !== "probe_done" ||
		third.isError
	) return null;
	if (core.length === 3) return "teacher";
	const fourth = core[3];
	if (
		core.length === 4 &&
		fourth?.role === "custom" &&
		fourth.customType === "probe-handoff" &&
		fourth.id === `steer_probe_${chatId}`
	) return "teacher";
	return null;
}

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

/** A document the topic material is cut from. `pages` is the physical page
 *  count (v3 PDFs only); omitting it preserves v2 marker-bound semantics. */
export interface TopicDocument { name: string; markdown: string; pages?: number }
export type TopicDocuments = ReadonlyMap<string, TopicDocument>;

/** Count distinct pages per source; line ranges or unknown whole-document counts make the total unavailable. */
export function materialPageCount(material: readonly MaterialRange[], docs: readonly SplitDraftDocument[]): number | undefined {
	const bySource = new Map<string, MaterialRange[]>();
	for (const range of material) {
		if (range.kind === "lines") return undefined;
		bySource.set(range.sourceId, [...(bySource.get(range.sourceId) ?? []), range]);
	}
	let total = 0;
	for (const [sourceId, ranges] of bySource) {
		const doc = docs.find((entry) => entry.sourceId === sourceId);
		if (!doc) return undefined;
		if (ranges.some((range) => range.kind === "whole")) {
			if (doc.pages === undefined) return undefined;
			total += doc.pages;
			continue;
		}
		const intervals = ranges.flatMap((range) => range.kind === "pages" ? [[range.fromPage, range.toPage] as const] : []).sort((a, b) => a[0] - b[0]);
		let end = 0;
		for (const [from, to] of intervals) {
			total += Math.max(0, to - Math.max(from, end + 1) + 1);
			end = Math.max(end, to);
		}
	}
	return total;
}

/** Count total and non-blank lines in converted text (1-based line indexing matches `read`). */
export function countLines(text: string): { lines: number; nonblankLines: number } {
	if (text.length === 0) return { lines: 0, nonblankLines: 0 };
	let lines = 0;
	let nonblankLines = 0;
	let start = 0;
	for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n", start)) {
		lines++;
		if (text.slice(start, end).trim()) nonblankLines++;
		start = end + 1;
	}
	return { lines: lines + 1, nonblankLines: nonblankLines + Number(Boolean(text.slice(start).trim())) };
}

/** Equivalent pages for split-suggestion threshold: PDF pages directly, or 1 per 40 nonblank MD/TXT lines. */
export function equivalentPages(doc: Pick<SplitDraftDocument, "pages" | "nonblankLines">): number | undefined {
	if (doc.pages !== undefined) return doc.pages;
	if (doc.nonblankLines !== undefined) return doc.nonblankLines / NONBLANK_LINES_PER_EQUIVALENT_PAGE;
	return undefined;
}

/** Whether attached documents meet the 60 equivalent-page suggestion threshold. */
export function shouldSuggestTopicSplit(docs: readonly Pick<SplitDraftDocument, "pages" | "nonblankLines">[]): boolean {
	let total = 0;
	for (const doc of docs) total += equivalentPages(doc) ?? 0;
	return total >= SPLIT_SUGGEST_EQUIVALENT_PAGES;
}

/** Count distinct lines per source for unpaginated line/whole ranges; page ranges or unknown line counts return undefined. */
export function materialLineCount(material: readonly MaterialRange[], docs: readonly SplitDraftDocument[]): number | undefined {
	const bySource = new Map<string, MaterialRange[]>();
	for (const range of material) {
		if (range.kind === "pages") return undefined;
		bySource.set(range.sourceId, [...(bySource.get(range.sourceId) ?? []), range]);
	}
	let total = 0;
	for (const [sourceId, ranges] of bySource) {
		const doc = docs.find((entry) => entry.sourceId === sourceId);
		if (!doc) return undefined;
		if (ranges.some((range) => range.kind === "whole")) {
			if (doc.lines === undefined) return undefined;
			total += doc.lines;
			continue;
		}
		const intervals = ranges.flatMap((range) => range.kind === "lines" ? [[range.fromLine, range.toLine] as const] : []).sort((a, b) => a[0] - b[0]);
		let end = 0;
		for (const [from, to] of intervals) {
			total += Math.max(0, to - Math.max(from, end + 1) + 1);
			end = Math.max(end, to);
		}
	}
	return total;
}

export interface PageSlice { page: number; text: string }

const PAGE_MARKER = /^--- Page (\d+) ---$/gm;

export function pageOffsets(markdown: string) {
	return Array.from(markdown.matchAll(PAGE_MARKER), (match) => ({ page: Number(match[1]), start: match.index }));
}

const documentOffsets = new WeakMap<TopicDocument, { pages: ReturnType<typeof pageOffsets>; lines?: number[] }>();

function getDocumentOffsets(doc: TopicDocument) {
	const cached = documentOffsets.get(doc);
	if (cached) return cached;
	const offsets: NonNullable<ReturnType<typeof documentOffsets.get>> = { pages: pageOffsets(doc.markdown) };
	documentOffsets.set(doc, offsets);
	return offsets;
}

function lineOffsets(markdown: string): number[] {
	const offsets = [0];
	for (let end = markdown.indexOf("\n"); end !== -1; end = markdown.indexOf("\n", end + 1)) offsets.push(end + 1);
	return offsets;
}

/** Pages from the `--- Page N ---` markers (only pages with text carry one, so gaps are normal). */
export function pageIndex(markdown: string): PageSlice[] {
	const marks = pageOffsets(markdown);
	return marks.map((mark, i) => ({ page: mark.page, text: markdown.slice(mark.start, marks[i + 1]?.start ?? markdown.length).trimEnd() }));
}

export type PageSliceResult = { ok: true; text: string } | { ok: false; error: string };

/** Resolve authoritative physical PDF page bounds for `slicePages`, or `undefined`
 *  when marker bounds should govern (e.g. marker-bearing MD/TXT uploads or legacy
 *  manifests whose `pages` field was only a marker count or incompatible with the
 *  actual `--- Page N ---` markers present). */
export function resolvePhysicalPageCount(
	markdown: string,
	doc: { pages?: number; textPages?: number; physicalPages?: number },
): number | undefined {
	const index = pageOffsets(markdown);
	if (index.length === 0) return undefined;
	const maxMarker = index.reduce((max, entry) => Math.max(max, entry.page), 0);
	const isCompatible = (value: number | undefined): value is number =>
		typeof value === "number" && Number.isInteger(value) && value > 0 && value >= maxMarker;

	if (doc.physicalPages !== undefined) {
		return isCompatible(doc.physicalPages) ? doc.physicalPages : undefined;
	}
	if (
		isCompatible(doc.pages)
		&& doc.pages > index.length
		&& (doc.textPages === undefined || doc.pages > doc.textPages)
	) {
		return doc.pages;
	}
	return undefined;
}

/** Pages from..to inclusive. When `pageCount` (physical PDF page count) is
 *  provided (v3), physically in-bounds ranges with blank endpoints are allowed
 *  as long as the range contains extractable text; without it (or when the
 *  count is smaller than the highest marker present), bounds check against the
 *  first and last text marker present. */
export function slicePages(markdown: string, fromPage: number, toPage: number, pageCount?: number, index = pageOffsets(markdown)): PageSliceResult {
	if (index.length === 0) return { ok: false, error: "the document has no page markers; use the whole document" };
	if (!Number.isInteger(fromPage) || !Number.isInteger(toPage) || fromPage > toPage) return { ok: false, error: `invalid page range ${fromPage}-${toPage}` };
	const maxMarker = index.reduce((max, entry) => Math.max(max, entry.page), 0);
	const hasPhysicalBounds = typeof pageCount === "number" && Number.isInteger(pageCount) && pageCount > 0 && pageCount >= maxMarker;
	const first = hasPhysicalBounds ? 1 : index[0]!.page;
	const last = hasPhysicalBounds ? pageCount : index[index.length - 1]!.page;
	if (fromPage < first || toPage > last) return { ok: false, error: `pages ${fromPage}-${toPage} are outside the document's pages ${first}-${last}` };
	const text = index.flatMap((p, i) => p.page >= fromPage && p.page <= toPage
		? [markdown.slice(p.start, index[i + 1]?.start ?? markdown.length).trimEnd()] : []).join("\n\n");
	return text ? { ok: true, text } : { ok: false, error: `pages ${fromPage}-${toPage} have no text` };
}

/** Lines from..to inclusive (1-based), allowed only on unpaginated MD/TXT documents. */
export function sliceLines(markdown: string, fromLine: number, toLine: number, offsets?: ReturnType<typeof getDocumentOffsets>): PageSliceResult {
	if ((offsets?.pages ?? pageOffsets(markdown)).length > 0) return { ok: false, error: "the document has page markers; use page ranges or the whole document" };
	if (!Number.isInteger(fromLine) || !Number.isInteger(toLine) || fromLine < 1 || fromLine > toLine) {
		return { ok: false, error: `invalid line range ${fromLine}-${toLine}` };
	}
	const lines = offsets ? offsets.lines ??= lineOffsets(markdown) : lineOffsets(markdown);
	if (lines.length === 0 || markdown.length === 0) return { ok: false, error: "the document is empty" };
	if (toLine > lines.length) return { ok: false, error: `lines ${fromLine}-${toLine} are outside the document's lines 1-${lines.length}` };
	const text = markdown.slice(lines[fromLine - 1], toLine === lines.length ? undefined : lines[toLine]! - 1).trimEnd();
	return text.trim() ? { ok: true, text } : { ok: false, error: `lines ${fromLine}-${toLine} have no text` };
}

function rangeLabel(range: MaterialRange): string {
	if (range.kind === "pages") return `pp. ${range.fromPage}\u2013${range.toPage}`;
	if (range.kind === "lines") return `Lines ${range.fromLine}\u2013${range.toLine}`;
	return "";
}

function sliceMaterialRange(range: MaterialRange, docs: TopicDocuments, includeText: boolean): PageSliceResult {
	const doc = docs.get(range.sourceId);
	if (!doc) return { ok: false, error: `unknown sourceId "${range.sourceId}"` };
	const slice = range.kind === "whole"
		? { ok: true as const, text: includeText ? doc.markdown.trim() : "" }
		: range.kind === "pages"
			? slicePages(doc.markdown, range.fromPage, range.toPage, doc.pages, getDocumentOffsets(doc).pages)
			: sliceLines(doc.markdown, range.fromLine, range.toLine, getDocumentOffsets(doc));
	if (!slice.ok) return { ok: false, error: `${doc.name}: ${slice.error}` };
	if (!includeText) return slice;
	return { ok: true, text: `# ${[doc.name, rangeLabel(range)].filter(Boolean).join(", ")}\n\n${slice.text}` };
}

export function preparedTopicProblems(topic: Pick<PreparedTopic, "material">, docs: TopicDocuments): string[] {
	return topic.material.flatMap((range) => {
		const slice = sliceMaterialRange(range, docs, false);
		return slice.ok ? [] : [slice.error];
	});
}

/** The topic's own material file: each range under a heading with its document name and pages/lines. */
export function topicMaterial(topic: Pick<PreparedTopic, "material">, docs: TopicDocuments): PageSliceResult {
	const pieces: string[] = [];
	const problems: string[] = [];
	for (const range of topic.material) {
		const slice = sliceMaterialRange(range, docs, true);
		if (slice.ok) pieces.push(slice.text);
		else problems.push(slice.error);
	}
	return problems.length ? { ok: false, error: problems.join("; ") } : { ok: true, text: pieces.join("\n\n") };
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
