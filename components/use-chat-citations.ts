import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type StickToBottomContext } from "use-stick-to-bottom";
import { createCiteAction, type CitationEditTarget } from "@/components/citation-actions";
import { type CitationActions } from "@/components/citation-chip";
import { revealCitationSource } from "@/components/citation-source";
import type { useSafeRouter } from "@/components/use-safe-router";

/** Selected tutor text → composer citation chips: the edit popover state, the cite selection action, and chip click handlers. */
export function useChatCitations({ chatId, router, cycleChatFields, composerInputRef, scrollContextRef }: {
	chatId: string;
	router: ReturnType<typeof useSafeRouter>;
	cycleChatFields: () => readonly HTMLElement[];
	composerInputRef: React.RefObject<HTMLDivElement | null>;
	scrollContextRef: React.RefObject<StickToBottomContext | null>;
}) {
	// CITE (2026-10-31): selected tutor text → a citation chip in the
	// composer, then its comment popover. The transcript's scroll element
	// arrives late (StickToBottom attaches it), so it is reported up.
	const [transcriptElement, setTranscriptElement] = useState<HTMLElement | null>(null);
	const [citationEdit, setCitationEdit] = useState<CitationEditTarget | null>(null);
	const lastCiteInputRef = useRef<HTMLElement | null>(null);
	const citeInput = useCallback(() => {
		const fields = cycleChatFields();
		return fields.find((field) => field === lastCiteInputRef.current) ?? fields[0] ?? composerInputRef.current;
	}, [cycleChatFields, composerInputRef]);
	useEffect(() => {
		const remember = (event: FocusEvent) => {
			const input = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-file-path-input]") : null;
			if (input && cycleChatFields().includes(input)) lastCiteInputRef.current = input;
		};
		document.addEventListener("focusin", remember);
		return () => document.removeEventListener("focusin", remember);
	}, [cycleChatFields]);
	const citeAction = useMemo(
		() => createCiteAction({ chatId, composer: citeInput, openEditor: setCitationEdit }),
		[chatId, citeInput],
	);
	const transcriptElementRef = useRef<HTMLElement | null>(null);
	transcriptElementRef.current = transcriptElement;
	const citationActions = useMemo<CitationActions>(() => ({
		editComment: (citation, source) => setCitationEdit({ citation, link: source.link, start: source.start, host: source.host, input: source.host.closest<HTMLElement>("[data-file-path-input]") ?? undefined }),
		openSource: (citation) => {
			const context = scrollContextRef.current;
			revealCitationSource({
				transcript: transcriptElementRef.current,
				scroll: context ? { scrollRef: context.scrollRef, stopScroll: context.stopScroll } : null,
				citation,
				currentChatId: chatId,
				navigate: (href) => router.push(href),
			});
		},
	}), [chatId, router, scrollContextRef]);
	return { transcriptElement, setTranscriptElement, citationEdit, setCitationEdit, citeInput, citeAction, citationActions };
}
