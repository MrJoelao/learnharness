import { useEffect, type ComponentProps } from "react";
import { useStickToBottomContext } from "use-stick-to-bottom";
import { ConversationContent, ConversationEmptyState } from "@/components/ai-elements/conversation";
import { failedResponseAtEnd } from "@/src/core";
import { ChatMessages, imagesOfParts } from "./chat-messages";
import { ChatTranscriptTail } from "./chat-transcript-tail";
import type { useChatRewind } from "./use-chat-rewind";

/**
 * Width token (wave-5 reskin, owner decision): the teaching PROSE spans the full session width
 * with a thin px-6 margin. Transcript width (Appearance, session-appearance-layout): an optional
 * cap on the whole transcript, centered (globals.css .lh-transcript-column); unset is full-bleed.
 */
export const COLUMN = "lh-transcript-column mx-auto w-full px-6";

/** Reports the transcript's scroll element once StickToBottom attaches it
 *  (its ref lands after first render, like SessionMessageNavigation's). */
export function TranscriptElementReporter({ onElement }: { onElement: (element: HTMLElement | null) => void }) {
	const { scrollRef } = useStickToBottomContext();
	useEffect(() => {
		if (scrollRef.current) { onElement(scrollRef.current); return () => onElement(null); }
		const id = window.setInterval(() => {
			if (!scrollRef.current) return;
			window.clearInterval(id);
			onElement(scrollRef.current);
		}, 50);
		return () => { window.clearInterval(id); onElement(null); };
	}, [scrollRef, onElement]);
	return null;
}

type MessagesProps = ComponentProps<typeof ChatMessages>;
type TailProps = ComponentProps<typeof ChatTranscriptTail>;
type Rewind = Pick<ReturnType<typeof useChatRewind>, "rewindable" | "editMessage" | "deleteMessage">;

function userActionsOf(isArchived: boolean, rewind: Rewind): MessagesProps["userActions"] {
	return (m) => !isArchived && rewind.rewindable.has(m.id) ? {
		edit: (text) => rewind.editMessage(m.id, text, imagesOfParts(m.parts)),
		remove: () => rewind.deleteMessage(m.id),
	} : undefined;
}

/** The transcript column: an empty-state card, the messages, the trailing status rows, and the
 *  dock's reserved tail — keeps at-rest content scrolling fully clear of the overlay. */
export function ChatTranscriptContent({ messagesProps, tail, kind, isArchived, rewind, dockReserve, onRetryQuestion }: {
	messagesProps: Omit<MessagesProps, "userActions" | "onRetryQuestion">;
	tail: Omit<TailProps, "failure">;
	kind: "teach" | "practice";
	isArchived: boolean;
	rewind: Rewind;
	dockReserve: number;
	onRetryQuestion: MessagesProps["onRetryQuestion"];
}) {
	const empty = messagesProps.messages.length === 0 && !messagesProps.busy;
	return (
		<ConversationContent className="min-h-full gap-0 p-0">
			<div data-session-find-root="" className={`${COLUMN} flex flex-1 flex-col gap-4 pt-4`}>
				{empty && (
					<ConversationEmptyState
						title="New session"
						icon={<span className="font-medium text-xs text-foreground">{kind === "practice" ? "Practice" : "Teach"}</span>}
						description="The teacher starts by checking what you already know."
					/>
				)}
				<ChatMessages {...messagesProps} userActions={userActionsOf(isArchived, rewind)} onRetryQuestion={onRetryQuestion} />
				<ChatTranscriptTail {...tail} failure={failedResponseAtEnd(messagesProps.nativeMessages) ?? {}} />
			</div>
			<div aria-hidden data-testid="dock-spacer" style={{ height: dockReserve }} />
		</ConversationContent>
	);
}
