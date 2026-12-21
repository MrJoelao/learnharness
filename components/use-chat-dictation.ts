import { useCallback, useEffect, useRef } from "react";
import { rightPanelOrigin } from "./right-panel-state";
import { joinDictation, useDictation, type Dictation } from "@/components/dictation";
import { useFieldCycle } from "@/components/field-cycle";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import type { useOptionalInteractionLayers } from "./interaction-layers";

/** Voice dictation, the Tab field cycle, and the composer ref that dictation hands focus back to. */
export function useChatDictation({ dormant, pluginOwnsDock, pluginMicAvailable, applyText, textRef }: {
	/** A dormant topic chat takes no dictation. */
	dormant: boolean;
	pluginOwnsDock: boolean;
	pluginMicAvailable: boolean;
	applyText: (text: string) => void;
	textRef: React.RefObject<string>;
}) {
	// Voice dictation (STT wave, 2026-09-17): finals append at the end of
	// the current text (the page owns the separator, dictate-flush style);
	// interims ghost in the stats bar's middle slot next to the meter.
	// TAB CYCLES THE CHAT'S FIELDS (owner, keyboard round 2026-10-06):
	// reading-thinking → the active dock's field → the composer, in
	// visual order, forward-only with wrap; Tab from anywhere else
	// focuses the first live field (navigate IN). Gathered from live
	// DOM at event time — the docks mount and unmount, refs would go
	// stale. The quiz dock's rows↔thinking claim never reaches here.
	const cycleChatFields = useCallback((): readonly HTMLElement[] => {
		const pick = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
		return [
			...pick('[data-testid="reading-thinking-field"] [data-file-path-input]'),
			...pick('[data-testid="question-dock"] [data-file-path-input]'),
			...pick('[data-testid="practice-dock"] [data-file-path-input]'),
			...pick('[data-testid="composer"] [data-file-path-input]'),
		];
	}, []);
	useFieldCycle(cycleChatFields);
	const recording = useDictation({
		// Ref-first (see textRef): the join is computed from the mirror so a
		// send resuming after `await finish()` reads the dictated tail.
		append: (t) => { if (!pluginOwnsDock && !dormant) applyText(joinDictation(textRef.current, t)); },
		disabled: dormant || (pluginOwnsDock && !pluginMicAvailable),
	});
	const dictation: Dictation = { ...recording,
		phase: recording.destinationId === "main" ? recording.phase : "idle",
		active: recording.destinationId === "main" && recording.active,
		error: recording.destinationId === "main" ? recording.error : null,
		blocked: recording.destinationId !== "main" && recording.active,
	};
	const composerInputRef = useRef<HTMLDivElement>(null);
	return { cycleChatFields, recording, dictation, composerInputRef };
}

export function useComposerFocusAfterDictation({ dictationActive, composerInputRef, controller }: {
	dictationActive: boolean;
	composerInputRef: React.RefObject<HTMLDivElement | null>;
	controller: ReturnType<typeof useOptionalInteractionLayers>;
}) {
	/* When a dictation run ends, the bare composer takes focus (owner
	 * 2026-10-01) — the hands are already on the keyboard from the stop.
	 * Falling edge of `active` only (idle→idle never focuses), and ONLY the
	 * composer: with a question pending the Composer is unmounted, the ref
	 * is null, and the thinking field is left alone by design. */
	const dictationWasActiveRef = useRef(false);
	useEffect(() => {
		if (dictationActive) {
			dictationWasActiveRef.current = true;
		} else if (dictationWasActiveRef.current) {
			dictationWasActiveRef.current = false;
			// Do not steal focus from a helper or a newer interaction owner.
			if (!document.activeElement?.closest('[data-testid="side-thread"]') && !rightPanelOrigin(document.activeElement) && isInteractionScopeEligible(composerInputRef.current, controller)) composerInputRef.current!.focus();
		}
	}, [dictationActive, controller, composerInputRef]);
}
