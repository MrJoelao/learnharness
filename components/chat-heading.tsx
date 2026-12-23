"use client";

import { isInteractionScopeEligible } from "./plugin-input-focus";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { StudyGroupBar } from "./study-group-bar";
import type { StudyGroupView } from "./study-group";
import type { useChatTitle } from "./use-chat-title";
import { Hint } from "@/components/ui/hint";

type TitleState = ReturnType<typeof useChatTitle>;

/** The heading's id: the dormant chat's section is labelled by it. */
export const CHAT_TITLE_ID = "chat-title";

function TitleField({ titleState, className }: { titleState: TitleState; className: string }) {
	const controller = useOptionalInteractionLayers();
	const { titleDraft, setTitleDraft, titleInputRef, commitRename, endRename } = titleState;
	return (
		<input
			ref={titleInputRef}
			value={titleDraft}
			onChange={(event) => setTitleDraft(event.target.value)}
			onKeyDown={(event) => {
				if (event.nativeEvent.isComposing || !isInteractionScopeEligible(event.currentTarget, controller)) return;
				if (event.key !== "Enter" && event.key !== "Escape") return;
				// Focus moves back before the key's default action: neither key may act there.
				event.preventDefault();
				event.stopPropagation();
				if (event.key === "Enter") void commitRename(titleDraft, true);
				else {
					controller?.claimEscape(event);
					endRename(true);
				}
			}}
			onBlur={() => void commitRename(titleDraft)}
			spellCheck={false}
			aria-label="Session title"
			title="Rename this session"
			className={`lh-no-drag max-w-full bg-transparent font-title tracking-tight caret-current outline-none ${className}`}
		/>
	);
}

/** The session's title and topic row: the first thing in the conversation, scrolling with it. */
export function ChatHeading({ titleState, group, className, centered = false }: { titleState: TitleState; group: StudyGroupView | null; className: string; centered?: boolean }) {
	const { titleText, renaming, startRename } = titleState;
	return (
		<div data-testid="chat-heading" className={`${className} shrink-0 pt-14 ${centered ? "text-center" : ""}`}>
			<h1 id={CHAT_TITLE_ID} className="font-title text-3xl tracking-tight">
				{renaming === "inline" ? <TitleField titleState={titleState} className="w-full" /> : (
					<Hint label="Rename session" action="rename-session" side="bottom">
						<button type="button" data-chat-title="" onClick={() => startRename("inline")}
							className={`lh-no-drag -mx-1.5 max-w-[calc(100%+0.75rem)]! cursor-text whitespace-normal! rounded-md px-1.5 wrap-anywhere transition-colors hover:bg-accent ${centered ? "text-center" : "text-left"}`}>
							{titleText}
						</button>
					</Hint>
				)}
			</h1>
			{group && <StudyGroupBar group={group} centered={centered} />}
			{centered && <p className="mt-2 text-xs text-muted-foreground">Not started</p>}
		</div>
	);
}

/** F2's field: the title is usually scrolled away, and renaming must not move the conversation. */
export function FloatingTitleField({ titleState }: { titleState: TitleState }) {
	if (titleState.renaming !== "floating") return null;
	return (
		<div data-testid="floating-title" className="lh-no-drag pointer-events-auto flex h-10 min-w-0 max-w-[calc(100%-14rem)] items-center rounded-lg border border-border lh-surface-raised px-3">
			<TitleField titleState={titleState} className="min-w-30! text-xl [field-sizing:content]" />
		</div>
	);
}
