/** Tutor-voice server seam: the saved voice and the model-written preview of a
 *  draft voice. The preview uses the strong slot, like a side question. */
import { randomUUID } from "node:crypto";
import { readTutorVoice } from "../agent/prompt-segments.ts";
import { piEngineForSpec } from "../agent/models.ts";
import { streamSideAnswer } from "../agent/side-chat.ts";
import { isSubscriptionProvider } from "../agent/subscription-connections.ts";
import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import { providerKeyMissing } from "../core/settings.ts";
import { resolveSlot } from "../core/settings-resolution.ts";
import { tutorVoicePrompt, type TutorVoice } from "../core/tutor-voice.ts";
import { providerKeyPresent } from "./keys.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";
import { stores } from "./stores.ts";

/** The saved voice, or null when the learner never saved one (or the file is corrupt). */
export function readSavedTutorVoice(): TutorVoice | null {
	return readTutorVoice();
}

const PREVIEW_REQUEST =
	"Write a sample of what you, the tutor, would say to a learner who just asked you to explain what a prime number is, ending by addressing the learner directly with a question. Reply with the sample only.";

export type TutorVoicePreview =
	| { kind: "ok"; text: string }
	| { kind: "error"; status: number; error: string };

export async function previewTutorVoice(voice: TutorVoice, signal?: AbortSignal): Promise<TutorVoicePreview> {
	const slot = resolveSlot(stores.settingsStore.readSettings()?.models?.strong);
	if (!slot) return { kind: "error", status: 503, error: "No model is configured for the strong slot." };
	const spec = { provider: slot.provider, id: slot.id, thinkingLevel: slot.thinkingLevel };
	if (isSubscriptionProvider(spec.provider) || spec.provider === ANTIGRAVITY_PROVIDER) await refreshConnectionCatalog(spec.provider);
	if (!providerKeyPresent(spec.provider)) return { kind: "error", status: 503, error: providerKeyMissing(spec.provider, ["strong"]).error };
	try {
		const engine = piEngineForSpec(spec, false);
		const result = await streamSideAnswer({
			engine,
			instructions: tutorVoicePrompt(voice),
			turns: [{ role: "user", text: PREVIEW_REQUEST }],
			// OpenCode Go routes on a session id derived from chatId: a fresh one per preview.
			chatId: randomUUID(),
			signal,
		});
		if (result.outcome !== "done" || !result.text.trim()) {
			return { kind: "error", status: 502, error: result.errorMessage ?? "The model returned no preview." };
		}
		return { kind: "ok", text: result.text.trim() };
	} catch {
		return { kind: "error", status: 503, error: "The selected model is unavailable." };
	}
}
