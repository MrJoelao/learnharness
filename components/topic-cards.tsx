"use client";

import { BookOpenIcon, CheckIcon } from "lucide-react";
import { BrailleSpinner } from "@/components/braille-spinner";
import { parsePrepareTopicInput, type LhViewMessage, type LhViewPart, type MaterialRange, type SourceDocumentRef, type SplitDraftDocument } from "@/src/core";

/** The page or inclusive line ranges of a topic's material, "pp. 12–40" / "Lines 1–80". */
export function pagesLabel(material: readonly MaterialRange[]): string {
	return material.flatMap((range) => {
		if (range.kind === "pages") return [`pp. ${range.fromPage}\u2013${range.toPage}`];
		if (range.kind === "lines") return [`Lines ${range.fromLine}\u2013${range.toLine}`];
		return [];
	}).join(", ");
}

/** Human-readable range summary for a topic draft row against the draft's documents. */
export function materialRangeLabel(material: readonly MaterialRange[], docs: readonly SplitDraftDocument[]): string {
	const parts: string[] = [];
	for (const range of material) {
		if (range.kind === "pages") {
			parts.push(`pp. ${range.fromPage}\u2013${range.toPage}`);
		} else if (range.kind === "lines") {
			parts.push(`Lines ${range.fromLine}\u2013${range.toLine}`);
		} else {
			const doc = docs.find((entry) => entry.sourceId === range.sourceId);
			if (doc?.pages !== undefined) parts.push(`${doc.pages} ${doc.pages === 1 ? "page" : "pages"}`);
			else if (doc?.lines !== undefined) parts.push(`${doc.lines} ${doc.lines === 1 ? "line" : "lines"}`);
			else parts.push("Whole doc");
		}
	}
	return parts.join(", ");
}

/** What the learner reads for a source: a topic slice goes by the documents it was cut from.
 *  `detail` is what follows the name and must never be truncated away. */
export function sourceLabel({ name, origin, originNames }: SourceDocumentRef): { name: string; detail: string } {
	if (originNames && originNames.length > 1) return { name: originNames[0]!, detail: `+ ${originNames.length - 1} more` };
	const pages = pagesLabel(origin ?? []);
	return { name: originNames?.[0] ?? name, detail: pages && `· ${pages}` };
}

/** A tool result that succeeded: the topic tools answer `{ok:false,error}` for a refusal. */
function succeeded(part: LhViewPart): boolean {
	const output = part.output;
	return part.state === "output-available" && typeof output === "object" && output !== null && "ok" in output && output.ok === true;
}

/** Distinct topics the chat has successfully prepared (a retry replaces its earlier call). */
export function countPreparedTopics(messages: readonly LhViewMessage[]): number {
	const ids = new Set<string>();
	for (const message of messages) {
		for (const part of message.parts) {
			if (part.type !== "tool-prepare_topic" || !succeeded(part)) continue;
			const topic = parsePrepareTopicInput(part.input);
			if (topic) ids.add(topic.topicId);
		}
	}
	return ids.size;
}

/** The quiet line of a refused call the model retries (same voice as any tool retry). */
function Retrying() {
	return <div data-testid="tool-retry" className="flex items-center justify-center py-1 text-xs text-muted-foreground">Retrying…</div>;
}

function refused(part: LhViewPart): boolean {
	return part.state === "output-available" && !succeeded(part);
}

export function PrepareTopicCard({ part }: { part: LhViewPart }) {
	if (refused(part)) return <Retrying />;
	const topic = succeeded(part) ? parsePrepareTopicInput(part.input) : undefined;
	if (!topic) return null;
	const pages = pagesLabel(topic.material);
	return (
		<div data-testid="prepare-topic-card" className="flex items-start gap-2 rounded-xl border lh-surface-subtle px-3 py-2 text-sm">
			<CheckIcon aria-hidden="true" className="size-3.5 shrink-0 translate-y-[3px] text-success" />
			<span className="min-w-0 break-words">Topic ready: {topic.title}</span>
			{pages && <span className="ml-auto shrink-0 pt-0.5 text-xs tabular-nums text-muted-foreground">{pages}</span>}
		</div>
	);
}

export function SplitTopicsCard({ part, prepared }: { part: LhViewPart; prepared: number }) {
	if (refused(part)) return <Retrying />;
	const done = succeeded(part);
	const running = part.state === "input-streaming" || part.state === "input-available";
	if (!done && !(running && prepared > 0)) return null;
	return (
		<div data-testid="split-topics-card" role="status" className="flex items-center gap-2 rounded-xl border lh-surface-subtle px-3 py-2 text-sm">
			{done ? <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-success" /> : <BrailleSpinner />}
			<span>{done ? "Topics created" : `Creating ${prepared} topic ${prepared === 1 ? "chat" : "chats"}…`}</span>
		</div>
	);
}

/** The topic-seed marker: what a started topic chat is about. */
export function TopicSeedCard({ data }: { data: unknown }) {
	const { topicTitle, goal } = (typeof data === "object" && data !== null ? data : {}) as { topicTitle?: unknown; goal?: unknown };
	if (typeof topicTitle !== "string" || typeof goal !== "string") return null;
	return (
		<div data-testid="topic-seed-card" className="rounded-xl border lh-surface-subtle p-3">
			<div className="mb-1 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
				<BookOpenIcon aria-hidden="true" className="size-3.5 text-primary" />
				Lesson topic
			</div>
			<p className="break-words text-sm font-medium">{topicTitle}</p>
			<p className="mt-0.5 break-words text-sm text-muted-foreground">Goal: {goal}</p>
		</div>
	);
}
