/**
 * Leaf helpers of the native record: tail-marker predicates, tool-result
 * id scans and the native content builders. They depend on nothing else in
 * the native-messages family, so every scan module can import them freely.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent, ToolResultMessage } from "@earendil-works/pi-ai";
import type { PluginSubmissionImages } from "../plugin-submissions.ts";
import type { LhMarkerMessage, LhMessage } from "../native-messages.ts";

/** Side-question markers (#16) never change what the record's tail
 *  means: a closed side thread leaves a dismissal pause, a Retry, a
 *  recovery, or an owed continuation exactly as it found them. */
export function isSideQuestionMarker(m: LhMessage | AgentMessage | undefined): boolean {
	if ((m as { role?: string } | undefined)?.role !== "custom") return false;
	const type = (m as LhMarkerMessage).customType;
	return type === "side-question" || type === "side-question-told";
}

/** Neutral record markers that never terminate or break a trailing tool-result
 *  batch: closed side threads, compaction dividers (which land between a posed
 *  question and its answer, or after a turn settles — #518), and UI-only plan
 *  blocks (which land after plan_init in a mixed plan_init + quiz batch). */
export function isNeutralTailMarker(m: LhMessage | AgentMessage | undefined): boolean {
	if ((m as { role?: string } | undefined)?.role !== "custom") return false;
	const type = (m as LhMarkerMessage).customType;
	return type === "side-question" || type === "side-question-told" || type === "compaction" || type === "plan-block";
}

/** Where the trailing results batch starts (contiguous modulo neutral record
 *  markers); undefined when the record does not end on a tool result. */
export function trailingToolResultStart(messages: readonly LhMessage[]): number | undefined {
	if (messages.at(-1)?.role !== "toolResult") return undefined;
	let start = messages.length - 1;
	while (start > 0 && (messages[start - 1]?.role === "toolResult" || isNeutralTailMarker(messages[start - 1]))) {
		start--;
	}
	return start;
}

export function tailIgnoringNeutralMarkers<T>(messages: readonly T[]): readonly T[] {
	let end = messages.length;
	while (end > 0 && isNeutralTailMarker(messages[end - 1] as never)) end--;
	return end === messages.length ? messages : messages.slice(0, end);
}

/** The ids of every toolResult in the tail (for the dangling-call scan). */
export function resultIdsFrom(messages: readonly AgentMessage[]): Set<string> {
	const ids = new Set<string>();
	for (const m of messages) {
		if ((m as { role?: string }).role === "toolResult") {
			ids.add((m as ToolResultMessage).toolCallId);
		}
	}
	return ids;
}

/** The ids of tool calls whose results are CLEAN (not errored) — the only
 *  calls that ever happened, per the honest-activation ruling. */
export function cleanToolCallIds(messages: readonly LhMessage[]): Set<string> {
	const ids = new Set<string>();
	for (const m of messages) {
		if ((m as { role?: string }).role !== "toolResult") continue;
		const result = m as ToolResultMessage;
		if (!result.isError) ids.add(result.toolCallId);
	}
	return ids;
}

/** Keep legacy text-only storage unchanged; explicit images become native blocks. */
export function nativeInlineImageContent(text: string, images?: readonly ImageContent[]): string | (TextContent | ImageContent)[] {
	return images?.length ? [...(text ? [{ type: "text" as const, text }] : []), ...images.map(image => ({ ...image }))] : text;
}

/** Compact answer text is the sole text authority; labels identify image channels. */
export function nativeAnswerContent(answerText: string, images?: PluginSubmissionImages): ToolResultMessage["content"] {
	const content: ToolResultMessage["content"] = [{ type: "text", text: answerText }];
	for (const [channel, label] of [["answer", "Answer images"], ["thinking", "Question thinking images"], ["readingThinking", "Reading thinking images"]] as const) {
		if (!images?.[channel]?.length) continue;
		content.push({ type: "text", text: `${label}:` }, ...images[channel]!.map(image => ({ ...image })));
	}
	return content;
}
