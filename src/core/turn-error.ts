/**
 * The one classifier for failed turns: raw provider error text in, a
 * learner-facing view out (plain message, recovery actions, sanitized
 * diagnostics). Pure; the shell only renders it and wires the actions.
 */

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
const NOTICE_BODY = String.raw`(?:individual\s+)?quota\s+reached\.?(?:\s+please\s+upgrade\s+your\s+subscription\s+to\s+increase\s+your\s+limits\.?)?`;
const NOTICE_RESET = String.raw`(?:\s+resets\s+in\s+(?:\d+\s*[dhms]\s*)+)?`;
const ANTIGRAVITY_QUOTA_NOTICE = new RegExp(`^\\s*${NOTICE_LEAD}${NOTICE_BODY}${NOTICE_RESET}\\s*$`, "i");

/** True only when the WHOLE text is the Antigravity quota notice; the same
 * sentence quoted inside a lesson never matches. */
export function isAntigravityQuotaNotice(text: string): boolean {
	return ANTIGRAVITY_QUOTA_NOTICE.test(text);
}

const PATTERNS: ReadonlyArray<readonly [Exclude<TurnErrorKind, "other">, RegExp]> = [
	["quota", /quota|usage limit|insufficient_quota|billing|credit balance|exceeded your current/i],
	["auth", /\b40[13]\b|unauthori[sz]ed|forbidden|invalid[ _-]?api[ _-]?key|incorrect api key|api[ _-]?key|authenticat|authori[sz]ation|invalid_grant|token (?:has )?expired|expired token|not connected/i],
	["rateLimit", /\b429\b|\b529\b|rate[ _-]?limit|too many requests|overloaded|throttl/i],
	["network", /econn|enotfound|etimedout|eai_again|fetch failed|network|socket|timed? ?out|\b50[234]\b|unreachable|disconnect|connection (?:closed|reset|refused)|closed/i],
];

const ACCOUNT_CONNECTION = /refresh|authori[sz]ation|oauth|account|subscription|sign.?in|connection/i;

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

function classify(message: string): TurnErrorKind {
	return PATTERNS.find(([, pattern]) => pattern.test(message))?.[0] ?? "other";
}

const SECRET_PATTERNS: ReadonlyArray<RegExp> = [
	/\b(?:sk|pk|rk|key|ghp|gho|xox[a-z])[-_][A-Za-z0-9_-]{8,}/g,
	/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
	/\b(?:authorization|x-api-key|api[_-]?key|token|secret|password)\s*[:=]\s*\S+/gi,
	/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g,
];

const MAX_DIAGNOSTIC = 300;

/** One-line diagnostic with credentials, stack frames and raw bodies removed. */
export function sanitizeDiagnostic(raw: string): string | undefined {
	const lines = raw.split(/\r?\n/).filter((line) => !/^\s*at\s+\S/.test(line));
	let text = lines.join(" ").replace(/\s+/g, " ").trim();
	if (!text || /^[{[<]/.test(text)) return undefined;
	for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, "[redacted]");
	return text.length > MAX_DIAGNOSTIC ? `${text.slice(0, MAX_DIAGNOSTIC - 1)}…` : text;
}

function detailsOf(input: TurnErrorInput): TurnErrorDetail[] {
	const { message } = input;
	const status = /\b(?:status|code|http)\D{0,4}([1-5]\d\d)\b/i.exec(message)?.[1] ?? /\b(40[13]|429|5\d\d)\b/.exec(message)?.[1];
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
	switch (kind) {
		case "auth":
			return {
				kind,
				message: ACCOUNT_CONNECTION.test(input.message) && !/api[ _-]?key/i.test(input.message)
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
