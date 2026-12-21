import { useCallback, useEffect, useRef, useState } from "react";
import { readChatDraft, writeChatDraft } from "./chat-draft";

/** The composer draft. The ref is synchronous, so sends and dictation flushes read the
 *  latest text without a parent render per input event; explicit resets (`applyText`)
 *  bump a revision so the local field can sync. */
export function useComposerDraft(chatId: string) {
	const [composerDraftRevision, setComposerDraftRevision] = useState(0);
	const textRef = useRef("");
	const composerEditRevision = useRef(0);
	useEffect(() => {
		try {
			const saved = readChatDraft(window.localStorage, chatId);
			if (saved !== null && !textRef.current) {
				textRef.current = saved;
				setComposerDraftRevision((revision) => revision + 1);
			}
		} catch { /* Draft storage is best effort; the in-memory composer remains available. */ }
	}, [chatId]);
	const recordComposerText = useCallback((value: string) => {
		textRef.current = value;
		composerEditRevision.current++;
		writeChatDraft(window.localStorage, chatId, value);
	}, [chatId]);
	const applyText = useCallback((value: string) => {
		recordComposerText(value);
		setComposerDraftRevision((revision) => revision + 1);
	}, [recordComposerText]);
	return { textRef, composerEditRevision, composerDraftRevision, applyText, recordComposerText };
}
