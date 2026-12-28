import type { SplitDraft } from "@/src/core";
import type { OutlineTopicItem } from "@/components/topic-split-outline";

const SWITCH_MODEL_CODES = new Set(["quota_exceeded", "rate_limited", "provider_auth", "model_unavailable"]);

function looksLikeRawProviderBody(message: string): boolean {
	const trimmed = message.trim();
	if (!trimmed) return true;
	if (/^[{[<]/.test(trimmed)) return true;
	if (/<!doctype|<html\b|<head\b|<body\b/i.test(trimmed)) return true;
	if (/"(?:error|message|status|details|code)"\s*:/i.test(trimmed)) return true;
	if (/\{[\s\S]*"[\w-]+"[\s\S]*:/.test(trimmed)) return true;
	return false;
}

export function sanitizeClientErrorMessage(raw: unknown, fallback: string, status?: number): string {
	const text = typeof raw === "string" ? raw.trim() : raw instanceof Error ? raw.message.trim() : "";
	if (!text || looksLikeRawProviderBody(text)) {
		if (status === 429 || /RESOURCE_EXHAUSTED|\b429\b/i.test(text)) {
			return "Model quota or rate limit reached. Retry later or switch to another model in Settings.";
		}
		return fallback;
	}
	return text;
}

export async function readErrorEnvelope(res: Response, fallback: string): Promise<{ error: string; code?: string; canSwitchModel: boolean }> {
	let text = "";
	try {
		text = await res.text();
		const data = JSON.parse(text) as { error?: unknown; code?: unknown };
		const code = typeof data?.code === "string" ? data.code : undefined;
		const error = sanitizeClientErrorMessage(data?.error, fallback, res.status);
		return {
			error,
			code,
			canSwitchModel: res.status === 429 || (code !== undefined && SWITCH_MODEL_CODES.has(code)),
		};
	} catch {
		return {
			error: sanitizeClientErrorMessage(text, fallback, res.status),
			canSwitchModel: res.status === 429,
		};
	}
}

/** Build the `/api/topic-split/refine` payload from the visible outline,
 *  preserving row order, current text, and all rows including unchecked ones. */
export function buildRefineRequestBody(input: {
	draftId: string;
	subject: string;
	fallbackSubject: string;
	topics: readonly OutlineTopicItem[];
	instruction: string;
}) {
	return {
		draftId: input.draftId,
		subject: input.subject.trim() || input.fallbackSubject,
		topics: input.topics.map(({ id, title, goal, material }) => ({
			id,
			title: title.trim(),
			goal: goal.trim(),
			material,
		})),
		instruction: input.instruction.trim(),
	};
}

/** Merge a `/api/topic-split/refine` response onto the draft snapshot that was
 *  sent. Discards stale responses after any further local draft change. */
export function applyRefineDraftResult(input: {
	sentVersion: number;
	currentVersion: number;
	sentTopics: readonly OutlineTopicItem[];
	serverDraft: SplitDraft;
}): { applied: false } | { applied: true; subject: string; topics: OutlineTopicItem[] } {
	if (input.sentVersion !== input.currentVersion) {
		return { applied: false };
	}
	const selections = new Map(input.sentTopics.map((topic) => [topic.id, topic.selected]));
	return {
		applied: true,
		subject: input.serverDraft.subject,
		topics: input.serverDraft.topics.map((topic) => ({ ...topic, selected: selections.get(topic.id) ?? true })),
	};
}
