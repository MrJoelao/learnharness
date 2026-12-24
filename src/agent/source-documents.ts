/**
 * The document-sourced session's prompt segment (issue #175): when a
 * ChatRecord carries sourceDocuments, the prober and the teacher get this
 * segment APPENDED to their composed instructions — the same trailing
 * position and `---` join the narration rule uses (teacher-agent.ts
 * baseAgentOptions), keeping the static doctrine prefix byte-stable for
 * provider caching. It is per-session state, so it cannot be a static
 * prompts/ fragment (those compose identically for every session; the
 * override machinery does not apply to it).
 *
 * The segment states the contract the issue asks for: the documents — not
 * the goal text — define the curriculum. The agent reads the staged
 * material itself (the read tool; the path is agent-readable by design),
 * probes what the learner already understands OF THE DOCUMENT'S topics,
 * and plans/teaches through the document's content.
 */
import type { SourceDocumentRef } from "../core/contracts.ts";

/** Prober only: how to split broad material into one chat per topic. */
function splittingSection(documents: readonly SourceDocumentRef[], maxTopics: number): string {
	return [
		"### Splitting broad material",
		"",
		"After reading, judge whether the documents cover several dense macro topics, each worth a lesson of its own. If it is really one topic, say nothing about splitting and probe as usual.",
		"",
		`1. **Offer the split.** Group the material into at most ${maxTopics} topics and ask ONE \`ask_user_question\` with \`multiSelect: true\`: one option per topic, \`value\` set to \`t1\`, \`t2\`, ... in study order (what others depend on first). Say that each chosen topic gets its own chat and that chats the learner has not started cost nothing.`,
		"2. If the learner chooses nothing or declines, continue with normal probing and do not propose the split again.",
		"3. **After the learner answers the topic question, probe the chosen topics only when needed, then finish the split immediately.** Do not describe the plan or begin the lesson before `split_into_topics` succeeds.",
		"No assistant text may appear between the learner's topic answer and a successful split.",
		'4. Call `prepare_topic` once per chosen topic, with `topicId` equal to its option value. `material` points into the documents: `{ "kind": "pages", "sourceId": ..., "fromPage": ..., "toPage": ... }` using the numbers of the `--- Page N ---` markers, or `{ "kind": "whole", "sourceId": ... }` for a document without markers.',
		"If you ask the topic question again, earlier `prepare_topic` calls no longer count: call it again for every chosen topic.",
		"5. Call `split_into_topics` with the name of the subject. Do not call `probe_done` for a split session.",
		"",
		'**Starting from zero:** if the learner says they know nothing (about the subject or about one topic), ask no questions about it and give it a single strand, "Foundations", assessed as "No prior knowledge, start from the basics".',
		"",
		"Source ids:",
		"",
		...documents.map((doc) => `- \`${doc.sourceId}\` is ${doc.name}`),
	].join("\n");
}

/** The segment text for one session's documents; null when there are none
 * (the ordinary goal-described session — nothing is appended). */
export function sourceDocumentsSegment(
	documents: readonly SourceDocumentRef[] | undefined,
	{ kind, maxTopics }: { kind: "prober" | "teacher" | "practice"; maxTopics: number },
): string | null {
	if (!documents || documents.length === 0) return null;
	const lines = documents.map((doc) => `- ${doc.name} — read it at \`${doc.path}\``);
	return [
		"## Session source documents",
		"",
		"This session was created from documents the learner chose. They are the curriculum:",
		"",
		...lines,
		"",
		"- **Read the material before anything else.** Use the `read` tool on each path above (continue with `offset` until you have the whole document) BEFORE probing or planning. The document's content — its topics, its structure, its depth — defines what this lesson covers.",
		"- Their goal text is a lens, not the syllabus: use it to judge emphasis and depth, never to import outside material they did not attach.",
		"- **Probe their understanding of the document's topics**, exactly as the probe doctrine demands: strands come from the document, and the map locates their edge within them.",
		"- **Plan and teach through the document's content** in the document's own order when it has one, adapting pace and depth to what probing revealed.",
		"- Stay honest to the text: teach what the document says, and say so plainly when their questions reach beyond it.",
		...(kind === "prober" ? ["", splittingSection(documents, maxTopics)] : []),
	].join("\n");
}
