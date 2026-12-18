import type { SideChatAnchor } from "../contracts/chat.ts";
import { collectCitations } from "../citations.ts";

/** The longest question the route accepts (characters). */
export const SIDE_QUESTION_MAX_CHARS = 8_000;
/** At most this many attached quotes per question. */
export const SIDE_QUOTES_MAX = 5;
/** Each attached quote / anchor block is clipped to this many characters. */
export const SIDE_QUOTE_MAX_CHARS = 4_000;

export class SideChatInputError extends Error {}

/** One ask: a follow-up in an existing thread (threadId) OR the first
 *  question of a new thread (anchor) — or a RETRY of a thread's failed
 *  last answer (threadId + retry, no text). */
export interface SideAskInput {
	threadId?: string;
	anchor?: SideChatAnchor;
	text: string;
	quotes: string[];
	quoteCitations?: string[];
	retry?: boolean;
	/** Stable across an uncertain POST retry: never generate twice for one ask. */
	requestId?: string;
	/** Current unsubmitted working; reference context, not a submitted answer. */
	working?: string;
}

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function isId(value: unknown): value is string {
	return typeof value === "string" && ID_RE.test(value);
}

function clip(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Validate the anchor shape; the server separately checks it points at
 *  real teacher prose in the record. */
export function parseSideAnchor(raw: unknown): SideChatAnchor {
	if (!raw || typeof raw !== "object") throw new SideChatInputError("anchor must be an object");
	const a = raw as Record<string, unknown>;
	if (!isId(a.messageId)) throw new SideChatInputError("anchor.messageId is invalid");
	if (typeof a.partId !== "string" || !a.partId.startsWith(`${a.messageId}-t`)) throw new SideChatInputError("anchor.partId must belong to anchor.messageId");
	if (typeof a.blockIndex !== "number" || !Number.isSafeInteger(a.blockIndex) || a.blockIndex < 0) {
		throw new SideChatInputError("anchor.blockIndex must be a non-negative integer");
	}
	if (typeof a.blockText !== "string" || !a.blockText.trim()) throw new SideChatInputError("anchor.blockText must be non-empty");
	return {
		messageId: a.messageId,
		partId: a.partId,
		blockIndex: a.blockIndex,
		blockText: clip(a.blockText, SIDE_QUOTE_MAX_CHARS),
	};
}

function parseOptionalFields(body: Record<string, unknown>): { requestId?: string; working?: string } {
	const { requestId, working } = body;
	if (requestId !== undefined && !isId(requestId)) throw new SideChatInputError("requestId is invalid");
	if (working !== undefined && (typeof working !== "string" || working.length > SIDE_QUESTION_MAX_CHARS)) throw new SideChatInputError("working is invalid or too long");
	return { ...(typeof requestId === "string" ? { requestId } : {}), ...(typeof working === "string" ? { working } : {}) };
}

function parseAskText(raw: unknown): string {
	const text = typeof raw === "string" ? raw.trim() : "";
	if (!text) throw new SideChatInputError("text must be a non-empty string");
	if (text.length > SIDE_QUESTION_MAX_CHARS) throw new SideChatInputError(`text exceeds ${SIDE_QUESTION_MAX_CHARS} characters`);
	return text;
}

function parseQuotes(raw: unknown): { quotes: string[]; rawCount: number } {
	const quotesRaw = raw ?? [];
	if (!Array.isArray(quotesRaw) || quotesRaw.some((q) => typeof q !== "string")) {
		throw new SideChatInputError("quotes must be an array of strings");
	}
	const quotes = (quotesRaw as string[]).map((q) => q.trim()).filter(Boolean);
	if (quotes.length > SIDE_QUOTES_MAX) throw new SideChatInputError(`at most ${SIDE_QUOTES_MAX} quotes per question`);
	return { quotes, rawCount: quotesRaw.length };
}

function citationMatchesQuote(value: unknown, quote: string): boolean {
	const citation = typeof value === "string" && value.length <= 128_000 ? collectCitations(value) : [];
	return citation.length === 1 && citation[0]!.source === value && citation[0]!.citation.text.trim() === clip(quote, SIDE_QUOTE_MAX_CHARS);
}

function parseQuoteCitations(raw: unknown, quotes: readonly string[], rawCount: number): string[] | undefined {
	if (raw === undefined) return undefined;
	if (!Array.isArray(raw) || raw.length !== quotes.length || quotes.length !== rawCount) throw new SideChatInputError("quoteCitations must match the quotes");
	for (const [index, value] of raw.entries()) {
		if (!citationMatchesQuote(value, quotes[index]!)) throw new SideChatInputError("quote citation is invalid or does not match its passage");
	}
	return raw as string[];
}

/** Parse the ask route's body. Throws SideChatInputError on bad shapes. */
export function parseSideAskInput(raw: unknown): SideAskInput {
	if (!raw || typeof raw !== "object") throw new SideChatInputError("body must be an object");
	const body = raw as Record<string, unknown>;
	const extra = parseOptionalFields(body);
	if (body.retry === true) {
		if (!isId(body.threadId)) throw new SideChatInputError("retry needs a valid threadId");
		return { threadId: body.threadId, text: "", quotes: [], retry: true, ...extra };
	}
	const text = parseAskText(body.text);
	const { quotes, rawCount } = parseQuotes(body.quotes);
	const quoteCitations = parseQuoteCitations(body.quoteCitations, quotes, rawCount);
	const base = { text, quotes: quotes.map((q) => clip(q, SIDE_QUOTE_MAX_CHARS)), ...extra, ...(quoteCitations === undefined ? {} : { quoteCitations }) };
	const threadId = body.threadId;
	if (threadId !== undefined) {
		if (!isId(threadId)) throw new SideChatInputError("threadId is invalid");
		return { threadId, ...base };
	}
	if (body.anchor === undefined) throw new SideChatInputError("either threadId or anchor is required");
	return { anchor: parseSideAnchor(body.anchor), ...base };
}

/** Parse the window-state body ({open: boolean}). */
export function parseSideOpenInput(raw: unknown): boolean {
	const open = (raw as { open?: unknown } | null)?.open;
	if (typeof open !== "boolean") throw new SideChatInputError("open must be a boolean");
	return open;
}
