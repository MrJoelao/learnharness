import type { ChatRecord } from "../../../core/contracts.ts";
import type { DerivedGraph } from "../../../core/graph.ts";
import { messageViewLines } from "../../../core/coverage.ts";
import { failedOutputCallIds, type LhMessage } from "../../../core/native-messages.ts";

/** The whole-record view (used by callers that render a full session;
 *  the pipeline itself batches). TEACHER PROSE ONLY (owner, 2026-09-28),
 *  passages labeled with their message ids (2026-10-13).
 */
export function transcriptView(record: ChatRecord): string {
	return proseView(record.messages, record.title);
}

/** The extraction view under the teacher-prose ruling (owner, 2026-09-28):
 *  ONLY learner-facing teacher prose (text or send_to_user) — no learner
 *  messages, thinking, other tool calls/results, or quiz blocks — labeled with
 *  its ACTUAL message id (owner, 2026-10-13): the view lines ARE
 *  core/coverage.ts messageViewLines ("TEACHER [id] text"), the exact
 *  lines the coverage fingerprints hash, so the extractor can anchor
 *  every proposition to the passage it came from (the session submit's
 *  required messageId). The shared markdown engine stays reserved for the
 *  future user-facing export. */
export function proseView(
	messages: ReadonlyArray<LhMessage>,
	title?: string,
	failedOutputCalls: ReadonlySet<string> = failedOutputCallIds(messages),
): string {
	const lines = messages.flatMap((message) => messageViewLines(message, message.id, failedOutputCalls));
	const head = title && title.length > 0 ? `# ${title}\n\n` : "";
	return head + lines.join("\n\n");
}

/** The ids of the batch's messages that carry teacher prose — the only
 *  accepted session anchors. */
export function proseMessageIds(messages: ReadonlyArray<LhMessage>, failedOutputCalls: ReadonlySet<string>): Set<string> {
	return new Set(messages.filter((m) => messageViewLines(m, m.id, failedOutputCalls).length > 0).map((m) => m.id));
}

// ── the same-source digest (owner, 2026-09-30 evening) ──
//
// Serialized digest-aware extraction REPLACED the spine stage. Pure string
// fold over the derived graph; "" when the source owns nothing yet (the
// first stretch runs bare). Ids ride VERBATIM — that is what the extractor
// references in its chains (the merger's mixed-namespace resolution passes
// them through).
export function sourceDigest(graph: DerivedGraph, sourceId: string): string {
	const nameOf = new Map(graph.nodes.map((n) => [n.id, n.name]));
	const ours = graph.nodes.filter((n) => n.provenance.some((pt) => pt.chatId === sourceId));
	const ourChains = graph.chains.filter((c) => c.provenance.some((pt) => pt.chatId === sourceId));
	if (ours.length === 0 && ourChains.length === 0) return "";
	const lines: string[] = [];
	lines.push("THE GRAPH SO FAR — everything already extracted from this source (reference these ids verbatim):");
	for (const n of ours) lines.push(`  ${n.id} | ${n.name} | ${n.statement.replace(/\s+/g, " ")}`);
	if (ourChains.length > 0) {
		lines.push("DERIVATIONS ALREADY RECORDED (build on these; do not re-derive them):");
		for (const c of ourChains) {
			const names = c.premises.map((p) => nameOf.get(p) ?? p).join(" ∧ ");
			lines.push(`  [${c.premises.join(" + ")} ⇒ ${c.conclusion}]  ${names} ⇒ ${nameOf.get(c.conclusion) ?? c.conclusion}`);
		}
	}
	return lines.join("\n");
}

export interface NotesPart {
	i: number;
	n: number;
}

/** The raw source view the notes stages see: the file path + the text
 *  VERBATIM. No message ids — provenance is the file itself. */
export function notesView(input: { filePath: string; text: string; part?: NotesPart }): string {
	const part = input.part && input.part.n > 1 ? ` (part ${input.part.i}/${input.part.n})` : "";
	return `SOURCE (the author's personal notes): ${input.filePath}${part}\n\n${input.text}`;
}

/** Chunk the notes text under the same budget the chat path uses
 * (owner, 2026-09-28: the whole-file-in-one-call design collapsed a
 * weak model — 26 propositions, structure bleed mid-emission).
 * Greedy by line, chars/4 like every other estimate in the app; a
 * single over-budget line rides alone (never split a line). */
export function chunkNotes(text: string, budget: number): string[] {
	if (text.trim().length === 0) return [];
	const out: string[] = [];
	let current = "";
	for (const line of text.split("\n")) {
		const candidate = current.length === 0 ? line : current + "\n" + line;
		if (current.length > 0 && Math.ceil(candidate.length / 4) > budget) {
			out.push(current);
			current = line;
		} else {
			current = candidate;
		}
	}
	if (current.trim().length > 0) out.push(current);
	return out;
}
