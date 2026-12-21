import type { ModelRole } from "../../../../config.ts";
import { ModelsNotConfiguredError, ProviderKeyMissingError } from "../../../core/settings.ts";
import type { EmissionStats } from "../../../core/graph.ts";
import { isSubscriptionProvider } from "../../subscription-connections.ts";
import { chatGPTStreamError } from "../../chatgpt-stream.ts";
import { nativeSubscriptionError } from "../../subscription-stream.ts";

/** The AbortError every cancellation path throws and checks for. */
export function isAbortError(err: unknown): boolean {
	return err instanceof Error && err.name === "AbortError";
}

export function abortError(message: string, options?: ErrorOptions): Error {
	const err = new Error(message, options);
	err.name = "AbortError";
	return err;
}

/** The refusals raised before any stage runs: they pass through untouched. */
export function isRefusal(err: unknown): err is ModelsNotConfiguredError | ProviderKeyMissingError {
	return err instanceof ModelsNotConfiguredError || err instanceof ProviderKeyMissingError;
}

const UNAVAILABLE_MODEL = "The selected extraction model is unavailable. Check your model settings.";

function unavailableStageMessage(provider: string | undefined): string {
	if (provider === "chatgpt") return chatGPTStreamError("model catalog");
	if (isSubscriptionProvider(provider)) return nativeSubscriptionError(provider!, "model catalog");
	return UNAVAILABLE_MODEL;
}

/** A configured extraction stage could not resolve an executable engine
 *  (e.g., catalog/provider unavailable). Always carries a sanitized message. */
export class ExtractionStageUnavailableError extends Error {
	constructor(
		public readonly role: ModelRole,
		public readonly provider: string | undefined,
		options?: ErrorOptions,
	) {
		super(unavailableStageMessage(provider), options);
		this.name = "ExtractionStageUnavailableError";
	}
}

/** A notes import did not finish. Earlier graph writes and billed usage are
 * retained; partialStats describe known merges, not an all-or-nothing result. */
export class NotesImportError extends Error {
	constructor(
		public readonly outcome: "failed" | "partial" | "aborted" | "busy",
		public readonly partialStats: EmissionStats,
		message: string,
		options?: ErrorOptions,
	) {
		super(message, options);
		this.name = "NotesImportError";
	}
}

const EXTRACTION_ERROR_FALLBACK = "Extraction failed. Check the server logs for details.";

/** First match wins. */
const ERROR_MESSAGES: ReadonlyArray<readonly [RegExp, string]> = [
	[
		/background use (?:is off|disabled)/i,
		"Extraction requires background use. Enable it for the selected connection in Providers.",
	],
	[/never submitted findings/i, "The extractor did not submit findings. Try running extraction again."],
	[/never submitted a review/i, "The auditor did not submit a review. Try running extraction again."],
	[/(?:429|rate.?limit|quota|usage limit)/i, "Extraction was rate-limited by the provider. Try again later."],
	[
		/(?:401|403|unauthorized|forbidden|authentication|invalid.?api.?key|expired|permission is missing|authorization could not be refreshed)/i,
		"Extraction authentication failed. Check your provider credentials in Settings.",
	],
	[
		/(?:timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|network|fetch failed)/i,
		"Extraction failed due to a network or provider timeout. Try again.",
	],
	[
		/(?:context.?length|maximum context|too many tokens)/i,
		"Extraction exceeded the model's context limit. Try lowering the extraction chunk size.",
	],
	[/(?:model.*not found|unknown model|catalog|unavailable)/i, UNAVAILABLE_MODEL],
];

/** Classify failures into fixed user-facing messages. Provider error text is
 *  diagnostic input only, never part of the returned status. */
export function formatExtractionError(err: unknown): string {
	if (isRefusal(err)) return err.envelope.error;
	if (err instanceof ExtractionStageUnavailableError) return err.message;
	const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
	return ERROR_MESSAGES.find(([pattern]) => pattern.test(raw))?.[1] ?? EXTRACTION_ERROR_FALLBACK;
}

// ── the last sanitized failure per chat ──

const MAX_EXTRACTION_ERRORS = 200;

function extractionErrors(): Map<string, string> {
	const g = globalThis as typeof globalThis & { __lhExtractionErrors?: Map<string, string> };
	return (g.__lhExtractionErrors ??= new Map());
}

/** Last sanitized chat extraction error per chatId (200 most recent writes).
 *  Kept separate from the run registry so registry test fixtures stay intact. */
export function setExtractionError(chatId: string, message: string): void {
	const map = extractionErrors();
	map.delete(chatId);
	map.set(chatId, message);
	while (map.size > MAX_EXTRACTION_ERRORS) map.delete(map.keys().next().value!);
}

/** Last sanitized extraction failure recorded for a chat, or null when clear. */
export function extractionError(chatId: string): string | null {
	return extractionErrors().get(chatId) ?? null;
}

/** Clear any recorded extraction failure for a chat. */
export function clearExtractionError(chatId: string): void {
	extractionErrors().delete(chatId);
}
