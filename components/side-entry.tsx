import { SideEntryButtons } from "./chat-messages";
import type { useChatSideThread } from "./use-chat-side-thread";

/** The per-message side-conversation entry: open a side thread on it, copy it, or branch from it. */
export function makeSideEntryRenderer({ side, isArchived, branchDisabled, branchFrom }: {
	side: ReturnType<typeof useChatSideThread>;
	isArchived: boolean;
	branchDisabled: boolean;
	branchFrom: (messageId: string) => Promise<unknown> | void;
}) {
	const { sideThread, openSideThread } = side;
	return (sourceMessageId?: string, stepId?: string, copyText?: string) => {
		if (!sourceMessageId && !copyText) return null;
		const hasHistory = sideThread.threads.some((thread) => thread.anchor.messageId === sourceMessageId && thread.messages.length > 0);
		return (
			<SideEntryButtons sourceMessageId={sourceMessageId} stepId={stepId} copyText={copyText || undefined} hasHistory={hasHistory} canBranch={!isArchived} branchDisabled={branchDisabled}
				onBranch={(id) => void branchFrom(id)} onOpen={(element) => sourceMessageId && openSideThread({ sourceMessageId, anchor: { kind: "element", element } })} />
		);
	};
}
