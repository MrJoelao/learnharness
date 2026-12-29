"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SurfaceRegion, usePageSurfaceBoundary, useSurfaceChromeStyle } from "./plugin-surfaces";
import { RightPanelRegion, RightPanelRevealButton } from "./right-panel";
import { Conversation, ConversationContent, ConversationEmptyState } from "@/components/ai-elements/conversation";
import { createTextDraft } from "@/components/text-draft";
import { SessionCreationComposer } from "@/components/session-creation-composer";
import { DictationBar, joinDictation, useDictation } from "@/components/dictation";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { SidebarToggle } from "@/components/sidebar";
import { SetupDialog } from "@/components/setup-dialog";
import { useModelSetup, ZeroKeysPill } from "@/components/setup-cta";
import { useStartGate } from "@/components/use-start-gate";
import { StatsBar } from "@/components/stats-bar";
import { ChainTableOverlay } from "@/components/chain-table.tsx";
import { ComposerActions, NodePickerControl } from "@/components/composer-actions";
import { OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { SessionStarter } from "@/components/start-session";
import { STYLE_GONE_MESSAGE, TeachingStylePicker, useTeachingStyles } from "@/components/teaching-style-picker";
import type { SourceDocumentsConfig } from "@/components/attach-files-button";
import type { CaptureClipboardSubmission } from "./plugin-submission-adapters";
import type { ChatSettings, GraphSnapshot } from "@/src/core";

/** The draft's pick set (owner round 10): the SAME shape the home pick
 *  bar lifts — resolved nodes as the learner SAW them at pick time. */
export type DraftPick = { id: string; name: string; statement: string };

/**
 * The sessionless draft view at /chat/new (owner, 2026-09-13): "+ New
 * session" opens THIS, never a created record — a session comes to exist
 * only when the learner sends the first message, and that message becomes
 * the session's title (the exact create-then-redirect contract the home
 * composer established). Visually identical to a fresh chat: same header
 * (title + probe chip), the same empty state, the same composer blob +
 * stats dock. The draft's model control binds the strong slot (the
 * new-session default); the created session is stamped from it
 * server-side (per-session models, owner 2026-09-28).
 */

const DOCK = "mx-auto w-full max-w-[46rem] px-4";

/**
 * Create, safely hand over the full opening draft, then return a short
 * /chat/<id> target. Storage/creation failures leave the caller's draft
 * intact. A per-composer starter reuses an already-created session on an
 * unchanged retry. The server stamps settings at birth; no settings PUT.
 */
export async function startDraftSession(
	text: string,
	fetchLike: typeof fetch,
	mode?: "practice",
	picks?: readonly DraftPick[],
	starter = new SessionStarter(),
	settingsIdentity?: string,
	folderId?: string | null,
	styleId?: string,
	files: readonly File[] = [],
	signal?: AbortSignal,
	sourceDocuments: readonly File[] = [],
): Promise<string | null> {
	const t = text.trim();
	if (!t && !files.length && !sourceDocuments.length) return null;
	// THE PICKS RIDE THE CREATE (owner round 10): a practice draft seeded
	// from the pick bar creates its session WITH the graph context — the
	// same contract as the home screen's practice send (the marker with
	// [id] name: statement lines, target validation's truth set).
	return starter.start(
		mode === "practice"
			? { title: t, kind: "practice", ...(picks && picks.length > 0 ? { graphContext: { propositions: picks } } : {}), ...(folderId ? { folderId } : {}) }
			: { title: t, ...(folderId ? { folderId } : {}), ...(styleId ? { styleId } : {}) },
		fetchLike,
		settingsIdentity,
		files,
		signal,
		sourceDocuments,
	);
}

/** The pure shell (no router) — the render-test seam: the draft view's
 *  visible surface, assembled from the same pieces a fresh chat shows. */
export function DraftShell({
	busy,
	draft,
	onSend,
	startError = false,
	styleGone = false,
	setupCta,
	stylePicker,
	mode = "teach",
	picks = [],
	onOpenPicker,
	onClearPicks,
	overlay,
	sourceDocuments,
	onRemoveDocuments,
	styleId,
	onModelsNeeded,
}: {
	busy: boolean;
	draft: ReturnType<typeof createTextDraft>;
	onSend: (captureImages?: CaptureClipboardSubmission) => void;
	startError?: boolean;
	styleGone?: boolean;
	/** The practice draft (owner, 2026-10-04): ?mode=practice — the
	 *  created session carries kind:"practice" and the copy changes
	 *  (the practice agent opens; no probing). */
	mode?: "teach" | "practice";
	/** The first-run CTA (fix wave chunk B): the same "Set up your models"
	 *  affordance home carries, rendered above the draft shell — passed by
	 *  NewSession, which owns the configured state and the SetupDialog. */
	setupCta?: ReactNode;
	/** The Teach-mode style cards, rendered above the composer. */
	stylePicker?: ReactNode;
	/** THE PICK BAR (owner round 10): the SAME pill the home screen
	 *  carries above its composer — dashed "Pick nodes" when empty,
	 *  count + Clear when picked. The draft screen has
	 *  no graph behind it, so the picker opens the standalone chain-table
	 *  overlay over fetched snapshot data (owned by NewSession). */
	picks?: DraftPick[];
	onOpenPicker?: () => void;
	onClearPicks?: () => void;
	/** THE PICKER SLOT (owner round 10b): the chain-table overlay hosts
	 *  INSIDE the content column's relative container — the same law as
	 *  the graph view (the overlay fills its column, never the sidebar).
	 *  Passed as a node so the pick state stays in NewSession. */
	overlay?: ReactNode;
	sourceDocuments?: SourceDocumentsConfig;
	onRemoveDocuments?: (files: readonly File[]) => void;
	styleId?: string;
	onModelsNeeded?: () => void;
}) {
	const controller = useOptionalInteractionLayers();
	const pathname = usePathname();
	const bodyRef = useRef<HTMLDivElement>(null);
	const frameRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLElement>(null);
	const surfaceTarget = usePageSurfaceBoundary({ active: pathname === "/chat/new", viewKey: `/chat/new:${mode === "practice" ? "practice" : "teach"}`, bodyRef, frameRef, panelRef, panelView: ["draft", mode === "practice" ? "practice" : "teaching"] });
	const chromeStyle = useSurfaceChromeStyle(surfaceTarget);
	const dictation = useDictation({
		append: (text) => draft.set((current) => joinDictation(current, text)),
	});
	const handleSend = (captureImages?: CaptureClipboardSubmission) => {
		if (dictation.active) {
			// Failed transcription stays visible in the dictation bar, with the draft intact.
			void dictation.finish().then(() => onSend(captureImages), () => {});
			return;
		}
		onSend(captureImages);
	};
	/* Run end focuses the composer (owner, 2026-10-01): the hands are on
	 * the keyboard from the stop — falling edge of `active` only. */
	const composerInputRef = useRef<HTMLDivElement>(null);
	const dictationWasActiveRef = useRef(false);
	useEffect(() => {
		if (dictation.active) {
			dictationWasActiveRef.current = true;
		} else if (dictationWasActiveRef.current) {
			dictationWasActiveRef.current = false;
			if (isInteractionScopeEligible(composerInputRef.current, controller)) composerInputRef.current!.focus();
		}
	}, [dictation.active, controller]);
	return (
		/* CHROME-LESS CREATION SURFACE (owner round 11, 2026-10-05): the
		 * drafts join home's register — no TopBar, no title (the serif title
		 * always names a session; a draft has none). Home's proven pattern
		 * verbatim: a drag mask first in the DOM, a floating reopen toggle
		 * (the only pointer-events-auto spot), the empty state carrying the
		 * orientation. The chain picker then owns the column top exactly
		 * like the graph view's — no stacked bars. */
		<div ref={frameRef} data-page-frame="" className="flex h-dvh min-w-0">
			<div className="relative flex min-w-0 flex-1">
			{/* Window-drag strip — deliberately FIRST in the DOM (the mask
			    law: no-drag subtraction resolves by DOM order, so every
			    carved control later in the tree subtracts correctly). */}
			<div className="lh-drag absolute inset-x-0 top-0 h-13" aria-hidden="true" />
			<div className="flex min-w-0 flex-1 flex-col">
				<div ref={bodyRef} data-page-main-body="" className="relative flex min-h-0 flex-1">
					{/* The pointer-events pattern (953b22b): the sticky wrapper is
					    pointer-events-none so nothing here blocks the empty-state
					    area; the blob and the stats row re-enable it themselves. */}
					<div className="pointer-events-none sticky bottom-0 mt-auto min-w-0 flex-1">
						<Conversation className="h-full min-w-0 flex-1" initial="instant">
							<ConversationContent className="min-h-full gap-0 p-0">
								<ConversationEmptyState
									title="New session"
									icon={<span className="font-medium text-xs text-foreground">{mode === "practice" ? "Practice" : "Teach"}</span>}
									description={
										mode === "practice"
											? "Pick nodes from your knowledge graph, describe what you want to practice, or bring your own problem."
											: "The teacher starts by checking what you already know."
									}
								/>
							</ConversationContent>
						</Conversation>
						<div data-glass="edge" className="h-24 bg-linear-to-t/oklch from-background via-background/85 to-transparent" />
						<div data-glass="dock" className="bg-background pb-4">
							<div className={DOCK}>
								<ComposerActions
									picker={
										(picks.length > 0 || mode === "practice") && (
											<NodePickerControl count={picks.length} onOpen={onOpenPicker} onClear={onClearPicks} />
										)
									}
									setup={setupCta}
								/>
								{startError && <p role="alert" className="pointer-events-auto mb-2 text-sm text-destructive">{OPENING_PROMPT_FAILURE}</p>}
								{styleGone && <p role="alert" data-testid="teaching-style-gone" className="pointer-events-auto mb-2 text-sm text-destructive">{STYLE_GONE_MESSAGE}</p>}
								{stylePicker && <div className="pointer-events-auto">{stylePicker}</div>}
								<SessionCreationComposer
									mode={mode}
									starting={busy}
									draft={draft}
									onSend={handleSend}
									dictating={dictation.active}
									inputRef={composerInputRef}
									autoFocus
									onEscape={dictation.active ? dictation.cancel : undefined}
									sourceDocuments={sourceDocuments}
									onRemoveDocuments={onRemoveDocuments}
									styleId={styleId}
									onModelsNeeded={onModelsNeeded}
								/>
								<StatsBar
									dictationSlot={<DictationBar dictation={dictation} disabled={busy} />}
									turns={[]}
								/>
							</div>
						</div>
					</div>
					<SurfaceRegion target={surfaceTarget}>{overlay}</SurfaceRegion>
				</div>
			</div>
			{/* The floating reopen toggle — pointer-events-none except the
			    toggle itself (home's pattern), painted AFTER the overlay's
			    column so nothing of it blocks the canvas area. */}
			<header style={chromeStyle} className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 px-3 py-2">
				<div className="pointer-events-auto">
					<SidebarToggle />
				</div>
				<RightPanelRevealButton target={surfaceTarget} floating />
			</header>
			</div>
			<RightPanelRegion regionRef={panelRef} />
		</div>
	);
}

export function NewSession({ initialConfigured, mode = "teach", folderId = null }: { initialConfigured: boolean; mode?: "teach" | "practice"; folderId?: string | null }) {
	const router = useRouter();
	const [draftText] = useState(createTextDraft);
	const [documents, setDocuments] = useState<File[]>([]);
	const documentsRef = useRef<File[]>([]);
	const applyDocuments = useCallback((next: File[]) => {
		documentsRef.current = next;
		setDocuments(next);
	}, []);
	const removeDocuments = useCallback((sent: readonly File[]) => {
		if (sent.length === 0) return;
		const sentSet = new Set(sent);
		const next = documentsRef.current.filter((file) => !sentSet.has(file));
		if (next.length === documentsRef.current.length) return;
		documentsRef.current = next;
		setDocuments(next);
	}, []);
	const [busy, setBusy] = useState(false);
	const startingRef = useRef<AbortController | null>(null);
	useLayoutEffect(() => () => startingRef.current?.abort(), []);
	const starterRef = useRef(new SessionStarter());
	const [startError, setStartError] = useState(false);
	const [styleGone, setStyleGone] = useState(false);
	const teachingStyles = useTeachingStyles(mode === "teach");
	const styleId = teachingStyles.styleId;
	const { reload: reloadStyles } = teachingStyles;
	// THE PICK BAR (owner round 10): the draft's lifted pick set + the
	// snapshot the standalone chain-table picker reads. Lazy — the graph
	// is fetched on FIRST open only, then reused.
	const [picks, setPicks] = useState<DraftPick[]>([]);
	const picksRef = useRef<DraftPick[]>([]);
	const applyPicks = (next: DraftPick[]) => {
		picksRef.current = next;
		setPicks(next);
	};
	const [pickerOpen, setPickerOpen] = useState(false);
	const [snapshot, setSnapshot] = useState<GraphSnapshot | null>(null);
	const openPicker = () => {
		if (snapshot) {
			setPickerOpen(true);
			return;
		}
		void fetch("/api/graph")
			.then((r) => r.json() as Promise<GraphSnapshot>)
			.then((snap) => {
				setSnapshot(snap);
				setPickerOpen(true);
			})
			.catch(() => {
				/* an unreachable graph leaves the draft usable — pickless */
			});
	};

	// First-run gate (model-slots wave, owner 2026-09-20): the send
	// INTERCEPTS into the setup flow while unconfigured — no defaults for
	// 33 providers, chats cannot start. The draft stays in the textarea;
	// Save stores the slots and never sends (owner ruling 2026-10-09) —
	// the learner sends the draft themselves.
	const modelSetup = useModelSetup(initialConfigured);
	const { configured, zeroKeys } = modelSetup;
	const [setupOpen, setSetupOpen] = useState(false);
	const openSetup = useCallback(() => setSetupOpen(true), []);
	const passStartGate = useStartGate(modelSetup, teachingStyles, openSetup);

	const send = useCallback((captureImages?: CaptureClipboardSubmission) => {
		if (startingRef.current) return;
		const draft = draftText.get().trim();
		const files = captureImages?.().files ?? [];
		const sourceDocuments = mode === "teach" ? documentsRef.current : [];
		if (!draft && !files.length && !sourceDocuments.length) return;
		const start = new AbortController();
		startingRef.current = start;
		setBusy(true);
		setStartError(false);
		setStyleGone(false);
		void passStartGate(mode === "teach", start.signal, () => setBusy(false)).then((ready) => {
			if (!ready) {
				startingRef.current = null;
				setBusy(false);
				return;
			}
			return startDraftSession(draft, fetch, mode === "practice" ? "practice" : undefined, mode === "practice" ? picksRef.current : undefined,
				starterRef.current, JSON.stringify(ready.strong), folderId, ready.styleId, files, start.signal, sourceDocuments)
				.then((target) => {
					start.signal.throwIfAborted();
					if (target) router.push(target);
					else { startingRef.current = null; setBusy(false); }
				})
				.catch(async () => {
					startingRef.current = null;
					setBusy(false);
					if (start.signal.aborted) return;
					if (ready.styleId && !(await reloadStyles()).some((style) => style.id === ready.styleId)) {
						setStyleGone(true);
						return;
					}
					setStartError(true);
				});
		});
	}, [router, passStartGate, mode, folderId, reloadStyles, draftText]);

	return (
		<>
			<DraftShell
				busy={busy}
				startError={startError}
				styleGone={styleGone}
				draft={draftText}
				onSend={send}
				mode={mode}
				sourceDocuments={mode === "teach" ? { documents, onFiles: applyDocuments } : undefined}
				onRemoveDocuments={removeDocuments}
				styleId={teachingStyles.startStyleId}
				onModelsNeeded={openSetup}
				stylePicker={mode === "teach" ? (
					<TeachingStylePicker styles={teachingStyles.styles} hiddenBuiltins={teachingStyles.hiddenBuiltins} loaded={teachingStyles.loaded} selectedId={styleId} onSelect={teachingStyles.select} reload={teachingStyles.reload} />
				) : undefined}
				picks={picks}
				onOpenPicker={openPicker}
				onClearPicks={() => applyPicks([])}
				overlay={
					// THE PICKER (owner round 10b): hosted INSIDE the content
					// column — absolute inset-0 resolves to the column's relative
					// container, the same confinement the graph view gives it;
					// never over the sidebar or the traffic lights.
					<ChainTableOverlay
						open={pickerOpen}
						nodes={snapshot?.propositions ?? []}
						chains={snapshot?.chains ?? []}
						sessions={snapshot?.sessions ?? {}}
						fileSources={snapshot?.fileSources ?? {}}
						onClose={() => setPickerOpen(false)}
						selectMode
						controlledSelection={new Set(picks.map((p) => p.id))}
						onSelectionChange={(ids) => {
							const byId = new Map((snapshot?.propositions ?? []).map((n) => [n.id, n]));
							const next: DraftPick[] = [];
							for (const id of ids) {
								const n = byId.get(id);
								if (n) next.push({ id: n.id, name: n.name, statement: n.statement });
							}
							applyPicks(next);
						}}
					/>
				}
				setupCta={
					zeroKeys ? (
						<ZeroKeysPill inline onOpen={() => setSetupOpen(true)} />
					) : (
						!configured && (
							<button
								type="button"
								data-testid="setup-cta"
								onClick={() => setSetupOpen(true)}
								data-glass="control" className="rounded-sm border border-border bg-card px-3 py-1.5 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground/50 hover:bg-accent cursor-pointer"
							>
								Set up your models
							</button>
						)
					)
				}
			/>
			{/* First-run setup: the send interception's landing surface — stage
			    1 is the self-contained first-key screen (zero-keys wave). */}
			<SetupDialog
				open={setupOpen}
				onClose={() => setSetupOpen(false)}
				onDone={() => {
					setSetupOpen(false);
					// Save only saves (owner ruling 2026-10-09): the draft
					// waits in the composer; the learner sends it.
				}}
				/>
		</>
	);
}
