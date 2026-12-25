import { provisionalTranscriptSource, transcriptViewSource, writeAheadDismissalConcludeIndex, type LhMessage, type LhViewMessage, type LhViewPart } from "@/src/core";

let viewGeneration = 0;

// React mount continuity is not plugin entry identity. A canonical entry
// still gets its own source ID and cannot inherit an old action target.
const adoptedAssistantMounts = new WeakMap<LhMessage, number>();

function assistantMount(message: LhMessage, saved: boolean) {
	if (message.role === "assistant") return saved ? adoptedAssistantMounts.get(message) : provisionalTranscriptSource(message);
}

const jsonFingerprints = new WeakMap<object, string>();

function jsonFingerprint(value: unknown): string | undefined {
	if (value !== null && typeof value === "object" && Object.isFrozen(value)) {
		const cached = jsonFingerprints.get(value);
		if (cached !== undefined) return cached;
		const encoded = JSON.stringify(value);
		if (encoded !== undefined) jsonFingerprints.set(value, encoded);
		return encoded;
	}
	return JSON.stringify(value);
}

// Use the exact persisted JSON shape as evidence. Equivalent shapes with
// different field order can remount; an uncertain match must not reuse a key.
function sameJson(left: unknown, right: unknown): boolean {
	if (left === right) return true;
	try {
		const encoded = jsonFingerprint(left);
		return encoded !== undefined && encoded === jsonFingerprint(right);
	} catch {
		return false;
	}
}

/** A mid-turn refresh cannot rewrite the prefix used as settlement evidence. */
export function hasUnchangedTranscriptPrefix(previous: readonly LhMessage[], record: readonly LhMessage[]): boolean {
	return previous.length <= record.length && previous.every((message, index) => sameJson(message, record[index]));
}

/** Carry a live assistant's React ownership onto its saved copy only when
 * the record is a proven append and the unique, completed assistant suffix
 * matches in order. Later snapshots keep a mount only for the unchanged
 * source message under its unique saved ID. */
export function keepAssistantTranscriptMounts(previous: readonly LhMessage[], record: readonly LhMessage[], completed: readonly LhMessage[] = []) {
	if (!completed.length && !previous.some(message => adoptedAssistantMounts.has(message))) return;
	const unique = (messages: readonly LhMessage[]) => {
		const byId = new Map<string, LhMessage | undefined>();
		for (const message of messages) if (message.id) byId.set(message.id, byId.has(message.id) ? undefined : message);
		return byId;
	};
	const before = unique(previous), after = unique(record);
	for (const [id, source] of before) {
		const saved = after.get(id);
		if (!source || saved?.role !== "assistant") continue;
		const mount = adoptedAssistantMounts.get(source);
		if (mount !== undefined && sameJson(source, saved)) adoptedAssistantMounts.set(saved, mount);
	}
	if (!completed.length) return;
	const completedById = unique(completed);
	if (completed.some(message => completedById.get(message.id) !== message)) return;
	if (!previous.every((message, index) => {
		const saved = record[index];
		return saved && before.get(message.id) === message && after.get(message.id) === saved && sameJson(message, saved);
	})) return;
	// The host's proven write-ahead dismissal is not a streamed model step.
	const writeAheadConclude = writeAheadDismissalConcludeIndex(record, previous.length);
	const saved = record.slice(previous.length).filter((_, index) => previous.length + index !== writeAheadConclude).filter(message => message.role === "assistant");
	if (saved.length !== completed.length || !saved.every((message, i) => {
		const live = completed[i]!;
		return !before.has(message.id) && after.get(message.id) === message && live.role === "assistant"
			&& live.timestamp === message.timestamp && live.provider === message.provider && live.model === message.model
			&& live.api === message.api && live.stopReason === message.stopReason
			&& sameJson(live.content, message.content);
	})) return;
	for (const [i, message] of saved.entries()) adoptedAssistantMounts.set(message, provisionalTranscriptSource(completed[i]!));
}

/** Built once per canonical base, not once per stream update or button. A
 * stable history ID addresses a native occurrence, never an assistant group,
 * provider call ID, rendered ordinal, or content fingerprint. */
export function transcriptEntryIdentity(canonical: readonly LhMessage[]) {
	const unique = new Map<string, boolean>();
	for (const { id } of canonical) if (id) unique.set(id, !unique.has(id));
	const generation = ++viewGeneration;
	return {
		entry(view: LhViewMessage | LhViewPart, facet: string): string | undefined {
			const source = transcriptViewSource(view);
			if (!source) return;
			const { message, messageIndex, contentIndex, variant } = source;
			const facets = variant ? [facet, variant] : [facet];
			if (canonical[messageIndex] === message) {
				return unique.get(message.id) === true
					? JSON.stringify(["entry", message.id, contentIndex ?? null, ...facets])
					: JSON.stringify(["legacy", generation, messageIndex, contentIndex ?? null, ...facets]);
			}
			return JSON.stringify(["view", provisionalTranscriptSource(message), messageIndex, contentIndex ?? null, ...facets]);
		},
		group(view: LhViewMessage, index: number): string {
			const source = transcriptViewSource(view);
			const inRecord = !!source && canonical[source.messageIndex] === source.message;
			// A synthetic cut can point at an assistant without owning its mount.
			const mount = view.role === "assistant" && source ? assistantMount(source.message, inRecord) : undefined;
			if (mount !== undefined) return JSON.stringify(["assistant-group", mount]);
			const saved = inRecord && unique.get(source.message.id) === true;
			return JSON.stringify(["group", view.id, saved ? null : source?.messageIndex ?? index]);
		},
		part(view: LhViewPart): string | undefined {
			const source = transcriptViewSource(view);
			if (!source) return;
			const { message, messageIndex, contentIndex, variant } = source;
			const facets = variant ? [variant] : [];
			const inRecord = canonical[messageIndex] === message;
			const mount = assistantMount(message, inRecord);
			if (mount !== undefined) return JSON.stringify(["assistant-part", mount, contentIndex ?? null, ...facets]);
			const saved = inRecord && unique.get(message.id) === true;
			return JSON.stringify([message.id, saved ? null : messageIndex, contentIndex ?? null, ...facets]);
		},
	};
}
