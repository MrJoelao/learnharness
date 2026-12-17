import { useMemo, useState } from "react";
import { rewindableMessageIds } from "@/src/core";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { useSideThread } from "@/components/use-side-thread";
import type { useChatSession } from "@/components/session";
import type { useSafeRouter } from "@/components/use-safe-router";

type Session = ReturnType<typeof useChatSession>;

/** Rewind-backed message edit/delete and branching a new session from a step. */
export function useChatRewind({
	chatId, router, nativeMessages, canonicalMessages, rewind, send, sideThread, closeSideThread,
	draftRef, textRef, applyText, submissionMounted, composerInputRef, setPreparationError,
}: {
	chatId: string;
	router: ReturnType<typeof useSafeRouter>;
	nativeMessages: Session["nativeMessages"];
	canonicalMessages: Session["canonicalMessages"];
	rewind: Session["rewind"];
	send: Session["send"];
	sideThread: ReturnType<typeof useSideThread>;
	closeSideThread: () => void;
	draftRef: React.RefObject<string | null>;
	textRef: React.RefObject<string>;
	applyText: (text: string) => void;
	submissionMounted: React.RefObject<boolean>;
	composerInputRef: React.RefObject<HTMLDivElement | null>;
	setPreparationError: (message: string | undefined) => void;
}) {
	const rewindable = useMemo(() => rewindableMessageIds(canonicalMessages), [canonicalMessages]);
	const rewindTo = async (messageId: string, intent: "edit" | "delete") => {
		const removed = nativeMessages.slice(nativeMessages.findIndex((message) => message.id === messageId));
		const failure = await rewind(messageId, intent);
		if (failure === null && removed.some((message) => message.id === sideThread.state?.segmentId)) closeSideThread();
		return failure;
	};
	const editMessage = async (messageId: string, text: string, images: ImageContent[]) => {
		const failure = await rewindTo(messageId, "edit");
		if (failure !== null) return failure;
		// The old message is already gone, so an unsent edit must land in the composer.
		draftRef.current = text;
		void send({ type: "text", text, ...(images.length ? { images } : {}) }, () => { draftRef.current = null; }).then((accepted) => {
			if (accepted || draftRef.current === null || !submissionMounted.current) return;
			draftRef.current = null;
			applyText([textRef.current, text].filter(Boolean).join("\n\n"));
		});
		return null;
	};
	const deleteMessage = async (messageId: string) => {
		const failure = await rewindTo(messageId, "delete");
		if (failure === null) composerInputRef.current?.focus();
		return failure;
	};
	const [branching, setBranching] = useState(false);
	const branchFrom = async (messageId: string) => {
		setBranching(true);
		setPreparationError(undefined);
		try {
			const response = await fetch(`/api/chats/${encodeURIComponent(chatId)}/branch`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messageId }) });
			const body = await response.json().catch(() => null) as { id?: string; error?: string } | null;
			if (!response.ok || !body?.id) throw new Error(body?.error);
			router.push(`/chat/${encodeURIComponent(body.id)}`);
		} catch (error) {
			setPreparationError((error as Error).message || "Could not branch the session. Try again.");
		} finally {
			setBranching(false);
		}
	};
	return { rewindable, editMessage, deleteMessage, branching, branchFrom };
}
