"use client";

import { BrailleSpinner } from "@/components/braille-spinner";
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRightIcon, CornerDownLeftIcon, SquareIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useIconSwap } from "@/components/use-icon-swap";
import { PathInput } from "@/components/path-input";
import { AttachFilesButton, type SourceDocumentsConfig } from "@/components/attach-files-button";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { LearnerImageStrip, useLearnerImageClipboard, type LearnerImageClipboard } from "./learner-image-clipboard";
import type { CaptureClipboardSubmission } from "./plugin-submission-adapters";

/**
 * The chat composer — content row ONLY (the persistent rounded shell lives in
 * the chat view's overlay, so the shell can later morph chat → question
 * without remounting).
 *
 * Corner-radius math (concentric with the shell): shell rounded-2xl (16px) −
 * row padding p-1.5 (6px) = button 10px radius = 25% of the 40px button.
 */
/** What one Enter press does, in precedence order: stop a busy stream,
 *  otherwise send the message, otherwise — practice sessions only — fire
 *  the next-problem signal while the between-problems pause is live
 *  (owner round 16: Enter on an EMPTY composer is the go-ahead; typing
 *  anything makes Enter a send again). Pure so the static-render harness
 *  can pin the decision (key events can't be simulated in
 *  renderToStaticMarkup). */
export function enterAction(state: {
	busy: boolean;
	canSend: boolean;
	/** The between-problems pause is live: practice session, nothing
	 *  active, no turn/compaction in flight (the caller's fold). */
	nextProblem?: boolean;
}): "stop" | "send" | "next" | "none" {
	// Composer steering (owner arc 2026-10-03): while a turn runs, typed
	// text makes Enter a STEER (the queue-and-redirect send); Enter with
	// an empty composer stays the stop shortcut. The button itself keeps
	// the square — Stop stays one click away at all times.
	if (state.busy) return state.canSend ? "send" : "stop";
	if (state.canSend) return "send";
	if (state.nextProblem) return "next";
	return "none";
}

/**
 * Session composer with local keystroke state. The owning Chat keeps the
 * current draft in a ref for send/dictation, so typing doesn't rerender the
 * transcript; revision signals explicit parent-driven draft resets.
 */
export function ChatSessionComposer({
	busy,
	value,
	revision,
	onChange,
	onSend,
	onStop,
	sendAllowed,
	dictationActive,
	autoFocus,
	inputRef,
	onEscape,
	placeholder,
	nextProblem,
	onNext,
	pendingInput = false,
	clipboard,
	disabled,
}: {
	busy: boolean;
	value: string;
	revision: number;
	onChange: (value: string) => void;
	onSend: (captureImages?: CaptureClipboardSubmission) => void;
	onStop: () => void;
	sendAllowed: boolean;
	dictationActive: boolean;
	autoFocus?: boolean;
	inputRef?: React.RefObject<HTMLDivElement | null>;
	onEscape?: () => void;
	placeholder?: string;
	nextProblem?: boolean;
	onNext?: () => void;
	pendingInput?: boolean;
	clipboard?: LearnerImageClipboard | false;
	disabled?: boolean;
}) {
	const [draft, setDraft] = useState(value);
	useLayoutEffect(() => { setDraft(value); }, [revision, value]);
	const canSend = draft.trim().length > 0 || dictationActive || pendingInput;
	const applyDraft = useCallback((next: string) => {
		setDraft(next);
		onChange(next);
	}, [onChange]);

	return (
		<Composer
			busy={busy}
			value={draft}
			onChange={applyDraft}
			onSend={onSend}
			onStop={onStop}
			canSend={canSend}
			sendAllowed={sendAllowed}
			autoFocus={autoFocus}
			inputRef={inputRef}
			onEscape={onEscape}
			placeholder={placeholder}
			nextProblem={nextProblem}
			onNext={onNext}
			clipboard={clipboard}
			disabled={disabled}
		/>
	);
}

