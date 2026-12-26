import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Value } from "typebox/value";
import type { AssistantMessage, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import {
	DEFAULT_MAX_TOPICS,
	MAX_TOPICS_HARD,
	NONBLANK_LINES_PER_EQUIVALENT_PAGE,
	SEED_PROBE_DONE_MODEL,
	SPLIT_SUGGEST_EQUIVALENT_PAGES,
	branchCut,
	committedSplit,
	countLines,
	effectiveMaxTopics,
	endsInCommittedSplit,
	equivalentPages,
	isSealed,
	materialLineCount,
	materialPageCount,
	parseChatInput,
	needsContinuation,
	pageIndex,
	preparedTopicProblems,
	preparedTopics,
	probeDoneInputSchema,
	projectView,
	resolvePhysicalPageCount,
	sanitizeTopicFields,
	sanitizeUserSettings,
	sessionMarkdown,
	shouldSuggestTopicSplit,
	sideChatLessonDocument,
	sliceLines,
	slicePages,
	splitProblems,
	topicMaterial,
	topicQuestion,
	topicSeedMarker,
	toLlmMessages,
	ChatCutError,
	type ChatRecord,
	type LhMessage,
	type PreparedTopic,
	type TopicDocuments,
} from "../src/core/index.ts";

let seq = 0;
const id = (p: string) => `${p}_${++seq}`;
const ASSESSMENT = { strands: [{ strand: "limits", assessment: "knows slopes" }] };

const json = (value: unknown): ToolCall["arguments"] => JSON.parse(JSON.stringify(value));

function assistant(calls: Array<{ id: string; name: string; arguments: unknown }>): LhMessage & AssistantMessage {
	return {
		id: id("a"), role: "assistant", api: "faux", provider: "synthetic", model: "m", stopReason: "toolUse", timestamp: 0,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		content: calls.map((c) => ({ type: "toolCall" as const, id: c.id, name: c.name, arguments: json(c.arguments) })),
	};
}
function result(callId: string, toolName: string, details: unknown, isError = false): LhMessage & ToolResultMessage {
	return { id: id("r"), role: "toolResult", toolCallId: callId, toolName, content: [{ type: "text", text: "ok" }], details: details as ToolResultMessage["details"], isError, timestamp: 0 };
}

const OPTIONS = ["t1", "t2", "t3"].map((value) => ({ label: `Topic ${value}`, value }));
function ask(callId: string, options: Array<{ label: string; value?: string }>, answers: Array<{ value: string; label?: string }> | "dismissed" | "none", multiSelect = true): LhMessage[] {
	const call = assistant([{ id: callId, name: "ask_user_question", arguments: { question: "Which?", options, multiSelect } }]);
	const details = answers === "dismissed" ? { dismissed: true }
		: { kind: "ask", questionText: "Which?", dontKnow: false, answeredAt: "2026-01-01", options: [], answers: answers === "none" ? [] : answers.map((a, i) => ({ label: a.label ?? a.value, value: a.value, index: i + 1 })) };
	return [call, result(callId, "ask_user_question", details)];
}
const topicArgs = (topicId: string, extra: Partial<PreparedTopic> = {}): PreparedTopic => ({
	topicId, title: `Title ${topicId}`, goal: `Goal ${topicId}`, material: [{ kind: "whole", sourceId: "doc1" }], assessment: ASSESSMENT, ...extra,
});
function prepare(topic: PreparedTopic, ok = true): LhMessage[] {
	const callId = id("pt");
	return [assistant([{ id: callId, name: "prepare_topic", arguments: topic }]), result(callId, "prepare_topic", ok ? { ok: true } : { ok: false }, !ok)];
}
function split(commit: { subject: string; topics: PreparedTopic[] }, ok = true): LhMessage[] {
	const callId = id("sp");
	return [assistant([{ id: callId, name: "split_into_topics", arguments: { subject: commit.subject } }]), result(callId, "split_into_topics", ok ? { ok: true, commit } : { ok: false, error: "no" })];
}
const chosen = (...values: string[]) => ask(id("q"), OPTIONS, values.map((value) => ({ value })));

describe("topicQuestion", () => {
	it("returns offered and chosen in option order", () => {
		assert.deepEqual(topicQuestion(chosen("t3", "t1")), { offered: ["t1", "t2", "t3"], chosen: ["t1", "t3"] });
	});
	it("a later probing multiSelect does not replace the topic question", () => {
		const probing = ask(id("q"), [{ label: "A" }, { label: "B" }], [{ value: "A" }]);
		assert.deepEqual(topicQuestion([...chosen("t2"), ...probing])?.chosen, ["t2"]);
	});
	it("ignores single-select questions and questions with a non-topic value", () => {
		assert.equal(topicQuestion(ask(id("q"), OPTIONS, [{ value: "t1" }], false)), null);
		assert.equal(topicQuestion(ask(id("q"), [{ label: "x", value: "t1" }, { label: "y", value: "other" }], [{ value: "t1" }])), null);
	});
	it("an answer of only Other or a dismissal yields no choice", () => {
		assert.deepEqual(topicQuestion(ask(id("q"), OPTIONS, "none")), { offered: ["t1", "t2", "t3"], chosen: [] });
		assert.equal(topicQuestion(ask(id("q"), OPTIONS, "dismissed")), null);
	});
	it("an unanswered question is not a topic question yet", () => {
		const [call] = ask(id("q"), OPTIONS, "none");
		assert.equal(topicQuestion([call!]), null);
	});
});

describe("preparedTopics", () => {
	it("the last successful call per topicId wins; errors are ignored", () => {
		const topics = preparedTopics([...prepare(topicArgs("t1")), ...prepare(topicArgs("t1", { title: "Second" })), ...prepare(topicArgs("t1", { title: "Refused" }), false), ...prepare(topicArgs("t2"))]);
		assert.equal(topics.get("t1")?.title, "Second");
		assert.deepEqual([...topics.keys()].sort(), ["t1", "t2"]);
	});
	it("drops calls whose arguments fail the schema", () => {
		assert.equal(preparedTopics(prepare(topicArgs("bad", { topicId: "x1" }))).size, 0);
	});
});

describe("splitProblems / committedSplit / endsInCommittedSplit", () => {
	const ready = (...ids: string[]) => [...chosen(...ids), ...ids.flatMap((t) => prepare(topicArgs(t)))];
	it("passes when prepared equals chosen, including a single topic", () => {
		assert.deepEqual(splitProblems(ready("t1", "t2")), []);
		assert.deepEqual(splitProblems(ready("t3")), []);
	});
	it("refuses a missing question, a missing or extra topic, an empty choice and > 20", () => {
		assert.match(splitProblems(prepare(topicArgs("t1")))[0]!, /not answered a topic question/);
		assert.match(splitProblems([...chosen("t1", "t2"), ...prepare(topicArgs("t1"))])[0]!, /Missing prepare_topic.*t2/);
		assert.match(splitProblems([...chosen("t1"), ...prepare(topicArgs("t1")), ...prepare(topicArgs("t2"))])[0]!, /did not choose: t2/);
		assert.match(splitProblems(ask(id("q"), OPTIONS, "none"))[0]!, /chose no topic/);
		const many = Array.from({ length: MAX_TOPICS_HARD + 1 }, (_, i) => `t${i + 1}`);
		assert.match(splitProblems(ask(id("q"), many.map((value) => ({ label: value, value })), many.map((value) => ({ value }))))[0]!, /At most 20/);
	});
	it("refuses a second split; commit and tail checks follow the transcript", () => {
		const commit = { subject: "Maths", topics: [topicArgs("t1")] };
		const messages = [...ready("t1"), ...split(commit)];
		assert.deepEqual(committedSplit(messages), commit);
		assert.equal(endsInCommittedSplit(messages), true);
		assert.match(splitProblems(messages)[0]!, /already recorded/);
		assert.equal(committedSplit([...ready("t1"), ...split(commit, false)]), null);
		assert.equal(endsInCommittedSplit([...ready("t1"), ...split(commit, false)]), false);
		assert.equal(endsInCommittedSplit(ready("t1")), false);
	});
	it("a split result with a malformed commit is not committed", () => {
		const callId = id("sp");
		const messages = [assistant([{ id: callId, name: "split_into_topics", arguments: { subject: "x" } }]), result(callId, "split_into_topics", { ok: true, commit: { subject: "x", topics: [] } })];
		assert.equal(committedSplit(messages), null);
	});
});

describe("needsContinuation and sealing", () => {
	const commit = { subject: "Maths", topics: [topicArgs("t1")] };
	it("owes nothing after a successful split, still owes after a refused one", () => {
		assert.equal(needsContinuation(split(commit)), false);
		assert.equal(needsContinuation(split(commit, false)), true);
	});
	it("isSealed: dormant, or a split not retired", () => {
		assert.equal(isSealed({ messages: [], pendingStart: { topicTitle: "T", goal: "G", assessment: ASSESSMENT } }), true);
		assert.equal(isSealed({ messages: split(commit) }), true);
		assert.equal(isSealed({ messages: split(commit, false) }), false);
		assert.equal(isSealed({ messages: [] }), false);
	});
});

describe("pages", () => {
	const md = ["--- Page 2 ---\n\nBeta", "--- Page 3 ---\n\nGamma", "--- Page 6 ---\n\nZeta"].join("\n\n");
	it("indexes markers; gaps are allowed", () => {
		assert.deepEqual(pageIndex(md).map((p) => p.page), [2, 3, 6]);
		const sliced = slicePages(md, 3, 6);
		assert.equal(sliced.ok && sliced.text.includes("Beta"), false);
		assert.equal(sliced.ok && sliced.text.includes("Zeta"), true);
		assert.equal(slicePages(md, 4, 5).ok, false); // inside the document, but no page with text
		assert.equal(slicePages(md, 2, 6).ok, true);
	});
	it("rejects out of range, from > to and marker-less documents", () => {
		assert.equal(slicePages(md, 1, 3).ok, false);
		assert.equal(slicePages(md, 2, 7).ok, false);
		assert.equal(slicePages(md, 5, 3).ok, false);
		assert.equal(slicePages("plain text", 1, 1).ok, false);
	});
	it("accepts blank endpoints within physical PDF pageCount while rejecting empty-only or out-of-bounds ranges", () => {
		// Physical 8-page PDF whose text markers appear only on pages 2, 3, and 6.
		assert.equal(slicePages(md, 1, 2, 8).ok, true);
		assert.equal(slicePages(md, 6, 8, 8).ok, true);
		assert.equal(slicePages(md, 1, 8, 8).ok, true);
		assert.equal(slicePages(md, 1, 1, 8).ok, false);
		assert.equal(slicePages(md, 4, 5, 8).ok, false);
		assert.equal(slicePages(md, 7, 8, 8).ok, false);
		assert.equal(slicePages(md, 0, 2, 8).ok, false);
		assert.equal(slicePages(md, 6, 9, 8).ok, false);
		const sparseDocs: TopicDocuments = new Map([["pdf", { name: "Sparse.pdf", markdown: md, pages: 8 }]]);
		const ok = topicMaterial(topicArgs("t1", { material: [{ kind: "pages", sourceId: "pdf", fromPage: 1, toPage: 8 }] }), sparseDocs);
		assert.equal(ok.ok, true);
		if (ok.ok) assert.match(ok.text, /# Sparse\.pdf, pp\. 1\u20138/);
		assert.equal(preparedTopicProblems(topicArgs("t1", { material: [{ kind: "pages", sourceId: "pdf", fromPage: 7, toPage: 8 }] }), sparseDocs).length, 1);
		assert.equal(preparedTopicProblems(topicArgs("t1", { material: [{ kind: "pages", sourceId: "pdf", fromPage: 1, toPage: 9 }] }), sparseDocs).length, 1);
	});
	it("distinguishes physical PDF bounds from marker counts for offset/sparse MD/TXT and legacy manifests", () => {
		const offsetMd = ["--- Page 3 ---\n\nChapter 1", "--- Page 5 ---\n\nChapter 2"].join("\n\n");
		// Marker-bearing MD/TXT: pages=textPages=2, no physicalPages -> marker bounds 3..5.
		assert.equal(resolvePhysicalPageCount(offsetMd, { pages: 2, textPages: 2 }), undefined);
		assert.equal(slicePages(offsetMd, 3, 3, 2).ok, true);
		assert.equal(slicePages(offsetMd, 5, 5, 2).ok, true);
		assert.equal(slicePages(offsetMd, 3, 5, 2).ok, true);
		assert.equal(slicePages(offsetMd, 1, 2, 2).ok, false);
		assert.equal(slicePages(offsetMd, 4, 4, 2).ok, false);
		assert.equal(slicePages(offsetMd, 6, 6, 2).ok, false);
		// Incompatible explicit physicalPages falls back to marker bounds 3..5.
		assert.equal(resolvePhysicalPageCount(offsetMd, { pages: 2, textPages: 2, physicalPages: 2 }), undefined);
		// Legacy sparse PDF manifest (no physicalPages, pages strictly exceeds marker count and max marker).
		assert.equal(resolvePhysicalPageCount(md, { pages: 8, textPages: 3 }), 8);
		assert.equal(resolvePhysicalPageCount(md, { pages: 8 }), 8);
		// Explicit physicalPages for real sparse PDF stays authoritative.
		assert.equal(resolvePhysicalPageCount(md, { pages: 8, textPages: 3, physicalPages: 8 }), 8);
	});
	const docs: TopicDocuments = new Map([["pdf", { name: "Analysis.pdf", markdown: md }], ["txt", { name: "Notes.md", markdown: "# Notes\n\nbody" }]]);
	it("whole works on markdown; several documents join under headings", () => {
		const topic = topicArgs("t1", { material: [{ kind: "pages", sourceId: "pdf", fromPage: 2, toPage: 3 }, { kind: "whole", sourceId: "txt" }] });
		const out = topicMaterial(topic, docs);
		assert.equal(out.ok, true);
		if (out.ok) {
			assert.match(out.text, /^# Analysis\.pdf, pp\. 2\u20133/);
			assert.match(out.text, /# Notes\.md\n\n# Notes\n\nbody/);
			assert.doesNotMatch(out.text, /Zeta/);
		}
	});
	it("reports unknown sources and bad ranges", () => {
		assert.match(preparedTopicProblems(topicArgs("t1", { material: [{ kind: "whole", sourceId: "nope" }] }), docs)[0]!, /unknown sourceId/);
		assert.equal(preparedTopicProblems(topicArgs("t1", { material: [{ kind: "pages", sourceId: "txt", fromPage: 1, toPage: 2 }] }), docs).length, 1);
		assert.equal(topicMaterial(topicArgs("t1", { material: [{ kind: "pages", sourceId: "pdf", fromPage: 2, toPage: 9 }] }), docs).ok, false);
	});
});

describe("sanitizeTopicFields", () => {
	const base = (over: Partial<ChatRecord>): ChatRecord => ({ id: "c", title: "t", createdAt: "x", updatedAt: "x", messages: [], ...over });
	const pending = { topicTitle: "T", goal: "G", assessment: ASSESSMENT };
	it("keeps a valid dormant record untouched", () => {
		const record = base({ pendingStart: pending, studyGroup: { groupId: "g" }, replacesChatId: "setup" });
		assert.equal(sanitizeTopicFields(record).record, record);
	});
	it("keeps a dormant record without an assessment and rejects malformed assessments", () => {
		const record = base({ pendingStart: { topicTitle: "T", goal: "G" } });
		assert.equal(sanitizeTopicFields(record).record, record);
		const invalid = base({ pendingStart: { topicTitle: "T", goal: "G", assessment: null } as unknown as ChatRecord["pendingStart"] });
		assert.deepEqual(sanitizeTopicFields(invalid).dropped, ["pendingStart"]);
	});
	it("drops pendingStart on practice, with messages, or malformed", () => {
		assert.deepEqual(sanitizeTopicFields(base({ kind: "practice", pendingStart: pending })).dropped, ["pendingStart"]);
		const withMessages = base({ pendingStart: pending, messages: [topicSeedMarker("c", { topicTitle: "T", goal: "G" })] });
		assert.equal(sanitizeTopicFields(withMessages).record.pendingStart, undefined);
		const malformed = base({ pendingStart: { topicTitle: "T" } as unknown as ChatRecord["pendingStart"] });
		assert.equal(sanitizeTopicFields(malformed).record.pendingStart, undefined);
	});
	it("keeps valid originNames and records without them, drops anything but a non-empty list of names", () => {
		const doc = { sourceId: "s", name: "n", path: "p" };
		const old = base({ sourceDocuments: [doc] });
		assert.equal(sanitizeTopicFields(old).record, old);
		const named = base({ sourceDocuments: [{ ...doc, originNames: ["a.pdf"] }] });
		assert.equal(sanitizeTopicFields(named).record, named);
		for (const originNames of [[], [""], ["a.pdf", 3], "a.pdf", null]) {
			const out = sanitizeTopicFields(base({ sourceDocuments: [{ ...doc, originNames: originNames as unknown as string[] }] }));
			assert.deepEqual(out.dropped, ["originNames"]);
			assert.deepEqual(out.record.sourceDocuments, [doc]);
		}
	});
	it("drops malformed studyGroup, replacesChatId and origin, keeps the rest", () => {
		const record = base({
			studyGroup: {} as unknown as ChatRecord["studyGroup"],
			replacesChatId: 5 as unknown as string,
			sourceDocuments: [{ sourceId: "s", name: "n", path: "p", origin: [{ kind: "pages", sourceId: "s" }] as unknown as never }, { sourceId: "s2", name: "n2", path: "p2", origin: [{ kind: "whole", sourceId: "s2" }] }],
		});
		const out = sanitizeTopicFields(record);
		assert.deepEqual(out.dropped.sort(), ["origin", "replacesChatId", "studyGroup"]);
		assert.equal(out.record.sourceDocuments?.[0]?.origin, undefined);
		assert.deepEqual(out.record.sourceDocuments?.[1]?.origin, [{ kind: "whole", sourceId: "s2" }]);
		assert.equal(record.studyGroup !== undefined, true); // input not mutated
	});
});

describe("v3 core contracts", () => {
	it("counts the union of ranges per document and propagates unavailable counts", () => {
		const docs = [{ sourceId: "a", name: "a.pdf", pages: 12 }, { sourceId: "b", name: "b.pdf", pages: 4 }, { sourceId: "text", name: "text.txt", lines: 10, nonblankLines: 8 }];
		const ranges = [{ kind: "pages" as const, sourceId: "a", fromPage: 1, toPage: 5 }, { kind: "pages" as const, sourceId: "a", fromPage: 3, toPage: 8 }, { kind: "pages" as const, sourceId: "b", fromPage: 1, toPage: 2 }];
		assert.equal(materialPageCount(ranges, docs), 10);
		assert.equal(materialPageCount([...ranges, { kind: "whole", sourceId: "a" }], docs), 14);
		assert.equal(materialPageCount([...ranges, { kind: "whole", sourceId: "text" }], docs), undefined);
		assert.equal(materialPageCount([...ranges, { kind: "lines", sourceId: "text", fromLine: 1, toLine: 4 }], docs), undefined);
		assert.equal(materialPageCount([{ kind: "whole", sourceId: "missing" }], docs), undefined);
	});
	it("validates, slices, labels, and counts inclusive 1-based line ranges on unpaginated documents", () => {
		const md = ["# Intro", "", "Line three", "Line four", "", "Line six"].join("\n");
		assert.deepEqual(countLines(md), { lines: 6, nonblankLines: 4 });
		assert.deepEqual(countLines(""), { lines: 0, nonblankLines: 0 });
		assert.deepEqual(sliceLines(md, 1, 3), { ok: true, text: "# Intro\n\nLine three" });
		assert.equal(sliceLines(md, 2, 2).ok, false); // blank line only
		assert.equal(sliceLines(md, 0, 2).ok, false);
		assert.equal(sliceLines(md, 4, 2).ok, false);
		assert.equal(sliceLines(md, 1, 7).ok, false);
		assert.equal(sliceLines("--- Page 1 ---\nHello", 1, 2).ok, false);

		const docs: TopicDocuments = new Map([["notes", { name: "notes.md", markdown: md }]]);
		const lineTopic = {
			id: "t1",
			title: "Intro",
			goal: "Learn the intro",
			material: [{ kind: "lines" as const, sourceId: "notes", fromLine: 1, toLine: 4 }],
		};
		assert.deepEqual(preparedTopicProblems(lineTopic, docs), []);
		const mat = topicMaterial(lineTopic, docs);
		assert.equal(mat.ok, true);
		if (mat.ok) assert.match(mat.text, /^# notes\.md, Lines 1\u20134\n\n# Intro\n\nLine three\nLine four$/);

		const metaDocs = [{ sourceId: "notes", name: "notes.md", lines: 6, nonblankLines: 4 }, { sourceId: "pdf", name: "a.pdf", pages: 2 }];
		assert.equal(
			materialLineCount(
				[
					{ kind: "lines", sourceId: "notes", fromLine: 1, toLine: 4 },
					{ kind: "lines", sourceId: "notes", fromLine: 3, toLine: 6 },
				],
				metaDocs,
			),
			6,
		);
		assert.equal(materialLineCount([{ kind: "whole", sourceId: "notes" }], metaDocs), 6);
		assert.equal(materialLineCount([{ kind: "pages", sourceId: "pdf", fromPage: 1, toPage: 1 }], metaDocs), undefined);
	});
	it("computes equivalent pages and the 60-page split suggestion threshold", () => {
		assert.equal(NONBLANK_LINES_PER_EQUIVALENT_PAGE, 40);
		assert.equal(SPLIT_SUGGEST_EQUIVALENT_PAGES, 60);
		assert.equal(equivalentPages({ pages: 12 }), 12);
		assert.equal(equivalentPages({ nonblankLines: 80 }), 2);
		assert.equal(equivalentPages({}), undefined);
		assert.equal(shouldSuggestTopicSplit([{ pages: 60 }]), true);
		assert.equal(shouldSuggestTopicSplit([{ pages: 59 }]), false);
		assert.equal(shouldSuggestTopicSplit([{ nonblankLines: 2400 }]), true);
		assert.equal(shouldSuggestTopicSplit([{ nonblankLines: 2399 }]), false);
		assert.equal(shouldSuggestTopicSplit([{ pages: 30 }, { nonblankLines: 1200 }]), true);
		assert.equal(shouldSuggestTopicSplit([{ pages: 30 }, { nonblankLines: 1199 }]), false);
	});
	it("parses legacy and extended start events and rejects malformed options", () => {
		assert.deepEqual(parseChatInput({ type: "start-lesson" }), { type: "start-lesson" });
		assert.deepEqual(parseChatInput({ type: "start-lesson", mode: "from-zero", styleId: "style" }), { type: "start-lesson", mode: "from-zero", styleId: "style" });
		assert.deepEqual(parseChatInput({ type: "start-lesson", mode: "probe" }), { type: "start-lesson", mode: "probe" });
		for (const options of [{ mode: "bad" }, { mode: null }, { styleId: "" }, { styleId: null }]) assert.throws(() => parseChatInput({ type: "start-lesson", ...options }));
	});
});

describe("schemas and settings", () => {
	it("probe_done keeps accepting an unbounded assessment", () => {
		const long = { assessment: { strands: Array.from({ length: 20 }, () => ({ strand: "s".repeat(500), assessment: "a".repeat(5000) })), summary: "z".repeat(5000) } };
		assert.equal(Value.Check(probeDoneInputSchema, long), true);
	});
	it("maxTopics is clamped to 2..20 with default 8", () => {
		const teaching = (maxTopics: unknown) => sanitizeUserSettings({ teaching: { maxTopics } })?.teaching?.maxTopics;
		assert.equal(teaching(1), 2);
		assert.equal(teaching(99), 20);
		assert.equal(teaching(5.4), 5);
		assert.equal(teaching("5"), undefined);
		assert.equal(effectiveMaxTopics(undefined), DEFAULT_MAX_TOPICS);
		assert.equal(effectiveMaxTopics({ teaching: { maxTopics: 3 } }), 3);
	});
});

describe("topic-seed marker projections", () => {
	const seed = topicSeedMarker("chat_1", { topicTitle: "Limits", goal: "Understand epsilon-delta" });
	it("view: an app card, not the learner's bubble text", () => {
		const view = projectView([seed]);
		assert.equal(view.length, 1);
		assert.deepEqual(view[0]!.parts.map((p) => p.type), ["data-topic-seed"]);
	});
	it("export markdown and the side-chat lesson carry the topic and goal", () => {
		const md = sessionMarkdown([seed]);
		assert.match(md, /### Lesson topic/);
		assert.match(md, /Understand epsilon-delta/);
		assert.match(sideChatLessonDocument([seed]), /### Lesson topic[\s\S]*Limits[\s\S]*Understand epsilon-delta/);
	});
	it("llm projection: a user-role message with the English seed text", () => {
		const [m] = toLlmMessages([seed]);
		assert.equal(m?.role, "user");
		assert.deepEqual(m?.content, [{ type: "text", text: "Lesson topic: Limits. Goal: Understand epsilon-delta" }]);
	});
	it("branchCut refuses the synthetic seed assistant but not a later real reply", () => {
		const seedAssistant = { ...assistant([{ id: "c1", name: "probe_done", arguments: { assessment: ASSESSMENT } }]), model: SEED_PROBE_DONE_MODEL };
		const seedResult = result("c1", "probe_done", { ok: true });
		const real = assistant([]);
		const record = { messages: [seed, seedAssistant, seedResult, real] as LhMessage[] };
		assert.throws(() => branchCut(record, seedAssistant.id), ChatCutError);
		assert.equal(branchCut(record, real.id).messages.length, 4);
	});
});

describe("a successful split anywhere in the trailing tool-result batch", () => {
	const commit = { subject: "Calculus", topics: [topicArgs("t1")] };
	const batch = (other: { name: string; details: unknown; isError?: boolean }): LhMessage[] => [
		...chosen("t1"), ...prepare(topicArgs("t1")),
		assistant([{ id: "sp_b", name: "split_into_topics", arguments: { subject: "Calculus" } }, { id: "other_b", name: other.name, arguments: {} }]),
		result("sp_b", "split_into_topics", { ok: true, commit }),
		result("other_b", other.name, other.details, other.isError),
	];
	for (const [label, other] of [
		["send_to_user", { name: "send_to_user", details: null }],
		["a refused probe_done", { name: "probe_done", details: { ok: false }, isError: true }],
		["a refused second split", { name: "split_into_topics", details: { ok: false }, isError: true }],
	] as const) {
		it(`is kept next to ${label}`, () => {
			const messages = batch(other);
			assert.equal(endsInCommittedSplit(messages), true);
			assert.equal(isSealed({ messages }), true);
			assert.equal(needsContinuation(messages), false);
		});
	}
	it("is not carried past a later turn", () => {
		const messages: LhMessage[] = [...batch({ name: "send_to_user", details: null }), ...chosen("t2")];
		assert.equal(endsInCommittedSplit(messages), false);
	});
});

describe("prepare_topic after the topic question is asked again", () => {
	it("a topic dropped on the second ask no longer blocks the split", () => {
		const first = [...chosen("t1", "t2", "t3"), ...prepare(topicArgs("t1")), ...prepare(topicArgs("t2")), ...prepare(topicArgs("t3"))];
		const again = [...first, ...chosen("t1", "t2")];
		assert.equal(preparedTopics(again).size, 0);
		assert.match(splitProblems(again).join(" "), /Missing prepare_topic for chosen topics: t1, t2\..*call prepare_topic again/);
		assert.deepEqual(splitProblems([...again, ...prepare(topicArgs("t1")), ...prepare(topicArgs("t2"))]), []);
	});
	it("the same ids with new meanings require new prepare_topic calls", () => {
		const messages = [...chosen("t1", "t2", "t3"), ...["t1", "t2", "t3"].flatMap((t) => prepare(topicArgs(t))), ...chosen("t1", "t2", "t3")];
		assert.match(splitProblems(messages).join(" "), /Missing prepare_topic for chosen topics: t1, t2, t3/);
	});
});
