import { useCallback, useEffect, useRef, useState } from "react";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import type { useOptionalInteractionLayers } from "./interaction-layers";

/** The one field in use: in the heading (a click) or floating above the conversation (F2). */
export type TitleRename = false | "inline" | "floating";

/** Click-to-rename session title: edit state, commit, and the two window seams (F2, sidebar rename). */
export function useChatTitle({ chatId, title, controller, sessionFindScopeRef }: {
	chatId: string;
	title: string;
	controller: ReturnType<typeof useOptionalInteractionLayers>;
	sessionFindScopeRef: React.RefObject<HTMLDivElement | null>;
}) {
	// Session title: click-to-rename (owner, 2026-09-17). Clicking the
	// title opens edit mode with everything selected — typing replaces, arrows
	// move inside. Enter or a click away commits (PUT /api/chats/:id); Escape
	// discards. The server never bumps updatedAt on a rename (sidebar order
	// must not churn), and the sidebar patch is instant via the window event —
	// its 2.5s poll is only a backstop.
	const [titleText, setTitleText] = useState(title);
	const [renaming, setRenaming] = useState<TitleRename>(false);
	const [titleDraft, setTitleDraft] = useState("");
	const titleInputRef = useRef<HTMLInputElement | null>(null);
	const renames = useRef(0);
	/** Where focus was when the rename opened; `restoreFocus` is set by Enter and Escape only. */
	const openerRef = useRef<{ element: Element | null; caret?: Range }>({ element: null });
	const restoreFocus = useRef<TitleRename>(false);
	/** Call when a record read starts; the result adopts its title unless the learner renamed meanwhile. */
	const beginTitleRead = useCallback(() => {
		const started = renames.current;
		return (next: string) => { if (renames.current === started) setTitleText(next); };
	}, []);

	const startRename = useCallback((where: "inline" | "floating") => {
		const selection = window.getSelection?.();
		openerRef.current = { element: document.activeElement, caret: selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : undefined };
		setTitleDraft(titleText);
		setRenaming(where);
	}, [titleText]);
	const endRename = useCallback((returnFocus = false) => {
		if (returnFocus) restoreFocus.current = renaming;
		setRenaming(false);
	}, [renaming]);

	const commitRename = useCallback(
		async (next: string, returnFocus = false) => {
			endRename(returnFocus);
			const t = next.trim();
			if (t === "" || t === titleText) return; // empty commit = discard
			renames.current++;
			try {
				const res = await fetch(`/api/chats/${chatId}`, {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ title: t }),
				});
				if (!res.ok) throw new Error(`rename failed: ${res.status}`);
				setTitleText(t);
				window.dispatchEvent(
					new CustomEvent("lh:chat-renamed", { detail: { id: chatId, title: t } }),
				);
			} catch (err) {
				console.error("rename failed:", err); // keep the old title
			}
		},
		[chatId, titleText, endRename],
	);

	// Select-all when edit mode opens: the click means "replace", so the
	// whole title highlights on entry (owner ask, 2026-09-17).
	useEffect(() => {
		if (renaming) {
			titleInputRef.current?.focus({ preventScroll: true });
			titleInputRef.current?.select();
			return;
		}
		const from = restoreFocus.current;
		restoreFocus.current = false;
		if (!from) return;
		// The title button is a new element once its field closes.
		const { element, caret } = openerRef.current;
		const opener = from === "inline" ? document.querySelector("[data-chat-title]") : element;
		if (!(opener instanceof HTMLElement) || opener === document.body || !isInteractionScopeEligible(opener, controller)) return;
		opener.focus({ preventScroll: true });
		// Focusing the composer alone puts the caret at its start.
		if (caret && opener.isContentEditable && opener.contains(caret.startContainer)) {
			window.getSelection()?.removeAllRanges();
			window.getSelection()?.addRange(caret);
		}
	}, [renaming, controller]);

	// ── Keyboard seams (shortcut wave A, 2026-09-17) ──
	// F2 opens the floating field; while renaming it does nothing.
	useEffect(() => {
		const onRename = () => {
			if (!renaming && isInteractionScopeEligible(sessionFindScopeRef.current, controller)) startRename("floating");
		};
		window.addEventListener("lh:kbd-rename-session", onRename);
		return () => window.removeEventListener("lh:kbd-rename-session", onRename);
	}, [renaming, startRename, controller, sessionFindScopeRef]);

	// The OTHER rename surface (wave 6: the sidebar's inline rename): its
	// commit dispatches the same lh:chat-renamed event this rename does — if
	// it renamed THIS chat, patch the title in place (the event is the
	// single source of truth; the chat is one more listener).
	useEffect(() => {
		const onRenamed = (e: Event) => {
			const { id, title } = (e as CustomEvent<{ id: string; title: string }>).detail;
			if (id !== chatId) return;
			renames.current++;
			setTitleText(title);
		};
		window.addEventListener("lh:chat-renamed", onRenamed);
		return () => window.removeEventListener("lh:chat-renamed", onRenamed);
	}, [chatId]);
	return { titleText, beginTitleRead, renaming, startRename, endRename, titleDraft, setTitleDraft, titleInputRef, commitRename };
}
