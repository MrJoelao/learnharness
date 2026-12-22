import { usePageSurfaceBoundary, SurfaceRegion } from "./plugin-surfaces";
import { PlanPopup, SessionPlanPopup } from "@/components/plan-block";
import { MermaidOverlay } from "@/components/session-overlay";
import { SelectionToolbar } from "@/components/selection-toolbar";
import { CitationCommentPopover } from "@/components/citation-comment-popover";
import { SideThreadBody, SideThreadPanel, SideThreadPopover } from "@/components/side-thread";
import type { useChatSession } from "@/components/session";
import type { useChatOverlays } from "./use-chat-overlays";
import type { useChatCitations } from "./use-chat-citations";
import type { useChatSideThread } from "./use-chat-side-thread";

type Side = ReturnType<typeof useChatSideThread>;

/** The floating side-conversation popover (docked mode renders in the right panel instead). */
export function SideThreadPopoverView({ chatId, side, composer, dockAnchor }: {
	chatId: string;
	side: Side;
	/** Stable callbacks: the popover re-anchors whenever their identity changes. */
	composer: () => HTMLElement | null;
	dockAnchor: () => HTMLElement | null;
}) {
	const { sideThread, sideDictationFor, expandSideThread, floatSideThread, closeSideThread, goToCurrentSideStep, popoverProps } = side;
	return (
		<>
			{sideThread.state?.mode === "popover" && (
				<SideThreadPopover
					{...popoverProps}
					state={sideThread.state}
					chatId={chatId}
					draft={sideThread.draftFor(sideThread.state.threadId)}
					readDraft={sideThread.draftFor.bind(null, sideThread.state.threadId)}
					dictation={sideDictationFor(sideThread.state.threadId)}
					onDraftChange={sideThread.saveDraft.bind(null, sideThread.state.threadId)}
					composer={composer}
					dockAnchor={dockAnchor}
					onAsk={(text, retry) => sideThread.ask(text, retry, sideThread.state!.threadId)}
					onStop={sideThread.stop}
					onExpand={expandSideThread}
					onFloat={floatSideThread}
					onClose={closeSideThread}
					onCurrentStep={goToCurrentSideStep}
				/>
			)}
		</>
	);
}

/** The docked side-conversation body, mounted inside the right panel's native slot. */
export function SideThreadPanelView({ chatId, side }: { chatId: string; side: Side }) {
	const { sideThread, sideDictationFor, expandSideThread, floatSideThread, closeSideThread, goToCurrentSideStep } = side;
	if (sideThread.state?.mode !== "panel") return null;
	return (
		<SideThreadPanel>
			<SideThreadBody
				key={sideThread.state.threadId}
				state={sideThread.state}
				chatId={chatId}
				draft={sideThread.draftFor(sideThread.state.threadId)}
				readDraft={sideThread.draftFor.bind(null, sideThread.state.threadId)}
				dictation={sideDictationFor(sideThread.state.threadId)}
				onDraftChange={sideThread.saveDraft.bind(null, sideThread.state.threadId)}
				onAsk={(text, retry) => sideThread.ask(text, retry, sideThread.state!.threadId)}
				onStop={sideThread.stop}
				onExpand={expandSideThread}
				onFloat={floatSideThread}
				onClose={closeSideThread}
				onCurrentStep={goToCurrentSideStep}
			/>
		</SideThreadPanel>
	);
}

/** The session Plan popup's state (useSessionPlanOpening) and its node links. */
export interface ChatPlanPopup {
	open: boolean;
	restored: boolean;
	close: () => void;
	nodeLink: (nodeId: string) => { href: string; label: string } | undefined;
	followNode: (href: string, docked: boolean) => void;
	onDockChange: (docked: boolean) => void;
}

/** The session-scoped focuses and popovers mounted inside the surface boundary. */
export function ChatSurfaceOverlays({ surfaceTarget, overlays, plan, messages, citations, selectionActions, composerInputRef, onSend }: {
	surfaceTarget: ReturnType<typeof usePageSurfaceBoundary>;
	overlays: Pick<ReturnType<typeof useChatOverlays>, "mermaidFocus" | "setMermaidFocus" | "figureFocus" | "setFigureFocus">;
	plan: ChatPlanPopup;
	messages: ReturnType<typeof useChatSession>["messages"];
	citations: Pick<ReturnType<typeof useChatCitations>, "transcriptElement" | "citationEdit" | "setCitationEdit" | "citeInput">;
	selectionActions: React.ComponentProps<typeof SelectionToolbar>["actions"];
	composerInputRef: React.RefObject<HTMLDivElement | null>;
	onSend: () => void;
}) {
	const { mermaidFocus, setMermaidFocus, figureFocus, setFigureFocus } = overlays;
	const { transcriptElement, citationEdit, setCitationEdit, citeInput } = citations;
	return (
		<>
			{/* The session-scoped focuses (chrome-melt wave, 2026-09-19): mounted
			    INSIDE the session area — absolute inset-0 siblings of the scroller,
			    so they own the area below the drag bar, right of the sidebar, and
			    the top bar stays sharp + draggable while a focus is open. */}
			<SurfaceRegion target={surfaceTarget}>
			{mermaidFocus !== null && (
				<MermaidOverlay chart={mermaidFocus} onClose={() => setMermaidFocus(null)} />
			)}
			{figureFocus !== null && (
				<MermaidOverlay
					{...figureFocus}
					onClose={() => setFigureFocus(null)}
				/>
			)}
			{plan.open && (surfaceTarget
				? <SessionPlanPopup pageTarget={surfaceTarget} restored={plan.restored} messages={messages} onClose={plan.close} nodeLink={plan.nodeLink} onFollowNode={plan.followNode} onDockChange={plan.onDockChange} />
				: <PlanPopup messages={messages} onClose={plan.close} nodeLink={plan.nodeLink} onFollowNode={plan.followNode} />)}
			<SelectionToolbar viewport={transcriptElement} pageTarget={surfaceTarget} actions={selectionActions} />
			{citationEdit && (
				<CitationCommentPopover
					key={`${citationEdit.start}:${citationEdit.link}`}
					target={citationEdit}
					transcript={transcriptElement}
					composer={() => citationEdit.input?.isConnected ? citationEdit.input : citeInput()}
					onClose={() => setCitationEdit(null)}
					onSend={() => {
						const input = citationEdit.input?.isConnected ? citationEdit.input : citeInput();
						if (input === composerInputRef.current) onSend();
						else if (input) requestAnimationFrame(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
					}}
				/>
			)}
			</SurfaceRegion>
		</>
	);
}
