/**
 * The one classifier for failed turns: raw provider error text in, a
 * learner-facing view out (plain message, recovery actions, sanitized
 * diagnostics). Pure; the shell only renders it and wires the actions.
 */

import { ANTIGRAVITY_TOOL_REQUEST_UNANSWERED } from "./contracts/antigravity.ts";

export type TurnErrorAction = "retry" | "openProviders" | "switchModel";

export interface TurnErrorDetail {
	label: string;
	value: string;
}

export interface TurnErrorInput {
	message: string;
	/** Provider id of the failed response, when known. */
	provider?: string;
	model?: string;
	/** Retry can replay the failed turn (false after compaction). */
	retryable: boolean;
	/** The learner has another model to pick from. */
	hasAlternativeModel: boolean;
}

interface TurnErrorBase {
	message: string;
	actions: readonly TurnErrorAction[];
	details: readonly TurnErrorDetail[];
}

export type TurnErrorView =
	| (TurnErrorBase & { kind: "auth" })
	| (TurnErrorBase & { kind: "rateLimit" })
	| (TurnErrorBase & { kind: "quota" })
	| (TurnErrorBase & { kind: "network" })
	| (TurnErrorBase & { kind: "other" });

export type TurnErrorKind = TurnErrorView["kind"];

const NOTICE_LEAD = String.raw`(?:⚠️?\s*)?`;
const NOTICE_BODY = String.raw`(?:individual\s+)?quota\s+reached\.?\s+please\s+upgrade\s+your\s+subscription\s+to\s+increase\s+your\s+limits\.?`;
const NOTICE_RESET = String.raw`(?:\s+resets\s+in\s+(?:\d+\s*[dhms]\s*)+)?`;
const ANTIGRAVITY_QUOTA_NOTICE = new RegExp(`^\\s*${NOTICE_LEAD}${NOTICE_BODY}${NOTICE_RESET}\\s*$`, "i");

/** True only when the WHOLE text is the Antigravity quota notice; the same
 * sentence quoted inside a lesson never matches. */
export function isAntigravityQuotaNotice(text: string): boolean {
	return ANTIGRAVITY_QUOTA_NOTICE.test(text);
}

const OVERSIZED = /\b413\b|payload too large|request too large|entity too large|body too large|request_too_large|context[ _-]?length|maximum context|exceeded the size limit/i;
const QUOTA = /quota|usage limit|insufficient_quota|billing|credit balance|exceeded your current/i;
const RATE_LIMIT = /\b429\b|rate[ _-]?limit|too many requests|overloaded|throttl/i;
const NETWORK = /\beconn|enotfound|etimedout|eai_again|fetch failed|network|socket|timed? ?out|unreachable|disconnect|connection (?:is )?(?:closed|reset|refused)/i;
const AUTH = /unauthori[sz]ed|forbidden|invalid[ _-]?(?:x-)?api[ _-]?key|incorrect api key|authenticat|authori[sz]ation|invalid_grant|(?:token|session) (?:has )?expired|expired token|reconnect in providers|permission is missing|api[ _-]?key (?:is )?(?:not valid|invalid|incorrect|missing)|api_key_invalid/i;
const FALLBACK_NOTE = /\s*no api-key fallback was used\.?/gi;
/** An Antigravity lesson too large to replay: the message itself names the way out. */
const REPLAY_REFUSAL = /Switch this lesson to another provider to continue\.$/;

const ACCOUNT_CONNECTION = /refresh|session|reconnect|authori[sz]ation|oauth|account|subscription|sign.?in|connection/i;

const KNOWN_PROVIDER_NAMES: Record<string, string> = {
	antigravity: "Google Antigravity",
	chatgpt: "ChatGPT",
	openai: "OpenAI",
	openrouter: "OpenRouter",
	"claude-code": "Claude Code",
};

function providerName(provider: string | undefined): string {
	if (!provider) return "Your provider";
	const known = KNOWN_PROVIDER_NAMES[provider];
	if (known) return known;
	return provider.split(/[-_:/\s]+/).filter(Boolean).map((part) => part[0]!.toUpperCase() + part.slice(1)).join(" ") || "Your provider";
}

