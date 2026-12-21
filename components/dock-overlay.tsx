"use client";

import { useRef, type RefObject } from "react";
import { useStickToBottomContext } from "use-stick-to-bottom";
import { ConversationScrollButton } from "@/components/ai-elements/conversation";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/hint";
import { StatsBar } from "@/components/stats-bar";
import { QueuedSteersBody } from "@/components/queued-steers";
import { ReadingThinkingField } from "@/components/reading-thinking";
import { useAppearance } from "@/components/settings/appearance";
import { pluginQuestionOccurrenceKey } from "@/src/core";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { DockBody, type DockBodyContext } from "./dock-body";
import { useDockExpansion, usePracticeFold, useRevealOnArrival, useRevealScroll } from "./dock-fold";
import { MARGIN_GAP, MARGIN_MIN_W, useBlockWidth, useDockPluginWidth, useDockReserve, useDockSizing, useDockWidths } from "./dock-layout";
import { openAfterDictation, useDockWheel, useEnterOpensCheck, useFoldScroll, useGrowthMute, type FoldReading, type Mutes } from "./dock-scroll";
import { useLatest } from "./use-latest";
import { useDockViewPublisher, useDockViewReaders } from "./dock-view-reader";
import type { DockOverlayProps } from "./dock-overlay-props";

export type { DockOverlayProps } from "./dock-overlay-props";
export { acceptsReserveOffer, shouldStampGeometryMute } from "./dock-layout";
export { probeArrivalExpanded, revealArrival } from "./dock-fold";

/** The composer/question DOCK is deliberately narrower (~46rem centered) than the transcript column. */
const DOCK = "mx-auto w-full max-w-[46rem] px-4";

function pendingIdOf(p: DockOverlayProps): string | null {
	if (p.pluginQuestion) return pluginQuestionOccurrenceKey(p.pluginQuestion.occurrence);
	return p.unreadablePlugin ? "unreadable-plugin-question" : p.pending?.key ?? null;
}

/** The dock shell's variant key: what the dock currently shows. A change morphs its height. */
function dockMode(p: DockOverlayProps, pendingId: string | null): string {
	if (p.pluginQuestion) return `plugin-question:${pendingId}`;
	if (p.unreadablePlugin) return "unreadable-plugin-question";
	if (p.pending) return `question:${p.pending.key}`;
	return p.practice ? `practice:${p.pluginPractice?.snapshot.problemId ?? p.practiceDraftKey ?? p.practice.toolCallId}` : "chat";
}

/** The fold machine: open/closed state, the teach-check reveal, the practice fold on send,
 *  Enter-opens-the-check, and the position-based fold listener on the transcript scroller. */
function useDockFoldMachine({ p, pendingId, ownsDock, blockRef, mutes }: {
	p: DockOverlayProps; pendingId: string | null; ownsDock: boolean; blockRef: RefObject<HTMLElement | null>; mutes: { current: Mutes };
}) {
	const controller = useOptionalInteractionLayers();
	const { isAtBottom, scrollToBottom, scrollRef } = useStickToBottomContext();
	const { expanded, setExpanded, setRevealed, atBottomRef, revealPending } = useDockExpansion({ pendingId, requiresReveal: p.requiresReveal, isAtBottom });
	const { expandIntentRef, suppressFoldDuringReveal } = useRevealScroll(scrollToBottom);
	useRevealOnArrival({ pendingId, requiresReveal: p.requiresReveal, atBottomRef, suppress: suppressFoldDuringReveal });
	const { applyFold, foldHeldRef, releaseReserveRef } = usePracticeFold({
		setExpanded, expanded, practiceId: p.practice?.toolCallId ?? null, practiceSubmissions: p.practiceSubmissions ?? 0, replyRunning: p.replyRunning ?? false, scrollToBottom,
	});
	const expandAndReveal = () => {
		setRevealed(true); // the teach-check invitation was accepted
		setExpanded(true);
		void suppressFoldDuringReveal();
	};
	const expandAndRevealRef = useLatest(expandAndReveal);
	const expandPractice = () => {
		applyFold("released");
		setExpanded(true);
		void suppressFoldDuringReveal();
	};
	useEnterOpensCheck({ waiting: (!!p.pending || !!p.pluginQuestion || p.unreadablePlugin) && !expanded, blockRef, controller, open: expandAndRevealRef });
	const reading = useLatest((): FoldReading => ({
		ownsDock, mutes: mutes.current,
		state: { expanded, held: foldHeldRef.current, atBottom: atBottomRef.current, expandIntent: expandIntentRef.current, revealGated: revealPending },
	}));
	useFoldScroll({ scrollRef, scrollToBottom, applyFold, setExpanded, reading });
	return { expanded, revealPending, expandAndReveal, expandAndRevealRef, expandPractice, releaseReserveRef, scrollRef };
}

