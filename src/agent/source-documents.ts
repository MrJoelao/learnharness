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
export const TOTAL_OUTLINE_BUDGET_CHARS = 24_000;
const SHORT_DOC_CHARS = 3_000;
const PAGE_MARKER_RE = /^---\s*Page\s+(\d+)\s*---$/i;
const HEADING_RE = /^(#{1,3})\s+(.+)$/;

/** Split a total outline character budget fairly across `count` documents so
 *  earlier large PDFs cannot starve later files while respecting `totalChars`. */
export function allocateOutlineBudgets(count: number, totalChars = TOTAL_OUTLINE_BUDGET_CHARS): number[] {
	if (count <= 0) return [];
	const budget = Math.max(0, Math.floor(totalChars));
	const share = Math.floor(budget / count);
	return Array.from({ length: count }, () => share);
}

function compactLine(line: string, max = 100): string {
	const trimmed = line.replace(/\s+/g, " ").trim();
	return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

/** Deterministic local outline of a staged document (0 LLM tokens).
 *  Gives the prober/planner page numbers, headings and 1-based line offsets so
 *  it can propose topics and read selectively instead of loading whole books. */
export function buildDocumentOutline(filePath: string, maxChars = OUTLINE_MAX_CHARS): string | null {
	let text: string;
	try {
		text = fs.readFileSync(filePath, "utf-8");
	} catch {
		return null;
	}
	return buildDocumentOutlineFromText(text, maxChars);
}

export function buildDocumentOutlineFromText(text: string, maxChars = OUTLINE_MAX_CHARS): string {
	const lines = text.split("\n");
	const totalLines = lines.length;
	if (text.length <= SHORT_DOC_CHARS && !lines.some((line) => PAGE_MARKER_RE.test(line.trim()))) {
		return `Short unpaginated document (Lines 1\u2013${totalLines}, ${text.length} chars) — can be read in one \`read\` call.`;
	}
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
	if (joined.length <= maxChars) return joined;
	const slice = joined.slice(0, maxChars);
	const cut = slice.lastIndexOf("\n");
	const body = cut > maxChars * 0.5 ? slice.slice(0, cut) : slice;
	return `${body}\n… [outline truncated; use \`read\` with \`offset\`/\`limit\` for details]`;
}

/** The segment text for one session's documents; null when there are none
 * (the ordinary goal-described session — nothing is appended). */
export function sourceDocumentsSegment(
	documents: readonly SourceDocumentRef[] | undefined,
	{ kind, courseScoped }: { kind: "prober" | "teacher" | "practice"; maxTopics?: number; courseScoped?: boolean },
): string | null {
	if (!documents || documents.length === 0) return null;
	const lines = documents.map((doc) => `- ${doc.name} — read it at \`${doc.path}\``);
	const outlines = kind === "prober"
		? documents.map((doc) => {
			const outline = buildDocumentOutline(doc.path);
			return outline ? `#### Outline: ${doc.name} (\`${doc.sourceId}\`)\n${outline}` : null;
		}).filter((s): s is string => s !== null)
		: [];
	if (courseScoped) {
		return [
			"## Session source documents",
			"Read the assigned material only as needed for this course lesson. Probe, plan, and teach within the current lesson title and goal.",
			...lines,
			...outlines,
		].join("\n");
	}
	const readGuidance = kind === "prober"
		? "- **Start from the document outline below — do NOT read large files front-to-back.** Use `read` with `offset`/`limit` only on specific pages/lines when you need detail (or for short documents)."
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
	].join("\n");
}
