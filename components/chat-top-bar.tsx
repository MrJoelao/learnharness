import { useEffect, useRef } from "react";
import Link from "next/link";
import { studyGroupLabel, type StudyGroupView } from "@/components/study-group";
import { RightPanelRevealButton } from "./right-panel";
import { Hint } from "@/components/ui/hint";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { latestTree } from "@/components/plan-block";
import { ArchiveIcon, ChevronLeftIcon, ChevronRightIcon, DumbbellIcon, WaypointsIcon } from "lucide-react";
import type { SessionReference, SourceDocumentRef } from "@/src/core";
import { SourcesChip } from "@/components/sources-panel";
import { NotesChip } from "@/components/notes-panel";
import { TopBar } from "@/components/top-bar";
import { PluginSessionTopBarActions } from "@/components/plugin-chrome";
import { PhaseChip } from "@/components/phase-divider";
import { CoverageRing } from "@/components/extraction-coverage";
import { phaseTimeline } from "@/src/core";
import type { useChatTitle } from "./use-chat-title";
import type { usePageSurfaceBoundary } from "./plugin-surfaces";
import type { useOptionalInteractionLayers } from "./interaction-layers";

/** Which edges of a horizontally scrolling strip still hide content. */
export function chipFadeEdges(scrollLeft: number, clientWidth: number, scrollWidth: number): { start: boolean; end: boolean } {
	return { start: scrollLeft > 1, end: scrollLeft + clientWidth < scrollWidth - 1 };
}

/** Fade the strip's edges only where content overflows, so the last chip is never faded once fully scrolled. */
function useChipFade() {
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		const update = () => {
			const { start, end } = chipFadeEdges(el.scrollLeft, el.clientWidth, el.scrollWidth);
			el.style.setProperty("--fade-start", start ? "1rem" : "0px");
			el.style.setProperty("--fade-end", end ? "1rem" : "0px");
		};
		update();
		el.addEventListener("scroll", update, { passive: true });
		const observer = new ResizeObserver(update);
		observer.observe(el);
		for (const child of el.children) observer.observe(child);
		return () => {
			el.removeEventListener("scroll", update);
			observer.disconnect();
		};
	}, []);
	return ref;
}

type TitleState = ReturnType<typeof useChatTitle>;
type TopBarActions = React.ComponentProps<typeof PluginSessionTopBarActions>;