/** The reading-thinking field: mounted while a teach-phase check waits, claiming dictated
 *  speech until the learner reveals the check. Rides the check answer on submit. */
function ReadingThinkingSlot({ p, expanded, revealPending, inputRef, open }: {
	p: DockOverlayProps; expanded: boolean; revealPending: boolean; inputRef: RefObject<HTMLDivElement | null>; open: { readonly current: () => void };
}) {
	if (!(p.pending || p.pluginQuestion) || !p.requiresReveal) return null;
	return (
		<ReadingThinkingField
			inputRef={inputRef}
			value={p.readingThinking}
			revision={p.readingThinkingRevision}
			onChange={p.onReadingThinking}
			onEscape={p.dictationCancel}
			onOpen={expanded ? undefined : () => openAfterDictation(() => open.current())}
			claim={revealPending}
		/>
	);
}

/** The plan marginalia: the bare diagram in the band's right flank, mounted only while a
 *  question owns the band. It FADES (never pops away) below MARGIN_MIN_W and when the dock folds. */
function PlanMarginalia({ p, dockW, visible }: { p: DockOverlayProps; dockW: number; visible: boolean }) {
	if (!(p.pending || p.pluginQuestion) || !p.plan) return null;
	return (
		<Hint label="Open the full plan" side="bottom">
			<button
				type="button"
				data-testid="plan-marginalia"
				onClick={p.onOpenPlan}
				style={{ left: `calc(50% + ${dockW / 2 + MARGIN_GAP}px)` }}
				className={`absolute bottom-5 right-4 top-0 cursor-pointer transition-[filter,opacity] duration-(--lh-duration-300) ease-out ${
					visible ? "pointer-events-auto opacity-100 blur-0" : "pointer-events-none opacity-0 blur-md"
				}`}
			>
				{p.plan}
			</button>
		</Hint>
	);
}

function SyncFailedAlert({ onRetry }: { onRetry: () => void }) {
	return (
		<div role="alert" className="mb-2 rounded-2xl border bg-card px-4 py-3 text-sm">
			Could not sync the saved session. <Button type="button" variant="ghost" onClick={onRetry}>Retry syncing</Button>
		</div>
	);
}

/**
 * The floating blob: ONE persistent shell, OVERLAID at the bottom of the column (a sibling of
 * the scroller, the use-stick-to-bottom pattern). Contents swap between the chat composer and
 * the question dock; the shell height morphs between variants. A spacer at the end of the
 * transcript holds the dock's flow-space (onReserve reports it).
 *
 * Decoupled from the flow, the fold is VISUAL ONLY: scroll up past COLLAPSE_DIST and the dock
 * folds into a slim bar; click it (or scroll back to the bottom) to re-expand. The question form
 * stays MOUNTED while collapsed so a half-made selection survives.
 */
