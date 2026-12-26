"use client";

import { Hint } from "@/components/ui/hint";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SurfaceRegion, usePageSurfaceBoundary, useSurfaceChromeStyle } from "./plugin-surfaces";
import { RightPanelRegion, RightPanelRevealButton } from "./right-panel";
import { DumbbellIcon } from "lucide-react";
import { GraphView } from "@/components/graph-view";
import { MinimalHome } from "@/components/minimal-home";
import { SetupDialog } from "@/components/setup-dialog";
import { ComposerActions, NodePickerControl } from "@/components/composer-actions";
import { useModelSetup } from "@/components/setup-cta";
import { useStartGate } from "@/components/use-start-gate";
import { DictationBar, joinDictation, useDictation } from "@/components/dictation";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { SidebarToggle, SidebarToggleSpacer } from "@/components/sidebar";
import { StatsBar } from "@/components/stats-bar";
import { OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { ChosenDocumentsSummary, useDocumentMeasurements, useHomeDocuments } from "@/components/session-documents";
import { measureComposerOrigin, TopicSplitOverlay, type ComposerOriginRect } from "@/components/topic-split-overlay";
import { cn } from "@/lib/utils";
import { Composer } from "@/components/composer";
import { SessionStarter } from "@/components/start-session";
import type { CaptureClipboardSubmission } from "./plugin-submission-adapters";
import type { TurnUsage } from "@/src/core";
import { STYLE_GONE_MESSAGE, TeachingStylePicker, useTeachingStyles } from "@/components/teaching-style-picker";
import { StudyTimeOverlay } from "@/components/study-time-overlay";

const TOP_ROW = "pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 px-3 py-2";

/**
 * Home — the knowledge graph is the main view, full-bleed edge to edge
 * (owner, graph-view round 1): the canvas owns the whole column, running
 * under the header and the new-session dock, both of which float over it
 * with no gradient scrims. Sessions live in the toggleable sidebar.
 */
const NO_DOCUMENTS: readonly File[] = [];

export function Home({
	initialConfigured,
	rendering = true,
}: {
	initialConfigured: boolean;
	/** GRAPH RENDERING off (owner, 2026-10-06): the home's main view is
	 * the chains view, not the canvas. Read server-side per navigation —
	 * changing the setting applies on the next visit home. */
	rendering?: boolean;
}) {
	const controller = useOptionalInteractionLayers();
	const modeSwitch = useRef<HTMLDivElement>(null);
	const modeHighlight = useRef<HTMLSpanElement>(null);
	const modeHighlightReady = useRef(false);
	const router = useRouter();
	const pathname = usePathname();
	const bodyRef = useRef<HTMLDivElement>(null);
	const frameRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLElement>(null);
	const surfaceTarget = usePageSurfaceBoundary({ active: pathname === "/", viewKey: "/", bodyRef, frameRef, panelRef, panelView: ["home"] });
	const chromeStyle = useSurfaceChromeStyle(surfaceTarget);
	const [topic, setTopic] = useState("");
	/* The topic MIRROR ("nothing gets lost" round, 2026-10-01 — same
	 * mechanics as the chat composer, owner's consistency ruling): a
	 * dictation flush lands via setState, invisible to a closure that
	 * waited through `await finish()`. Kept current at every write. */
	const topicRef = useRef("");
	// First-run gate (model-slots wave, owner 2026-09-20): chats cannot
	// start until the user has picked all three slots — no defaults for
	// 33 providers. The dock shows the CTA while unconfigured; submitting
	// a topic opens the setup dialog WITH THE DRAFT PRESERVED (Save
	// stores slots only; the learner sends the message themselves).
	const modelSetup = useModelSetup(initialConfigured);
	const { configured, providerNeeded } = modelSetup;
	const [setupOpen, setSetupOpen] = useState(false);
	const openSetup = useCallback(() => setSetupOpen(true), []);
	// Voice dictation (STT wave, 2026-09-17): finals append at the end of the
	// topic draft; the strip lives in the stats bar's middle slot.
	const dictation = useDictation({
		// Ref-first: the join reads the mirror so the send resuming after
		// `await finish()` sees the dictated tail.
		append: (t) => {
			const v = joinDictation(topicRef.current, t);
			topicRef.current = v;
			setTopic(v);
		},
	});
	const [busy, setBusy] = useState(false);
	const [studyTimeOpen, setStudyTimeOpen] = useState(false);
	const startingRef = useRef<AbortController | null>(null);
	useLayoutEffect(() => () => startingRef.current?.abort(), []);
	const starterRef = useRef(new SessionStarter());
	const [startError, setStartError] = useState(false);
	const [styleGone, setStyleGone] = useState(false);
	/* Run end focuses the topic input (owner, 2026-10-01): the hands are on
	 * the keyboard from the stop. Falling edge only; this surface's only
	 * dictation target IS this textarea, so no case-split is needed. */
	const topicInputRef = useRef<HTMLDivElement>(null);
	const dictationWasActiveRef = useRef(false);
	useEffect(() => {
		if (dictation.active) {
			dictationWasActiveRef.current = true;
		} else if (dictationWasActiveRef.current) {
			dictationWasActiveRef.current = false;
			if (isInteractionScopeEligible(topicInputRef.current, controller)) topicInputRef.current!.focus();
		}
	}, [dictation.active, controller]);

	/* PRACTICE MODE (owner, 2026-10-04): the graph composer's teach |
	 *  practice switch — practice creates a kind:"practice" session and
	 *  may carry proposition picks from the chain table (the chip above
	 *  the composer opens the picker; the picks seed the opening prompt).
	 *  Not enforcing any input format — the picks are a convenience. */
	const [mode, setMode] = useState<"teach" | "practice">("teach");
	useLayoutEffect(() => {
		const root = modeSwitch.current;
		const marker = modeHighlight.current;
		const selected = root?.querySelector<HTMLElement>(`[data-home-mode-option="${mode}"]`);
		if (!root || !marker || !selected) return;
		const move = () => {
			if (!modeHighlightReady.current) marker.style.transition = "none";
			marker.style.transform = `translateX(${selected.offsetLeft}px)`;
			marker.style.width = `${selected.offsetWidth}px`;
			if (!modeHighlightReady.current) {
				void marker.offsetWidth;
				marker.style.transition = "";
				modeHighlightReady.current = true;
			}
		};
		move();
		const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(move);
		observer?.observe(root);
		observer?.observe(selected);
		return () => observer?.disconnect();
	}, [mode]);
	const teachingStyles = useTeachingStyles(mode === "teach");
	const styleId = teachingStyles.styleId;
	const passStartGate = useStartGate(modelSetup, teachingStyles, openSetup);
	const { documents, documentsRef, setDocuments: applyDocuments, removeDocuments } = useHomeDocuments();
	const docMeasurements = useDocumentMeasurements(mode === "teach" ? documents : NO_DOCUMENTS);
	const composerShellRef = useRef<HTMLDivElement>(null);
	const splitButtonRef = useRef<HTMLButtonElement>(null);
	const summaryButtonRef = useRef<HTMLButtonElement>(null);
	const splitOpenerRef = useRef<"inline" | "menu">("inline");
	const splitFilesRef = useRef<File[]>([]);
	const restoreSplitFocusRef = useRef(false);
	const [splitOpen, setSplitOpen] = useState(false);
	const [splitOrigin, setSplitOrigin] = useState<ComposerOriginRect | null>(null);
	const openTopicSplit = useCallback((source: "inline" | "menu") => {
		if (documentsRef.current.length === 0 || splitOpen) return;
		splitOpenerRef.current = source;
		splitFilesRef.current = documentsRef.current.slice();
		setSplitOrigin(measureComposerOrigin(composerShellRef.current));
		setSplitOpen(true);
	}, [documentsRef, splitOpen]);
	const handleTopicSplitClosed = useCallback((committed: boolean) => {
		const committedFiles = splitFilesRef.current;
		splitFilesRef.current = [];
		if (committed) {
			restoreSplitFocusRef.current = false;
			setSplitOpen(false);
			removeDocuments(committedFiles);
			return;
		}
		restoreSplitFocusRef.current = true;
		setSplitOpen(false);
	}, [removeDocuments]);
	useEffect(() => {
		if (splitOpen || !restoreSplitFocusRef.current) return;
		restoreSplitFocusRef.current = false;
		const preferred = splitOpenerRef.current === "inline" ? splitButtonRef.current : summaryButtonRef.current;
		const target = preferred?.isConnected ? preferred : summaryButtonRef.current ?? topicInputRef.current;
		target?.focus({ preventScroll: true });
	}, [splitOpen]);
	const [practiceProps, setPracticeProps] = useState<{ id: string; name: string; statement: string }[]>([]);
	const [chainSelectOpen, setChainSelectOpen] = useState(false);
	// The chain table is CONTROLLED off this id set (the lifted pick).
	const pickedIds = useMemo(() => new Set(practiceProps.map((p) => p.id)), [practiceProps]);

	/* FINISH DICTATION FIRST (owner, 2026-10-01): Enter may arrive while a
	 * run is live with the topic still deferred in the run's buffer — stop
	 * the run, let the last finals land, THEN read the REF mirror (not the
	 * state closure) and run. Applies before the setup/key guards too, so
	 * an intercepted draft is the complete one. */
	const start = (captureImages?: CaptureClipboardSubmission) => {
		if (!dictation.active) {
			void begin(captureImages);
			return;
		}
		// The recorder displays its error; do not start a session with a partial draft.
		void dictation.finish().then(() => begin(captureImages), () => {});
	};
	const begin = async (captureImages?: CaptureClipboardSubmission) => {
		if (startingRef.current) return;
		const t = topicRef.current.trim();
		const files = captureImages?.().files ?? [];
		if (!t && !files.length) return;
		const start = new AbortController();
		startingRef.current = start;
		setBusy(true);
		setStartError(false);
		setStyleGone(false);
		const ready = await passStartGate(mode === "teach", start.signal, () => setBusy(false));
		if (!ready) {
			startingRef.current = null;
			setBusy(false);
			return;
		}
		try {
			// The map context (owner, 2026-10-04): picks in EITHER mode ride
			// the CREATION as graphContext — the server writes a
			// graph-context marker as message[0] (a separate custom message
			// before the learner's first user message, propositions + the
			// chains among them); the prompt stays the learner's own words.
			const sentDocuments = mode === "teach" ? documentsRef.current.slice() : [];
			const target = await starterRef.current.start({
				title: t,
				...(mode === "practice" ? { kind: "practice" } : ready.styleId ? { styleId: ready.styleId } : {}),
				...(practiceProps.length > 0 ? { graphContext: { propositions: practiceProps } } : {}),
			}, fetch, JSON.stringify(ready.strong), files, start.signal, sentDocuments);
			start.signal.throwIfAborted();
			if (sentDocuments.length > 0) removeDocuments(sentDocuments);
			router.push(target);
		} catch {
			startingRef.current = null;
			setBusy(false);
			if (start.signal.aborted) return;
			if (ready.styleId && !(await teachingStyles.reload()).some((style) => style.id === ready.styleId)) {
				setStyleGone(true);
				return;
			}
			setStartError(true);
		}
	};

	return (
		<div ref={frameRef} data-page-frame="" className="flex h-dvh min-w-0">
			<div className="relative min-w-0 flex-1">
			{/* Window-drag strip (merged chrome, owner 2026-09-17): a dedicated
			    mask element, deliberately FIRST in the DOM. Electron's app-region
			    mask resolves by DOM order — a no-drag element subtracts only drag
			    regions that came EARLIER in the tree — not by z-index, so the
			    header's old inline drag region (after <main>) re-added itself over
			    the graph chrome row's carve-out and the buttons dragged the window.
			    Placed first, every carved control (chrome row, node detail card,
			    the toggle) comes later and subtracts correctly. Pure mask: it
			    never needs to receive events — the mask routes the pixels. */}
			<div className="lh-drag absolute inset-x-0 top-0 h-13" aria-hidden="true" />

			{/* The main view — full-bleed (owner, graph-view round 1): no
			    padding on any side; it runs from the sidebar to the right edge
			    and from the bottom to the top, under everything else. With
			    rendering OFF (graph.rendering, owner 2026-10-06) it is the
			    MINIMAL HOME — a quiet knowledge-base summary + the graph
			    chrome's survivors; data, extraction, and the pick flow are
			    untouched, and the chain table stays behind its button. */}
			<div ref={bodyRef} data-page-main-body="" className="absolute inset-0 flex">
			<div className="relative min-w-0 flex-1">
			<main className="absolute inset-0">
				{rendering ? (
					<GraphView
						chainSelectOpen={chainSelectOpen}
						practiceSelection={pickedIds}
						onPracticeSelectionChange={setPracticeProps}
						onChainSelectClose={() => setChainSelectOpen(false)}
						onOpenStudyTime={() => setStudyTimeOpen(true)}
					/>
				) : (
					<MinimalHome
						chainSelectOpen={chainSelectOpen}
						practiceSelection={pickedIds}
						onPracticeSelectionChange={setPracticeProps}
						onChainSelectClose={() => setChainSelectOpen(false)}
						onOpenStudyTime={() => setStudyTimeOpen(true)}
					/>
				)}
			</main>

			{/* New session — same floating blob as the chat composer, docked
			    OVER the graph (no gradient: the graph runs clean under it to the
			    bottom edge). Matches chat.tsx's DOCK geometry (max-w-[46rem]
			    px-4) so nothing shifts when a session starts (owner). */}
			<div className="pointer-events-none absolute inset-x-0 bottom-0 pb-5">
				<div className="pointer-events-auto mx-auto w-full max-w-[46rem] px-4">
					{/* The pick bar (owner vision, 2026-10-04): the chain
					    table's selection is PERSISTENT — picked
					    propositions show here as a count + Clear in EITHER
					    mode (it survives mode switches; only a practice
					    send consumes it). Practice mode with nothing picked
					    shows the pick HINT so the affordance is discoverable;
					    teaching mode with nothing picked renders nothing. */}
					{providerNeeded && (
						<div data-testid="provider-needed-notice" className="lh-surface-subtle mb-2 rounded-lg p-3 text-sm text-foreground">
							<p>Connect an AI provider to start a session. Some providers require an API key.</p>
							<button type="button" data-testid="setup-cta" onClick={() => setSetupOpen(true)} className="mt-2 cursor-pointer text-sm font-medium underline underline-offset-2">Set up your models</button>
						</div>
					)}
					<ComposerActions
						picker={
							practiceProps.length > 0 || mode === "practice" ? (
								<NodePickerControl count={practiceProps.length} onOpen={() => setChainSelectOpen(true)} onClear={() => setPracticeProps([])} />
							) : undefined
						}
						setup={!configured && !providerNeeded ? (
							<button
								type="button"
								data-testid="setup-cta"
								onClick={() => setSetupOpen(true)}
								data-glass="control" className="rounded-sm border border-border bg-card px-3 py-1.5 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground/50 hover:bg-accent cursor-pointer"
							>
								Set up your models
							</button>
						) : null}
					/>
					{startError && <p role="alert" className="mb-2 text-sm text-destructive">{OPENING_PROMPT_FAILURE}</p>}
					{styleGone && <p role="alert" data-testid="teaching-style-gone" className="mb-2 text-sm text-destructive">{STYLE_GONE_MESSAGE}</p>}
					{mode === "teach" && <TeachingStylePicker styles={teachingStyles.styles} hiddenBuiltins={teachingStyles.hiddenBuiltins} loaded={teachingStyles.loaded} selectedId={styleId} onSelect={teachingStyles.select} reload={teachingStyles.reload} />}
					<div
						ref={composerShellRef}
						data-attachment-composer=""
						data-glass="panel"
						aria-hidden={splitOpen || undefined}
						inert={splitOpen || undefined}
						style={splitOpen ? { opacity: 0 } : undefined}
						className="rounded-2xl border bg-card shadow-lg"
					>
						<Composer
							inputRef={topicInputRef}
							value={topic}
							onChange={(value) => {
								topicRef.current = value;
								setTopic(value);
							}}
							onSend={start}
							onStop={() => {}}
							busy={false}
							starting={busy}
							canSend={!!topic.trim() || dictation.active}
							submitLabel="Start session"
							sourceDocuments={mode === "teach" ? { documents, onFiles: applyDocuments } : undefined}
							documentSummarySlot={mode === "teach" && documents.length > 0 ? (
								<ChosenDocumentsSummary
									documents={documents}
									onRemove={(file) => applyDocuments(documents.filter((f) => f !== file))}
									buttonRef={summaryButtonRef}
									fallbackFocusRef={topicInputRef}
									disabled={busy || splitOpen}
									belowThresholdAction={!docMeasurements.suggested ? {
										label: "Split into topics",
										onClick: () => openTopicSplit("menu"),
									} : undefined}
								/>
							) : undefined}
							documentActionSlot={mode === "teach" && docMeasurements.suggested ? (
								<>
									<span data-testid="topic-split-volume" className="hidden font-ui text-xs tabular-nums text-muted-foreground sm:inline">
										{docMeasurements.volumeLabel}
									</span>
									<button
										ref={splitButtonRef}
										type="button"
										data-testid="split-into-topics"
										aria-expanded={splitOpen}
										aria-haspopup="dialog"
										disabled={busy}
										onClick={() => openTopicSplit("inline")}
										className="h-9 shrink-0 cursor-pointer rounded-md px-2 font-ui text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default disabled:opacity-50"
									>
										Split into topics
									</button>
								</>
							) : undefined}
							onEscape={dictation.active ? dictation.cancel : undefined}
							placeholder={mode === "practice" ? "What do you want to practice?" : "What do you want to learn?"}
							autoFocus
						/>
					</div>
					{/* Same as the chat view's under-composer stats bar (owner) — no
					    session yet, so the LEFT side renders nothing (wave 7 sweep)
					    while the RIGHT keeps the strong-slot control (fix wave: the
					    pills write /api/settings/models). */}
					<StatsBar
						dictationSlot={<DictationBar dictation={dictation} disabled={busy} />}
						turns={[] as TurnUsage[]}
						leadingSlot={
							<div ref={modeSwitch} className="relative flex h-7 items-center rounded-full border border-border lh-surface-floating p-0.5 shadow-xs" role="radiogroup" aria-label="Session type" data-testid="home-mode-switch">
								<span ref={modeHighlight} data-home-mode-highlight="" aria-hidden="true" className="pointer-events-none absolute inset-y-0.5 left-0 rounded-(--lh-radius-pill) bg-accent shadow-xs transition-[transform,width] duration-(--lh-duration-180) ease-(--lh-ease) motion-reduce:transition-none" />
								{(["teach", "practice"] as const).map((m) => {
									const selected = mode === m;
									return <Hint key={m} label={m === "teach" ? "Learn a topic with a teacher." : "Work through practice problems."} side="top"><button type="button" role="radio" aria-checked={selected} data-testid={`home-mode-${m}`} data-home-mode-option={m} data-icon={m === "practice" ? "start" : undefined} onClick={() => { setMode(m); if (m === "practice") applyDocuments([]); }} className={cn("lh-pill relative z-10 flex [--bw:0px] [--pill:1.375rem] items-center justify-center gap-1.5 text-xs font-medium transition-[background-color,color,scale] duration-(--lh-duration) ease-(--lh-ease) active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 cursor-pointer focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none", selected ? "text-foreground font-semibold" : "text-muted-foreground hover:bg-muted/30 hover:text-foreground")}>
										{m === "practice" ? <DumbbellIcon aria-hidden="true" /> : null}<span>{m === "teach" ? "Teach" : "Practice"}</span>
									</button></Hint>;
								})}
							</div>
						}
					/>
				</div>
			</div>

			{/* Match the header's geometry and paint order over the composer,
			    without raising the trigger above native graph overlays. */}
			{rendering && (
				<div className={TOP_ROW}>
					<SidebarToggleSpacer />
				</div>
			)}
			</div>
			<SurfaceRegion target={surfaceTarget} />
			</div>
			{/* Floating host chrome stays outside page-content coverage, after
			    the region at the same owned-surface rank. The drag mask remains
			    first so later controls retain their Electron no-drag carve-outs. */}
			<header style={chromeStyle} className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 px-3 py-2">
				<div className="pointer-events-auto">
					<SidebarToggle />
				</div>
				<RightPanelRevealButton target={surfaceTarget} floating />
			</header>
			</div>
			<RightPanelRegion regionRef={panelRef} />

			{/* First-run setup (unconfigured): the CTA's target and the send
			    interception's landing surface — stage 1 is the self-contained
			    first-key screen (zero-keys wave); Save never sends — the
			    draft stays for the learner to send (owner 2026-10-09). */}
			<TopicSplitOverlay
				open={splitOpen}
				files={documents}
				instructions={topic}
				styleId={teachingStyles.startStyleId}
				origin={splitOrigin}
				getOriginRect={() => measureComposerOrigin(composerShellRef.current)}
				onModelsNeeded={openSetup}
				onCloseComplete={handleTopicSplitClosed}
			/>
			<SetupDialog
				open={setupOpen}
				onClose={() => setSetupOpen(false)}
				onDone={() => {
					setSetupOpen(false);
					// Save only saves: the draft waits in the composer.
				}}
				/>
			<StudyTimeOverlay open={studyTimeOpen} onClose={() => setStudyTimeOpen(false)} />
		</div>
	);
}
