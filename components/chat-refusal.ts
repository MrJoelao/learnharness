import { useEffect } from "react";
import { openModelPicker, type useModelSetup } from "@/components/setup-cta";
import { isProviderKeyRefusal, type ChatInput, type ModelSlotName } from "@/src/core";
import type { useChatSession } from "@/components/session";
import { useLatest } from "./use-latest";

type Session = ReturnType<typeof useChatSession>;

/** The BYOK refusal envelope from the transport's error text: the
 *  DefaultChatTransport throws the 503 body VERBATIM as the error message,
 *  so the machine-readable {code, missing} shape survives to here. Real
 *  errors (any other text) read as null and keep the honest banner.
 *  Exported pure for tests. */
export function parseModelsRefusal(message: string | undefined): ModelSlotName[] | null {
	if (!message) return null;
	try {
		const body = JSON.parse(message) as { code?: unknown; missing?: unknown };
		if (body.code === "models_not_configured" && Array.isArray(body.missing)
			&& body.missing.every((s) => typeof s === "string")) {
			return body.missing as ModelSlotName[];
		}
		return null;
	} catch {
		return null;
	}
}

/** The provider-key refusal's transport seam (zero-keys wave): same discipline as
 *  parseModelsRefusal — the 503 body rides the thrown error message verbatim, so the
 *  envelope's own matcher (core, invariant-tail) decides; the wording can never drift
 *  client-side. Exported pure for tests. */
export function parseProviderKeyRefusal(message: string | undefined): boolean {
	if (!message) return false;
	try {
		const body = JSON.parse(message) as { code?: unknown; error?: unknown };
		return body.code === "provider_key_missing" && typeof body.error === "string" && isProviderKeyRefusal(body.error);
	} catch {
		return false;
	}
}

/** Retry sends no composer text. Its refusal must not resurrect the draft
 * from an earlier, already-durable text send over today's unsent composer.
 * Retire that fallback synchronously, never when the async Retry settles:
 * a later ordinary send may own a new recovery draft by then. */
export function retryFailedResponse(
	send: (input: ChatInput) => void,
	submittedDraft: { current: string | null },
): void {
	submittedDraft.current = null;
	void send({ type: "retry" });
}

interface RefusalRecovery {
	readRecord: Session["readRecord"];
	clearError: Session["clearError"];
	draftRef: { current: string | null };
	textRef: { current: string };
	applyText: (text: string) => void;
	catalog: ReturnType<typeof useModelSetup>["catalog"];
	setSetupOpen: (open: boolean) => void;
}

/** THE BYOK REFUSAL (owner, 2026-09-22): a send that lands the server's 503
 *  models_not_configured envelope renders as the SETUP FLOW, never the error banner.
 *  The gate refuses BEFORE the write-ahead persist, so the optimistic message is an
 *  orphan that goes HOME: refetch the record, put the draft back in the composer, open
 *  the dialog. The draft waits there until the learner re-sends it (owner ruling
 *  2026-10-09). The key-refusal twin: with another provider connected, repair belongs
 *  to the ordinary model picker. */
async function recoverFromRefusal(keyRefused: boolean, isCurrent: () => boolean, latest: { readonly current: RefusalRecovery }) {
	try { await latest.current.readRecord({ isCurrent }); }
	catch { /* refusal handling still restores the draft on a failed read */ }
	if (!isCurrent()) return;
	const r = latest.current;
	if (r.draftRef.current !== null) {
		if (!r.textRef.current) r.applyText(r.draftRef.current);
		r.draftRef.current = null;
	}
	r.clearError();
	if (keyRefused && r.catalog?.providers.some((p) => p.keyPresent)) openModelPicker();
	else r.setSetupOpen(true);
}

export function useRefusalRecovery({ error, chatId, ...recovery }: RefusalRecovery & { error: Session["error"]; chatId: string }) {
	const latest = useLatest(recovery);
	useEffect(() => {
		if (!error) return;
		const keyRefused = parseProviderKeyRefusal(error.message);
		if (!parseModelsRefusal(error.message) && !keyRefused) return; // a real error keeps the honest banner
		// ORDER MATTERS: clearError() flips this effect's own dep (`error`) and would cancel
		// the in-flight work, so the banner dismiss, the draft restore and the dialog open all
		// land TOGETHER after the record refetch.
		let cancelled = false;
		void recoverFromRefusal(keyRefused, () => !cancelled, latest);
		return () => {
			cancelled = true;
		};
	}, [error, chatId, latest]);
}
