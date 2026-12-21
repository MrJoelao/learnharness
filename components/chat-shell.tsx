import type { ReactNode, RefObject } from "react";
import { ChatSessionComposer } from "@/components/composer";
import { JobsContext } from "@/components/jobs-context";
import { NotesPanel } from "@/components/notes-panel";
import { NotesProvider, type NotesController } from "@/components/notes-state";
import { CitationActionsContext } from "@/components/citation-chip";
import { SessionMermaidContext } from "@/components/session-overlay";
import { ChatWidgetsContext } from "@/components/widgets/inline-widget";
import { SetupDialog } from "@/components/setup-dialog";
import { RightPanelRegion } from "./right-panel";
import { SideThreadPanelView } from "./chat-floating-views";
import { ChatActionsContext } from "./chat-actions-context";
import type { useChatSideThread } from "./use-chat-side-thread";
import type { usePageSurfaceBoundary } from "./plugin-surfaces";
import type { useLearnerImageClipboard } from "./learner-image-clipboard";

type Provided<T> = T extends React.Context<infer V> | React.ProviderExoticComponent<infer V> ? V : never;
type Side = ReturnType<typeof useChatSideThread>;

/** The session's context providers and the BYOK setup dialog (one mount serves the persistent
 *  CTA, the refused-send interception, and the job cards' deep-link; Save keeps the draft in
 *  the composer — it never sends, and Esc keeps it too, owner ruling 2026-10-09). */
export function ChatProviders({ notes, actions, widgets, mermaid, jobs, citations, setupOpen, onSetupClose, children }: {
	notes: NotesController;
	actions: NonNullable<Provided<typeof ChatActionsContext>>;
	widgets: Provided<typeof ChatWidgetsContext>;
	mermaid: NonNullable<Provided<typeof SessionMermaidContext>>;
	jobs: Provided<typeof JobsContext>;
	citations: Provided<typeof CitationActionsContext>;
	setupOpen: boolean;
	onSetupClose: () => void;
	children: ReactNode;
}) {
	return (
		<NotesProvider controller={notes}>
			<ChatActionsContext.Provider value={actions}>
				<ChatWidgetsContext.Provider value={widgets}>
					<SessionMermaidContext.Provider value={mermaid}>
						<JobsContext.Provider value={jobs}>
							<CitationActionsContext.Provider value={citations}>{children}</CitationActionsContext.Provider>
						</JobsContext.Provider>
					</SessionMermaidContext.Provider>
				</ChatWidgetsContext.Provider>
				<SetupDialog open={setupOpen} onClose={onSetupClose} onDone={onSetupClose} />
			</ChatActionsContext.Provider>
		</NotesProvider>
	);
}

/** The docked side-thread panel (or the plugin's native panel target) beside the transcript, and the notes panel. */
export function ChatRightPanel({ chatId, side, surfaceTarget, regionRef, notesEnabled }: {
	chatId: string;
	side: Side;
	surfaceTarget: ReturnType<typeof usePageSurfaceBoundary>;
	regionRef: RefObject<HTMLElement | null>;
	notesEnabled: boolean;
}) {
	const state = side.sideThread.state;
	const docked = state?.mode === "panel" ? state : undefined;
	return (
		<>
			<RightPanelRegion regionRef={regionRef} onNativeClose={side.closeSideThread} onNativeFloat={side.floatSideThread} nativeTarget={surfaceTarget}
				nativeThread={docked ? { threadId: docked.threadId, segmentId: docked.segmentId } : undefined}
				nativeRestored={state?.restored} native={!!docked && <SideThreadPanelView chatId={chatId} side={side} />} />
			{notesEnabled && <NotesPanel />}
		</>
	);
}

type ComposerProps = React.ComponentProps<typeof ChatSessionComposer>;

/** The chat composer riding the dock. Stop aborts ANY in-flight turn (stream-reattach wave):
 *  the square renders while a reattached/wake turn runs too. `nextProblem` is the practice
 *  pause affordance — the placeholder IS the hint, exactly where Enter-on-empty applies. */
export function ComposerSlot({ composer, clipboard, dictation, nextReady }: {
	composer: Omit<ComposerProps, "clipboard" | "dictationActive" | "onEscape" | "nextProblem" | "placeholder">;
	clipboard: ReturnType<typeof useLearnerImageClipboard> | undefined;
	dictation: { active: boolean; cancel: () => void };
	nextReady: boolean;
}) {
	return (
		<ChatSessionComposer
			{...composer}
			clipboard={clipboard}
			dictationActive={dictation.active}
			onEscape={dictation.active ? dictation.cancel : undefined}
			nextProblem={nextReady}
			placeholder={nextReady ? "Ask anything, or press Enter for the next one." : undefined}
		/>
	);
}