export function Composer({
	busy,
	value,
	onChange,
	onSend,
	onStop,
	canSend: canSendWithoutImages,
	sendAllowed = true,
	autoFocus,
	inputRef,
	onEscape,
	placeholder = "Ask, answer, or steer the lesson…",
	nextProblem = false,
	starting = false,
	submitLabel = "Send",
	onNext,
	defaultDropTarget = true,
	fileInsertion = true,
	clipboard,
	disabled = false,
	sourceDocuments,
	documentSummarySlot,
	documentActionSlot,
}: {
	busy: boolean;
	/** A session start is in flight: the form locks and the submit button reads
	 * Starting…. */
	starting?: boolean;
	/** Accessible name of the idle submit button. */
	submitLabel?: string;
	value: string;
	onChange: (v: string) => void;
	onSend: (captureImages?: CaptureClipboardSubmission) => void;
	onStop: () => void;
	canSend: boolean;
	sendAllowed?: boolean;
	autoFocus?: boolean;
	/** The page's handle to the textarea — the dictation-end focus (owner,
	 *  2026-10-01): a run ending hands the cursor to the bare composer. */
	inputRef?: React.RefObject<HTMLDivElement | null>;
	/** Escape while a dictation runs stops it (STT wave, 2026-09-17). No-op
	 *  when absent — Esc otherwise means nothing in the composer. */
	onEscape?: () => void;
	/** The textarea's placeholder (owner refinement round, 2026-09-24):
	 *  active sessions read "Ask, answer, or steer the lesson…"; the fresh
	 *  new-session page asks the graph view's opening question instead. */
	placeholder?: string;
	/** The practice pause is live (owner round 16): Enter on the empty
	 *  composer fires the next-problem signal instead of doing nothing —
	 *  the keyboard-first move-on. */
	nextProblem?: boolean;
	/** The signal's dispatcher (send({type:"next"})) — the chip and the
	 *  empty-Enter share it. */
	onNext?: () => void;
	/** Neutral plugin composers opt out without changing core defaults. */
	defaultDropTarget?: boolean;
	fileInsertion?: boolean;
	/** Learner composers paste by default. Chat retains its draft above the
	 * morphing dock; the plugin-only composer explicitly opts out, and a
	 * dormant chat passes false. */
	clipboard?: LearnerImageClipboard | false;
	/** Nothing can be typed or attached (a dormant topic chat). */
	disabled?: boolean;
	/** New Teach session: the paperclip also offers lesson documents. */
	sourceDocuments?: SourceDocumentsConfig;
	/** Compact attachment summary rendered in the bottom row when documents are attached. */
	documentSummarySlot?: ReactNode;
	/** Optional volume label + Split into topics action rendered before Send when documents are attached. */
	documentActionSlot?: ReactNode;
}) {
	const controller = useOptionalInteractionLayers();
	const local = useLearnerImageClipboard(clipboard === undefined && !starting && !disabled);
	const images = clipboard === false || disabled ? undefined : clipboard ?? local;
	const canSend = sendAllowed && (canSendWithoutImages || !!images?.images.length);
	const swap = useIconSwap(busy && !canSend);
	const act = () => {
		if (starting) return;
		const action = enterAction({ busy, canSend, nextProblem });
		if (action === "stop") onStop();
		else if (action === "send") onSend(images?.capture);
		else if (action === "next") onNext?.();
	};
	const ownInputRef = useRef<HTMLDivElement>(null);
	const editorRef = inputRef ?? ownInputRef;
	const formRef = useRef<HTMLFormElement>(null);
	const attachWrapRef = useRef<HTMLDivElement>(null);
	const summaryWrapRef = useRef<HTMLDivElement>(null);
	const actionWrapRef = useRef<HTMLDivElement>(null);
	const submitWrapRef = useRef<HTMLDivElement>(null);
	const hasAttachedDocs = Boolean(sourceDocuments && sourceDocuments.documents.length > 0 && (documentSummarySlot || documentActionSlot));
	const hasActionSlot = Boolean(hasAttachedDocs && documentActionSlot);
	const prevAttachedDocsRef = useRef(hasAttachedDocs);
	const prevActionSlotRef = useRef(hasActionSlot);
	const prevLayoutRef = useRef<{
		formHeight: number;
		attachLeft: number | null;
	} | null>(null);
	const activeAnimsRef = useRef<Animation[]>([]);

	// Keep the baseline layout snapshot current while idle so the FLIP transition
	// starts from exact geometry even after window resizes or multiline edits.
	useLayoutEffect(() => {
		const form = formRef.current;
		if (!form) return;
		const capture = () => {
			if (activeAnimsRef.current.length > 0) return;
			prevLayoutRef.current = {
				formHeight: form.getBoundingClientRect().height,
				attachLeft: attachWrapRef.current ? attachWrapRef.current.getBoundingClientRect().left : null,
			};
		};
		capture();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(capture);
		observer.observe(form);
		return () => observer.disconnect();
	}, []);

	// Organic FLIP transition when switching between 1-row and 2-row document layout.
	useLayoutEffect(() => {
		const form = formRef.current;
		const prevAttached = prevAttachedDocsRef.current;
		prevAttachedDocsRef.current = hasAttachedDocs;
		if (!form) return;

		if (prevAttached === hasAttachedDocs) {
			if (activeAnimsRef.current.length === 0) {
				prevLayoutRef.current = {
					formHeight: form.getBoundingClientRect().height,
					attachLeft: attachWrapRef.current ? attachWrapRef.current.getBoundingClientRect().left : null,
				};
			}
			return;
		}

		// Snapshot live visual rects before cancelling any in-flight animations so
		// rapid attach/remove toggles retarget cleanly without jumping.
		const prevSnapshot = activeAnimsRef.current.length > 0
			? {
				formHeight: form.getBoundingClientRect().height,
				attachLeft: attachWrapRef.current ? attachWrapRef.current.getBoundingClientRect().left : null,
			}
			: prevLayoutRef.current;
		for (const anim of activeAnimsRef.current) anim.cancel();
		activeAnimsRef.current = [];
		form.style.overflow = "";

		const nextFormHeight = form.getBoundingClientRect().height;
		const nextAttachLeft = attachWrapRef.current ? attachWrapRef.current.getBoundingClientRect().left : null;
		prevLayoutRef.current = { formHeight: nextFormHeight, attachLeft: nextAttachLeft };

		if (!prevSnapshot || typeof form.animate !== "function") return;
		const reducedMotion = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
		const rawDuration = typeof window !== "undefined"
			? Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--lh-duration"))
			: 150;
		const baseMs = Number.isFinite(rawDuration) ? rawDuration : 150;
		if (baseMs <= 0) return;

		const easeSmooth = "cubic-bezier(0.32, 0.72, 0, 1)";
		const duration = reducedMotion
			? Math.round(baseMs * 0.8)
			: Math.round(baseMs * (hasAttachedDocs ? 1.9 : 1.6));
		const anims: Animation[] = [];

		if (reducedMotion) {
			if (hasAttachedDocs && summaryWrapRef.current) {
				anims.push(summaryWrapRef.current.animate([{ opacity: 0 }, { opacity: 1 }], { duration, easing: "ease-out" }));
			}
			if (hasAttachedDocs && actionWrapRef.current) {
				anims.push(actionWrapRef.current.animate([{ opacity: 0 }, { opacity: 1 }], { duration, easing: "ease-out" }));
			}
		} else {
			const deltaH = nextFormHeight - prevSnapshot.formHeight;
			if (Math.abs(deltaH) > 0.5) {
				form.style.overflow = "hidden";
				anims.push(
					form.animate(
						[{ height: `${prevSnapshot.formHeight}px` }, { height: `${nextFormHeight}px` }],
						{ duration, easing: easeSmooth },
					),
				);
			}

			const attachEl = attachWrapRef.current;
			if (attachEl && prevSnapshot.attachLeft !== null && nextAttachLeft !== null) {
				const dx = prevSnapshot.attachLeft - nextAttachLeft;
				if (Math.abs(dx) > 0.5 || Math.abs(deltaH) > 0.5) {
					anims.push(
						attachEl.animate(
							[{ transform: `translate(${dx}px, ${-deltaH}px)` }, { transform: "translate(0px, 0px)" }],
							{ duration, easing: easeSmooth },
						),
					);
				}
			}

			const submitEl = submitWrapRef.current;
			if (submitEl && Math.abs(deltaH) > 0.5) {
				anims.push(
					submitEl.animate(
						[{ transform: `translateY(${-deltaH}px)` }, { transform: "translateY(0px)" }],
						{ duration, easing: easeSmooth },
					),
				);
			}

			// Fade the new row labels in place once the pill has opened and the
			// paperclip is settling on the left — no competing horizontal slides.
			const summaryEl = summaryWrapRef.current;
			if (hasAttachedDocs && summaryEl) {
				if (Math.abs(deltaH) > 0.5) {
					anims.push(
						summaryEl.animate(
							[{ transform: `translateY(${-deltaH}px)` }, { transform: "translateY(0px)" }],
							{ duration, easing: easeSmooth },
						),
					);
				}
				anims.push(
					summaryEl.animate(
						[{ opacity: 0 }, { opacity: 0, offset: 0.42 }, { opacity: 1 }],
						{ duration, easing: "ease-out" },
					),
				);
			}

			const actionEl = actionWrapRef.current;
			if (hasAttachedDocs && actionEl) {
				if (Math.abs(deltaH) > 0.5) {
					anims.push(
						actionEl.animate(
							[{ transform: `translateY(${-deltaH}px)` }, { transform: "translateY(0px)" }],
							{ duration, easing: easeSmooth },
						),
					);
				}
				anims.push(
					actionEl.animate(
						[{ opacity: 0 }, { opacity: 0, offset: 0.55 }, { opacity: 1 }],
						{ duration, easing: "ease-out" },
					),
				);
			}
		}

		activeAnimsRef.current = anims;
		if (anims.length > 0) {
			void Promise.allSettled(anims.map((anim) => anim.finished)).then(() => {
				if (activeAnimsRef.current === anims) {
					activeAnimsRef.current = [];
					form.style.overflow = "";
					prevLayoutRef.current = {
						formHeight: form.getBoundingClientRect().height,
						attachLeft: attachWrapRef.current ? attachWrapRef.current.getBoundingClientRect().left : null,
					};
				}
			});
		}
	}, [hasAttachedDocs]);

	// Gentle fade-in when the volume label + Split into topics action arrives
	// asynchronously after document measurement completes.
	useLayoutEffect(() => {
		const prevAction = prevActionSlotRef.current;
		prevActionSlotRef.current = hasActionSlot;
		if (prevAction || !hasActionSlot) return;
		const actionEl = actionWrapRef.current;
		if (!actionEl || typeof actionEl.animate !== "function") return;
		// Skip if the open-row pass just started an animation on this element.
		if (activeAnimsRef.current.some((anim) => (anim.effect as KeyframeEffect | null)?.target === actionEl)) return;
		const reducedMotion = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
		const rawDuration = typeof window !== "undefined"
			? Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--lh-duration"))
			: 150;
		const baseMs = Number.isFinite(rawDuration) ? rawDuration : 150;
		if (baseMs <= 0) return;

		const anim = actionEl.animate(
			[{ opacity: 0 }, { opacity: 1 }],
			{ duration: Math.round(baseMs * (reducedMotion ? 0.8 : 1.45)), easing: "ease-out" },
		);
		return () => anim.cancel();
	}, [hasActionSlot]);

	const pathInput = (
		<PathInput
			ref={editorRef}
			value={value}
			onValueChange={onChange}
			onPasteImages={images?.onPasteImages}
			disabled={disabled}
			defaultDropTarget={defaultDropTarget && !disabled}
			fileInsertion={fileInsertion && !disabled}
			onKeyDown={(e) => {
				if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
				// Esc ends dictation before anything else Esc might someday mean
				// here (the dictate decisions: click-again or Esc to stop).
				// stopPropagation claims the Esc (keyboard wave A): the
				// window-level chain must not also abort a turn under us.
				if (e.key === "Escape" && onEscape) {
					controller?.claimEscape(e);
					e.preventDefault();
					e.stopPropagation();
					onEscape();
					return;
				}
				// Chat convention: Enter sends, Shift+Enter is a newline.
				// ⌘/Ctrl+Enter also sends — the universal submit shortcut
				// across every input in the app (thinking field, answers).
				if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
					e.preventDefault();
					act();
				}
			}}
			placeholder={placeholder}
			autoFocus={autoFocus}
			className="field-sizing-content lh-input max-h-48 min-h-10 w-full resize-none bg-transparent px-2.5 py-2 outline-none placeholder:text-muted-foreground"
		/>
	);
	const submitControl = starting ? (
		<button
			type="submit"
			aria-label="Starting…"
			aria-busy="true"
			data-glass="primary"
			disabled
			className="flex h-10 shrink-0 items-center justify-center gap-2 rounded-(--lh-radius-2xl-in6) bg-primary px-4 font-ui text-xs font-medium uppercase tracking-wide text-primary-foreground opacity-60"
		>
			<BrailleSpinner />
			Starting…
		</button>
	) : nextProblem && !busy && !canSend ? (
		<button
			type="submit"
			data-testid="next-problem-button"
			aria-label="Next problem"
			className="flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-(--lh-radius-2xl-in6) bg-success px-4 font-ui text-xs font-medium uppercase tracking-wide text-background transition-colors hover:bg-success/85"
		>
			Next problem
			<ArrowRightIcon className="size-4" />
		</button>
	) : (
		<button
			type="submit"
			aria-label={busy && !canSend ? "Stop" : submitLabel}
			data-glass={busy && !canSend ? undefined : "primary"}
			disabled={!busy && !canSend}
			className={cn(
				"flex size-10 shrink-0 items-center justify-center rounded-(--lh-radius-2xl-in6) transition-colors",
				busy && !canSend
					? "bg-secondary text-foreground hover:bg-accent"
					: "bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-40",
			)}
		>
			{busy && !canSend ? <SquareIcon key="stop" className={cn("size-4", swap && "lh-icon-swap")} /> : <CornerDownLeftIcon key="send" className={cn("size-5", swap && "lh-icon-swap")} />}
		</button>
	);
	return (
		<form
			ref={formRef}
			data-testid="composer"
			aria-busy={starting || undefined}
			inert={starting || undefined}
			className="flex flex-col gap-1.5 p-1.5"
			onSubmit={(e) => {
				e.preventDefault();
				act();
			}}
		>
			{images && <LearnerImageStrip clipboard={images} />}
			<div
				className={cn(
					"lh-composer-row flex gap-1.5",
					hasAttachedDocs ? "flex-wrap items-center" : "items-end",
				)}
			>
				<div className={cn("min-w-0", hasAttachedDocs ? "basis-full" : "flex-1")}>
					{pathInput}
				</div>
				{!disabled && (
					<div ref={attachWrapRef} className="shrink-0">
						<AttachFilesButton editorRef={editorRef} sourceDocuments={sourceDocuments} />
					</div>
				)}
				{hasAttachedDocs && (
					<div ref={summaryWrapRef} className="flex min-w-0 flex-1 items-center gap-1.5">
						{documentSummarySlot}
					</div>
				)}
				{hasActionSlot && (
					<div ref={actionWrapRef} className="flex shrink-0 items-center gap-2">
						{documentActionSlot}
					</div>
				)}
				<div ref={submitWrapRef} className="shrink-0">
					{submitControl}
				</div>
			</div>
		</form>
	);
}
