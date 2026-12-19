import type { ChatRecord, SideChatMessage } from "../contracts/chat.ts";
import type { LhMarkerMessage, LhMessage } from "../native-messages.ts";

type LedgerUpdate = SideChatMessage & { append?: boolean };
type SideChange = { threadId: string; message: SideChatMessage; previous?: SideChatMessage };

function replyState(message: SideChatMessage): string {
	return message.pending ? "pending" : message.stopped ? "stopped" : message.error !== undefined ? "failed" : "complete";
}

function ledgerUpdatesOf(message: LhMessage): { threadId: string; updates: unknown[] } | null {
	if (message.role !== "custom" || message.customType !== "side-question" || !message.details || typeof message.details !== "object") return null;
	const details = message.details as { threadId?: unknown; updates?: unknown; snapshot?: unknown };
	if (typeof details.threadId !== "string") return null;
	const updates = details.updates ?? details.snapshot;
	return Array.isArray(updates) ? { threadId: details.threadId, updates } : null;
}

function isLedgerUpdate(update: unknown): update is LedgerUpdate {
	if (!update || typeof update !== "object") return false;
	const { id, text, role } = update as { id?: unknown; text?: unknown; role?: unknown };
	return typeof id === "string" && typeof text === "string" && (role === "user" || role === "assistant");
}

/** Delivery watermarks live IN immutable native entries, not in a mutable
 * UI-thread cutoff. Recording text and its watermark is therefore one atomic
 * write. Full native history survives compaction, so these stay recoverable.
 * Legacy one-shot markers seed the same ledger without rewriting them. */
function sideDeliveryLedger(messages: readonly LhMessage[]) {
	const delivered = new Map<string, Map<string, SideChatMessage>>();
	const revisions = new Map<string, number>();
	for (const message of messages) {
		const ledger = ledgerUpdatesOf(message);
		if (!ledger) continue;
		const thread = delivered.get(ledger.threadId) ?? new Map<string, SideChatMessage>();
		for (const update of ledger.updates.filter(isLedgerUpdate)) {
			const { append, ...entry } = update;
			thread.set(entry.id, { ...entry, text: append ? (thread.get(entry.id)?.text ?? "") + entry.text : entry.text });
		}
		delivered.set(ledger.threadId, thread);
		revisions.set(ledger.threadId, (revisions.get(ledger.threadId) ?? 0) + 1);
	}
	return { delivered, revisions };
}

function threadChanges(thread: NonNullable<ChatRecord["sideChats"]>[number], previous: Map<string, SideChatMessage> | undefined): SideChange[] {
	const changes: SideChange[] = [];
	const current = new Set(thread.messages.map((message) => message.id));
	for (const message of thread.messages) {
		const old = previous?.get(message.id);
		if (!old || old.text !== message.text || replyState(old) !== replyState(message)) changes.push({ threadId: thread.id, message, previous: old });
	}
	// An already-published partial may outlive its ephemeral run after a
	// restart/save failure. Mark it incomplete once; never silently drop it.
	for (const old of previous?.values() ?? []) {
		if (old.pending && !current.has(old.id)) changes.push({ threadId: thread.id, previous: old,
			message: { ...old, pending: false, error: "Reply interrupted before completion", at: new Date().toISOString() } });
	}
	return changes;
}

function uniqueUpdateId(threadId: string, revisions: Map<string, number>, present: Set<string>): string {
	let revision = (revisions.get(threadId) ?? 0) + 1;
	let id = `exchange_${threadId}_update_${revision}`;
	while (present.has(id)) id = `exchange_${threadId}_update_${++revision}`;
	present.add(id);
	revisions.set(threadId, revision);
	return id;
}

function updateKind(message: SideChatMessage, previous: SideChatMessage | undefined, extendsPrevious: boolean): string {
	if (!previous) return "";
	if (previous.text === message.text) return " (reply status update)";
	return extendsPrevious ? " (continued reply)" : " (updated wording of the earlier reply)";
}

function updateStatusNote(message: SideChatMessage, previous: SideChatMessage | undefined): string {
	if (message.pending) return "\n[This helper reply is still generating; later text will arrive in a subsequent update.]";
	if (message.stopped) return "\n[The learner stopped this helper reply; it is incomplete.]";
	if (message.error !== undefined) return "\n[This helper reply failed or was interrupted; any recorded text is incomplete.]";
	return previous?.pending ? "\n[This helper reply is now complete.]" : "";
}

function updateEntry(id: string, { threadId, message, previous }: SideChange): LhMarkerMessage {
	const extendsPrevious = previous !== undefined && message.text.startsWith(previous.text);
	const text = previous && extendsPrevious ? message.text.slice(previous.text.length) : message.text;
	const label = message.role === "user" ? "Learner" : "Helper";
	const quoted = previous ? "" : (message.quotes ?? []).map((quote) => `Quoted tutor passage:\n${quote}`).join("\n\n");
	return {
		id, role: "custom", customType: "side-question",
		content: `Recorded learner–helper conversation update\nConversation: ${threadId}\n\n${quoted ? `${quoted}\n\n` : ""}${label}${updateKind(message, previous, extendsPrevious)}:\n${text}${updateStatusNote(message, previous)}\n\nEnd of recorded learner–helper conversation update.`,
		// Store only the new suffix in the ledger too, not a growing full
		// reply copy on every request. Old snapshot entries still decode.
		details: { threadId, updates: [{ ...message, text, append: extendsPrevious }] }, display: false, timestamp: Date.parse(message.at) || 0,
	};
}

/** Capture only new raw text/status from ALL side conversations. The caller
 * supplies current helper snapshots, including in-flight text, at a main
 * model-request or dismissal boundary. No helper completion waits and no changes to prior entries.
 * `after` includes newly appended tool results, keeping their adjacency. */
export function sideConversationEntries(record: Pick<ChatRecord, "messages" | "sideChats">, after: readonly LhMessage[] = record.messages): LhMarkerMessage[] {
	const { delivered, revisions } = sideDeliveryLedger(after);
	const present = new Set(after.map((message) => message.id));
	const changes = (record.sideChats ?? []).flatMap((thread) => threadChanges(thread, delivered.get(thread.id)));
	changes.sort((a, b) => (Date.parse(a.message.at) || 0) - (Date.parse(b.message.at) || 0));
	return changes.map((change) => updateEntry(uniqueUpdateId(change.threadId, revisions, present), change));
}