export function DockOverlay(p: DockOverlayProps) {
	const pendingId = pendingIdOf(p);
	const ownsDock = !!p.pending || !!p.pluginQuestion || p.unreadablePlugin || !!p.practice;
	const mode = dockMode(p, pendingId);
	const mutes = useRef<Mutes>({ geometryAt: 0, growthAt: 0 });
	const blockRef = useRef<HTMLDivElement>(null);
	const fold = useDockFoldMachine({ p, pendingId, ownsDock, blockRef, mutes });
	const { expanded, revealPending, scrollRef } = fold;
	const readingInputRef = useRef<HTMLDivElement>(null);
	const readers = useDockViewReaders(p.viewReader);
	useDockViewPublisher({
		viewReader: p.viewReader, targets: p.viewTargets, mode, revealPending, readers, expanded, readingThinking: p.readingThinking,
		pluginQuestion: p.pluginQuestion, pluginDraft: p.pluginDraft, unreadablePlugin: p.unreadablePlugin, unavailableOccurrence: p.unavailableOccurrence,
		pending: p.pending, pluginPractice: p.pluginPractice, practice: p.practice,
	});

	const { blockW, rem } = useBlockWidth(blockRef, mutes);
	const adaptiveQuestions = useAppearance().appearance.adaptiveQuestions;
	const plugin = useDockPluginWidth({
		chatId: p.chatId, mode, pluginQuestion: p.pluginQuestion, pluginDraft: p.pluginDraft, unreadablePlugin: p.unreadablePlugin,
		hasPending: !!p.pending, pluginPractice: p.pluginPractice, pluginAvailable: p.pluginAvailable,
	});
	const widths = useDockWidths({
		blockW, rem, adaptive: adaptiveQuestions && !!p.pending && !p.pluginQuestion && !p.unreadablePlugin,
		adaptPlugin: adaptiveQuestions, offeredWidth: plugin.offeredWidth, expanded, revealPending,
	});
	const ownsDockRef = useLatest(ownsDock);
	const offer = useDockReserve({ onReserve: p.onReserve, ownsDockRef, releaseReserveRef: fold.releaseReserveRef, mutes });
	const dockRef = useRef<HTMLDivElement>(null);
	const refs = { blockRef, viewportRef: useRef<HTMLDivElement>(null), bodyRef: useRef<HTMLDivElement>(null), shellRef: useRef<HTMLDivElement>(null), contentRef: useRef<HTMLDivElement>(null) };
	const sbInset = useDockSizing({
		refs: { ...refs, dockRef }, scrollRef, mode, layoutKind: widths.questionLayout?.kind ?? "default", ownsDock, expanded,
		adaptedW: widths.adaptedW, baseW: widths.baseW, offer,
	});
	useGrowthMute(scrollRef, mutes);
	useDockWheel(blockRef, scrollRef);
	// The opening variant of a session appears instantly — the fade/rise is reserved for mid-session transitions.
	const initialModeRef = useRef(mode);

	const body: DockBodyContext = {
		expanded, revealPending, expandAndReveal: fold.expandAndReveal, expandPractice: fold.expandPractice, readers, readingRef: readingInputRef,
		widthPreference: { adapt: adaptiveQuestions, report: plugin.report },
		questionRegistration: plugin.questionRegistration, problemRegistration: plugin.problemRegistration,
		layoutRequest: widths.layoutRequest, onLayout: widths.setQuestionLayout,
	};
	return (
		<div className="pointer-events-none absolute inset-x-0 bottom-0" style={{ right: sbInset }}>
			<div data-glass="edge" className="h-24 bg-linear-to-t/oklch from-background via-background/85 to-transparent" />
			<div data-glass="dock" ref={blockRef} className="relative bg-background pb-5">
				<div ref={dockRef} data-dock-width={widths.adaptedW ?? undefined} className={DOCK} style={widths.adaptedW ? { maxWidth: widths.adaptedW } : undefined}>
					<div ref={refs.viewportRef} data-dock-viewport="" className="pointer-events-auto">
						<div ref={refs.bodyRef}>
							{p.setupCta}
							{p.reconciliation === "failed" && <SyncFailedAlert onRetry={p.onRetrySync} />}
							<QueuedSteersBody steers={p.queuedSteers} />
							<ReadingThinkingSlot p={p} expanded={expanded} revealPending={revealPending} inputRef={readingInputRef} open={fold.expandAndRevealRef} />
							<div ref={refs.shellRef} data-attachment-composer="" data-glass="panel" className="pointer-events-auto overflow-hidden rounded-2xl border bg-card shadow-lg">
								{p.preparationStatus}
								{/* Include descendant margins (notably practice thinking's bottom margin) in the natural content measurement. */}
								<div ref={refs.contentRef} key={mode} className={mode === initialModeRef.current ? "flow-root" : "flow-root dock-variant"}>
									<DockBody p={p} c={body} />
								</div>
							</div>
						</div>
					</div>
					<StatsBar
						portalHostRef={p.statsPortalHostRef}
						turns={p.turns}
						contextTokens={p.contextTokens}
						cliContextWindow={p.cliContextWindow}
						pricing={p.pricing}
						dictationSlot={p.dictationSlot}
						chatId={p.chatId}
						onModelChange={p.onModelChange}
					/>
					{/* The scroll-down disc anchors to the BLOCK's top edge, so it rides every height change live and never overlaps a dock element. */}
					<ConversationScrollButton className="pointer-events-auto bottom-full mb-2" />
				</div>
				<PlanMarginalia p={p} dockW={widths.dockW} visible={expanded && widths.flankW >= MARGIN_MIN_W} />
			</div>
		</div>
	);
}
