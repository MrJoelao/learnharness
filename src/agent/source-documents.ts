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
import * as fs from "node:fs";
import type { SourceDocumentRef } from "../core/contracts.ts";

const OUTLINE_MAX_CHARS = 8_000;
const SHORT_DOC_CHARS = 3_000;
const PAGE_MARKER_RE = /^---\s*Page\s+(\d+)\s*---$/i;
const HEADING_RE = /^(#{1,3})\s+(.+)$/;

function compactLine(line: string, max = 100): string {
	const trimmed = line.replace(/\s+/g, " ").trim();
	return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

/** Deterministic local outline of a staged document (0 LLM tokens).
 *  Gives the prober page numbers, headings and line offsets so it can
 *  propose topics and read selectively instead of loading whole books. */
export function buildDocumentOutline(filePath: string): string | null {
	let text: string;
	try {
		text = fs.readFileSync(filePath, "utf-8");
	} catch {
		return null;
	}
	const lines = text.split("\n");
	const totalLines = lines.length;
	if (text.length <= SHORT_DOC_CHARS) {
		return `Short document (${totalLines} lines, ${text.length} chars) — can be read in one \`read\` call.`;
	}
	const entries: string[] = [];
	let currentPage: { page: number; line: number; preview: string[] } | null = null;
	const pages: Array<{ page: number; line: number; preview: string[] }> = [];
	const headings: string[] = [];

	for (let i = 0; i < lines.length; i++) {
		const raw = lines[i]!;
		const pageMatch = PAGE_MARKER_RE.exec(raw.trim());
		if (pageMatch) {
			if (currentPage) pages.push(currentPage);
			currentPage = { page: Number(pageMatch[1]), line: i + 1, preview: [] };
			continue;
		}
		const trimmed = raw.trim();
		if (!trimmed) continue;
		const headingMatch = HEADING_RE.exec(trimmed);
		if (headingMatch) {
			headings.push(`L${i + 1}: ${headingMatch[1]} ${compactLine(headingMatch[2]!, 90)}`);
		}
		if (currentPage && currentPage.preview.length < 2) {
			currentPage.preview.push(compactLine(trimmed, 90));
		}
	}
	if (currentPage) pages.push(currentPage);

	if (pages.length > 0) {
		entries.push(`Paged document (${pages.length} pages, ${totalLines} lines):`);
		for (const p of pages) {
			const snippet = p.preview.length ? ` — ${p.preview.join(" | ")}` : "";
			entries.push(`- Page ${p.page} (L${p.line})${snippet}`);
		}
	} else if (headings.length > 0) {
		entries.push(`Markdown/text document (${totalLines} lines, ${text.length} chars) — headings:`);
		for (const h of headings) entries.push(`- ${h}`);
	} else {
		entries.push(`Plain text document (${totalLines} lines, ${text.length} chars) — sampled lines:`);
		const step = Math.max(1, Math.floor(totalLines / 20));
		for (let i = 0; i < totalLines; i += step) {
			const sample = compactLine(lines[i]!, 100);
			if (sample) entries.push(`- L${i + 1}: ${sample}`);
		}
	}

	const joined = entries.join("\n");
	if (joined.length <= OUTLINE_MAX_CHARS) return joined;
	return `${joined.slice(0, OUTLINE_MAX_CHARS)}\n… [outline truncated; use \`read\` with \`offset\`/\`limit\` for details]`;
}

/** Prober only: how to split broad material into one chat per topic. */
function splittingSection(documents: readonly SourceDocumentRef[], maxTopics: number): string {
	return [
		"### Splitting broad material",
		"",
		"Use the document outline (and targeted `read` calls only where needed) to judge whether the documents cover several dense macro topics, each worth a lesson of its own. If it is really one topic, say nothing about splitting and probe as usual.",
		"",
		`1. **Offer the split.** Group the material into at most ${maxTopics} topics and ask ONE \`ask_user_question\` with \`multiSelect: true\`: one option per topic, \`value\` set to \`t1\`, \`t2\`, ... in study order (what others depend on first). Say that each chosen topic gets its own chat and that chats the learner has not started cost nothing.`,
		"2. If the learner chooses nothing or declines, continue with normal probing and do not propose the split again.",
		"3. **After the learner answers the topic question, probe the chosen topics only when needed, then finish the split immediately.** Do not describe the plan or begin the lesson before `split_into_topics` succeeds.",
		"No assistant text may appear between the learner's topic answer and a successful split.",
		'4. Call `split_into_topics` with the `subject` name and the `topics` array directly in ONE call (or call `prepare_topic` per chosen topic before `split_into_topics`). Each topic needs `topicId` (matching its option value), `title`, `goal`, `material` (`{ "kind": "pages", "sourceId": ..., "fromPage": ..., "toPage": ... }` using `--- Page N ---` numbers, or `{ "kind": "whole", "sourceId": ... }`), and `assessment`. Do not call `probe_done` for a split session.',
		"If you ask the topic question again, earlier `prepare_topic` calls no longer count.",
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
	const outlines = kind === "prober"
		? documents.map((doc) => {
			const outline = buildDocumentOutline(doc.path);
			return outline ? `#### Outline: ${doc.name} (\`${doc.sourceId}\`)\n${outline}` : null;
		}).filter((s): s is string => s !== null)
		: [];
	const readGuidance = kind === "prober"
		? "- **Start from the document outline below — do NOT read large files front-to-back.** When the outline already shows the topics and page ranges, propose the split directly without calling `read`. Use `read` with `offset`/`limit` only on specific pages/lines when you need detail (or for short documents)."
		: "- **Read the material before anything else.** Use the `read` tool on each path above (continue with `offset` until you have the whole document) BEFORE planning or teaching. The document's content — its topics, its structure, its depth — defines what this lesson covers.";
	const proberOutlineBlock = kind === "prober" && outlines.length
		? ["### Document outlines", "", ...outlines]
		: [];
	return [
		"## Session source documents",
		"",
		"This session was created from documents the learner chose. They are the curriculum:",
		"",
		...lines,
		"",
		readGuidance,
		"- Their goal text is a lens, not the syllabus: use it to judge emphasis and depth, never to import outside material they did not attach.",
		"- **Probe their understanding of the document's topics**, exactly as the probe doctrine demands: strands come from the document, and the map locates their edge within them.",
		"- **Plan and teach through the document's content** in the document's own order when it has one, adapting pace and depth to what probing revealed.",
		"- Stay honest to the text: teach what the document says, and say so plainly when their questions reach beyond it.",
		...(proberOutlineBlock.length ? ["", ...proberOutlineBlock] : []),
		...(kind === "prober" ? ["", splittingSection(documents, maxTopics)] : []),
	].join("\n");
}