/** Start of an embedded JSON object/array or HTML document body, if any. */
function bodyStart(text: string): number {
	const at = text.search(/\{|\[\s*["{]|<(?:!doctype|html|head|body|\?xml)\b/i);
	return at < 0 ? text.length : at;
}

/** A leading HTTP status ("401 ...", "Error: 503 ...") or a structured one
 * ("status 429", "HTTP 413", "code: 500"); numbers in prose never count. */
function statusOf(head: string): number | undefined {
	const code = /^\s*(?:\w*error:?\s*)?(?:http\s*)?([1-5]\d\d)\b/i.exec(head)?.[1] ?? /\b(?:status|code|http)\D{0,4}([1-5]\d\d)\b/i.exec(head)?.[1];
	return code ? Number(code) : undefined;
}

/** What the classifier may read: the text before a response body plus the
 * body's structured code/type/status/reason values. Free text inside a body
 * (message, echoed prompts) never decides a kind. */
function signalOf(text: string): string {
	const at = bodyStart(text);
	if (at === text.length) return text;
	const codes = [...text.slice(at).matchAll(/"(?:code|type|status|reason)"\s*:\s*"([^"]{1,80})"/g)].map((m) => m[1]);
	return `${text.slice(0, at)} ${codes.join(" ")}`;
}

const PER_WINDOW = /per[ -]?(?:minute|second|min)\b|requests? per|tokens? per/i;

function classify(message: string): TurnErrorKind {
	const text = message.replace(FALLBACK_NOTE, "");
	const signal = signalOf(text);
	const status = statusOf(text.slice(0, bodyStart(text)));
	if (status === 413 || OVERSIZED.test(signal)) return "other";
	if (status === 401 || status === 403) return "auth";
	if (status === 429 || status === 529) return QUOTA.test(signal) && !PER_WINDOW.test(signal) ? "quota" : "rateLimit";
	if (status === 502 || status === 503 || status === 504) return "network";
	if (QUOTA.test(signal)) return "quota";
	if (RATE_LIMIT.test(signal)) return "rateLimit";
	if (NETWORK.test(signal)) return "network";
	if (AUTH.test(signal)) return "auth";
	return "other";
}

const SECRET_PATTERNS: ReadonlyArray<RegExp> = [
	/\bAIza[A-Za-z0-9_-]{20,}/g,
	/\b(?:key|apikey|api_key|access_token|token)=[^\s&"']+/gi,
	/\b(?:sk|pk|rk|key|ghp|gho|xox[a-z])[-_][A-Za-z0-9_-]{8,}/g,
	/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
	/\b(?:authorization|x-api-key|api[_-]?key|token|secret|password)\s*[:=]\s*\S+/gi,
	/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g,
];

const MAX_DIAGNOSTIC = 300;
/** The one provider message safe to quote from a body: size limits carry numbers, never learner text. */
const SIZE_MESSAGE = /"message"\s*:\s*"((?:prompt|input) is too long[^"]{0,120})"/i;

/** One-line diagnostic: credentials and stack frames removed, cut where an
 * embedded JSON/HTML response body starts. */
export function sanitizeDiagnostic(raw: string): string | undefined {
	const lines = raw.split(/\r?\n/).filter((line) => !/^\s*at\s+\S/.test(line));
	let text = lines.join(" ").replace(/\s+/g, " ").trim();
	for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, "[redacted]");
	const sizeMessage = SIZE_MESSAGE.exec(text.slice(bodyStart(text)))?.[1];
	text = (sizeMessage ?? text.slice(0, bodyStart(text))).replace(FALLBACK_NOTE, "").trim();
	if (!text || /^[1-5]\d\d$/.test(text)) return undefined;
	return text.length > MAX_DIAGNOSTIC ? `${text.slice(0, MAX_DIAGNOSTIC - 1)}…` : text;
}

function detailsOf(input: TurnErrorInput): TurnErrorDetail[] {
	const { message } = input;
	const status = statusOf(message.slice(0, bodyStart(message)))?.toString();
	const requestId = /request[ _-]?id\W{0,3}([A-Za-z0-9_-]{6,})/i.exec(message)?.[1];
	const reset = /resets?\s+in\s+((?:\d+\s*[dhms]\s*)+)/i.exec(message)?.[1]?.trim();
	const diagnostic = sanitizeDiagnostic(message);
	const rows: Array<[string, string | undefined]> = [
		["Provider", input.provider],
		["Model", input.model],
		["Status", status],
		["Request ID", requestId],
		["Resets in", reset],
		["Message", diagnostic],
	];
	return rows.flatMap(([label, value]) => (value ? [{ label, value }] : []));
}

/** Classify a failed turn and build the recovery view. */
export function classifyTurnError(input: TurnErrorInput): TurnErrorView {
	const kind = classify(input.message);
	const name = providerName(input.provider);
	const details = detailsOf(input);
	const retry: readonly TurnErrorAction[] = input.retryable ? ["retry"] : [];
	const sendNew = input.retryable ? "" : " Send a new message to continue.";
	if (REPLAY_REFUSAL.test(input.message.trim())) {
		return { kind: "other", message: input.message.trim(), actions: [input.hasAlternativeModel ? "switchModel" : "openProviders", ...retry], details };
	}
	// Our own refusal already says what to do next: it is the headline.
	if (input.message.trim() === ANTIGRAVITY_TOOL_REQUEST_UNANSWERED) {
		return { kind: "other", message: ANTIGRAVITY_TOOL_REQUEST_UNANSWERED, actions: retry, details };
	}
	switch (kind) {
		case "auth":
			return {
				kind,
				message: ACCOUNT_CONNECTION.test(input.message) && !/api[ _-]?key/i.test(input.message.replace(FALLBACK_NOTE, ""))
					? `${name} couldn't verify your account connection.`
					: `${name} rejected your API key.`,
				actions: ["openProviders"],
				details,
			};
		case "rateLimit":
			return { kind, message: `${name} is receiving too many requests. Wait a moment and try again.${sendNew}`, actions: retry, details };
		case "quota":
			return {
				kind,
				message: `You've reached your usage limit with ${name}.`,
				actions: [input.hasAlternativeModel ? "switchModel" : "openProviders", ...retry],
				details,
			};
		case "network":
			return { kind, message: `Couldn't reach the AI provider. Check your connection and try again.${sendNew}`, actions: retry, details };
		case "other":
			return { kind, message: input.retryable ? "The reply couldn't finish. Try again." : "The reply couldn't finish. Send a new message to continue.", actions: retry, details };
	}
}