export function ChatTopBar({
	chatId, kind, surfaceTarget, controller, titleState, planTree, planOpen, openPlan, closePlan, coverageTick, phases,
	sourceDocuments, initialReferences, studyGroup, dormant, isArchived, notesEnabled, actionContext, captureActionContext, refreshPluginActions,
}: {
	chatId: string;
	kind: "teach" | "practice";
	surfaceTarget: ReturnType<typeof usePageSurfaceBoundary>;
	controller: ReturnType<typeof useOptionalInteractionLayers>;
	titleState: TitleState;
	planTree: ReturnType<typeof latestTree>;
	planOpen: boolean;
	openPlan: () => void;
	closePlan: () => void;
	coverageTick: number;
	phases: ReturnType<typeof phaseTimeline>;
	sourceDocuments?: readonly SourceDocumentRef[];
	initialReferences: SessionReference[];
	studyGroup: StudyGroupView | null;
	/** Nothing has run yet: no coverage and no phase to report. */
	dormant: boolean;
	isArchived: boolean;
	notesEnabled: boolean;
	actionContext: TopBarActions["readContext"];
	captureActionContext: TopBarActions["captureContext"];
	refreshPluginActions: TopBarActions["refreshRef"];
}) {
	const chipsRef = useChipFade();
	const { titleText, renaming, setRenaming, titleDraft, setTitleDraft, titleInputRef, commitRename } = titleState;
	return (
		<>
		<TopBar
			companionReveal={<RightPanelRevealButton target={surfaceTarget} />}
			// While renaming the bar is NOT a drag surface: app-region:drag
			// would eat the mousedown, so click-to-escape (below) could
			// never fire. Rename mode is interactive mode (owner ask) —
			// TopBar's one escape hatch.
			drag={!renaming}
			onMouseDown={(e) => {
				// Escape hitbox: any mousedown outside the input itself blurs
				// it, running the existing onBlur commit path. The input is
				// shrink-to-fit (field-sizing), so the rest of the bar is
				// this spacer + inert chips — all click-to-exit (owner ask).
				if (renaming && e.target !== titleInputRef.current) titleInputRef.current?.blur();
			}}
		>
			{renaming ? (
				<>
					<input
						ref={titleInputRef}
						value={titleDraft}
						onChange={(e) => setTitleDraft(e.target.value)}
						onKeyDown={(e) => {
							if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
							if (e.key === "Enter") void commitRename(titleDraft);
							// stopPropagation claims the Esc (keyboard wave A):
							// closing rename must not also abort a turn.
							else if (e.key === "Escape") {
								controller?.claimEscape(e);
								e.stopPropagation();
								setRenaming(false);
							}
						}}
						onBlur={() => void commitRename(titleDraft)}
						spellCheck={false}
						data-plugin-chrome-title
						aria-label="Session title"
						title="Rename this session"
						className="lh-no-drag min-w-30! max-w-[70%] shrink bg-transparent font-title text-3xl tracking-tight caret-current outline-none [field-sizing:content]"
					/>
					{/* flex-1 spacer during rename too, so the chips stay at
					    the right edge; clicks here commit via the header
					    mousedown handler. */}
					<div className="min-w-4 flex-1" aria-hidden="true" />
				</>
			) : (
			<>
				<Hint
					// F2 renames (registry) — surfaced on the hover.
					label="Rename session"
					action="rename-session"
					side="bottom"
				>
<button
					type="button"
												onClick={() => {
						setTitleDraft(titleText);
						setRenaming(true);
					}}
					data-plugin-chrome-title
					className="lh-no-drag -mx-1.5 min-w-30! shrink cursor-text truncate rounded-md px-1.5 text-left font-title text-3xl tracking-tight transition-colors hover:bg-accent"
				>
					{titleText}
					</button>
				</Hint>
					{/* flex-1 spacer: keeps the chips at the right edge AND stays a
					    drag surface (no carve-out) — the freed bar is grippable. */}
					<div className="min-w-4 flex-1" aria-hidden="true" />
			</>
			)}
			{/* The chip cluster scrolls sideways when the bar is too narrow
			    (390px); the title keeps its 120px floor. */}
			<div ref={chipsRef} data-testid="top-bar-chips" className="flex min-w-28 shrink items-center gap-3 overflow-x-auto overscroll-x-contain [mask-image:linear-gradient(to_right,transparent,black_var(--fade-start,0px),black_calc(100%-var(--fade-end,0px)),transparent)] [scrollbar-width:none]">
				{/* The plan chip (owner, plan-placement round): session-level
				    structure beside the phase chip — access to the full-DAG popup
				    at every width; the marginalia is the wide-screen glance view. */}
				{planTree && (
					<Hint label={planOpen ? "Close plan" : "Open the full plan"} side="bottom">
	<button
						type="button"
						data-testid="plan-chip"
						aria-haspopup="dialog"
						aria-expanded={planOpen}
						onClick={(e) => {
							blurAfterPointerClick(e);
							if (planOpen) closePlan(); else openPlan();
						}}
						data-icon="start"
						className={"lh-no-drag lh-pill flex shrink-0 cursor-pointer items-center gap-1.5 border text-xs font-medium transition-colors focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none " + (planOpen ? "border-primary/60 bg-accent text-foreground shadow-xs" : "border-border text-muted-foreground hover:text-foreground hover:bg-muted/30")}
					>
						<WaypointsIcon className="text-primary" aria-hidden />
						Plan
					</button>
	</Hint>
				)}
				{/* The extraction-coverage ring: how close this session is to its
				    next extraction run. Pulses while a run is in flight, vanishes
				    when the graph is off. Click → the exact numbers. Before the
				    phase label — the chips cluster right. */}
				{/* Practice (owner, 2026-10-04): the coverage ring hides —
			    practice never extracts, so an ever-filling ring with no
			    run behind it would lie. */}
				{kind !== "practice" && !dormant && <CoverageRing chatId={chatId} refreshKey={coverageTick} />}
				{/* Practice sessions: no phase arc — a quiet Practice tag
				    instead of the phase chip. */}
				{kind === "practice" ? (
					<span
						data-testid="phase-chip"
						data-phase="practice"
						title="Session phase: Practice"
						aria-label="Session phase: Practice"
						className="pointer-events-none flex shrink-0 select-none items-center gap-1 text-xs font-medium uppercase tracking-wide text-muted-foreground font-mono"
					>
						<DumbbellIcon className="size-3" aria-hidden="true" />
						Practice
					</span>
				) : (
					!dormant && <PhaseChip phase={phases.at(-1) ?? "probe"} />
				)}
				<SourcesChip chatId={chatId} sourceDocuments={sourceDocuments} initialReferences={initialReferences} disabled={isArchived} />
				{notesEnabled && <NotesChip />}
			</div>
			<PluginSessionTopBarActions readContext={actionContext} captureContext={captureActionContext} refreshRef={refreshPluginActions} />
		</TopBar>
		{studyGroup && <StudyGroupBar group={studyGroup} />}
		</>
	);
}

const ARROW = "flex size-7 shrink-0 items-center justify-center rounded-md";

function SiblingArrow({ id, label, children }: { id: string | undefined; label: string; children: React.ReactNode }) {
	if (!id) return <span role="link" aria-label={label} aria-disabled="true" className={`${ARROW} text-muted-foreground/30`}>{children}</span>;
	return <Link href={`/chat/${id}`} aria-label={label} title={label} className={`${ARROW} text-muted-foreground hover:bg-accent hover:text-foreground`}>{children}</Link>;
}

/** The topic chat's place in its subject, with the way to its siblings. */
function StudyGroupBar({ group }: { group: StudyGroupView }) {
	return (
		<nav aria-label="Topics" data-testid="study-group-bar" className="flex shrink-0 items-center justify-center gap-2 border-b border-border px-3 py-1 text-xs text-muted-foreground">
			<SiblingArrow id={group.prevId} label="Previous topic"><ChevronLeftIcon aria-hidden="true" className="size-4" /></SiblingArrow>
			<span className="min-w-0 truncate text-foreground/80">{studyGroupLabel(group)}</span>
			<SiblingArrow id={group.nextId} label="Next topic"><ChevronRightIcon aria-hidden="true" className="size-4" /></SiblingArrow>
		</nav>
	);
}

export function ArchivedBanner({ restoring, onRestore }: { restoring: boolean; onRestore: () => void }) {
	return (
		<div data-testid="archived-chat-banner" className="flex items-center justify-between border-b border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
			<span className="flex items-center gap-2"><ArchiveIcon className="size-4" />This session is archived and read-only.</span>
			<button type="button" data-testid="restore-chat-banner-button" disabled={restoring} onClick={onRestore} className="rounded-md px-2.5 py-1 text-foreground hover:bg-accent disabled:opacity-50">
				{restoring ? "Restoring…" : "Restore"}
			</button>
		</div>
	);
}
