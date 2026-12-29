"use client";

import { BrailleSpinner } from "@/components/braille-spinner";
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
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

function captureDocumentLayout(surface: HTMLElement, form: HTMLFormElement, controls: Array<HTMLElement | null>) {
	return {
		surface: surface.getBoundingClientRect(),
		form: form.getBoundingClientRect(),
		controls: controls.map((control) => control?.getBoundingClientRect()),
	};
}

function liveDocumentLayout(
	previous: ReturnType<typeof captureDocumentLayout>,
	surface: HTMLElement,
	form: HTMLFormElement,
	controls: Array<HTMLElement | null>,
) {
	const transform = (element: HTMLElement) => {
		const value = getComputedStyle(element).transform;
		return new DOMMatrixReadOnly(value === "none" ? undefined : value);
	};
	const skin = transform(surface);
	const content = transform(form);
	const height = previous.surface.height * skin.d;
	const bottom = previous.surface.bottom + skin.f;
	return {
		...previous,
		surface: new DOMRect(previous.surface.left, bottom - height, previous.surface.width, height),
		controls: previous.controls.map((rect, index) => {
			const control = controls[index];
			if (!rect || !control) return undefined;
			const offset = transform(control);
			const formTop = previous.form.bottom + (rect.top + offset.f - previous.form.bottom) * content.d;
			return new DOMRect(rect.left + offset.e, bottom + (formTop - previous.surface.bottom) * skin.d, rect.width, rect.height);
		}),
	};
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
	captureBeforeDocumentChange,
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
	captureBeforeDocumentChange?: RefObject<(() => void) | null>;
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
	const editorWrapRef = useRef<HTMLDivElement>(null);
	const formRef = useRef<HTMLFormElement>(null);
	const attachWrapRef = useRef<HTMLDivElement>(null);
	const summaryWrapRef = useRef<HTMLDivElement>(null);
	const actionWrapRef = useRef<HTMLDivElement>(null);
	const submitWrapRef = useRef<HTMLDivElement>(null);
	const supportsDocumentLayout = sourceDocuments !== undefined;
	const hasAttachedDocs = Boolean(sourceDocuments && sourceDocuments.documents.length > 0 && (documentSummarySlot || documentActionSlot));
	const hasActionSlot = Boolean(hasAttachedDocs && documentActionSlot);
	const prevAttachedDocsRef = useRef(hasAttachedDocs);
	const prevActionSlotRef = useRef(hasActionSlot);
	const prevLayoutRef = useRef<ReturnType<typeof captureDocumentLayout> | null>(null);
	const activeAnimsRef = useRef<Animation[]>([]);

	const documentControls = useCallback(() => [editorWrapRef.current, attachWrapRef.current, submitWrapRef.current], []);
	const captureLayout = useCallback((surface: HTMLElement, form: HTMLFormElement) => captureDocumentLayout(
		surface, form, documentControls(),
	), [documentControls]);

	useLayoutEffect(() => {
		const form = formRef.current;
		const surface = form?.parentElement;
		if (!form || !supportsDocumentLayout || !surface?.hasAttribute("data-attachment-composer")) return;
		const capture = () => {
			if (activeAnimsRef.current.length === 0) prevLayoutRef.current = captureLayout(surface, form);
		};
		capture();
		if (!captureBeforeDocumentChange) return;
		captureBeforeDocumentChange.current = capture;
		return () => { captureBeforeDocumentChange.current = null; };
	}, [supportsDocumentLayout, captureLayout, captureBeforeDocumentChange]);

	useLayoutEffect(() => {
		const form = formRef.current;
		const surface = form?.parentElement;
		const prevAttached = prevAttachedDocsRef.current;
		prevAttachedDocsRef.current = hasAttachedDocs;
		if (!form || !supportsDocumentLayout || !surface?.hasAttribute("data-attachment-composer") || prevAttached === hasAttachedDocs) return;

		const controls = documentControls();
		const lastLayout = prevLayoutRef.current;
		const previous = lastLayout && activeAnimsRef.current.length && typeof DOMMatrixReadOnly !== "undefined"
			? liveDocumentLayout(lastLayout, surface, form, controls)
			: lastLayout;
		for (const animation of activeAnimsRef.current) animation.cancel();
		activeAnimsRef.current = [];
		surface.style.overflow = "";

		const next = captureLayout(surface, form);
		prevLayoutRef.current = next;
		if (!previous || !next.surface.height || !previous.surface.height || typeof form.animate !== "function") return;
		const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
		const token = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--lh-duration"));
		const baseMs = Number.isFinite(token) ? token : 150;
		if (baseMs <= 0) return;

		const duration = Math.round(baseMs * (reducedMotion ? 0.8 : hasAttachedDocs ? 1.9 : 1.6));
		const timing = { duration, easing: "cubic-bezier(0.32, 0.72, 0, 1)" };
		const anims: Animation[] = [];

		if (!reducedMotion) {
			const scale = previous.surface.height / next.surface.height;
			const y = previous.surface.bottom - next.surface.bottom;
			// Scale the shell from its old bounds and counter-scale the form
			// around the same edge so text and controls retain their size.
			if (Math.abs(previous.surface.height - next.surface.height) > 0.5 || Math.abs(y) > 0.5) {
				const steps = Array.from({ length: 9 }, (_, index) => {
					const progress = index / 8;
					return { scale: scale + (1 - scale) * progress, y: y * (1 - progress) };
				});
				surface.style.overflow = "clip";
				anims.push(surface.animate(steps.map((step) => ({
					transformOrigin: "center bottom",
					transform: `translateY(${step.y}px) scaleY(${step.scale})`,
				})), timing));
				anims.push(form.animate(steps.map((step) => ({
					transformOrigin: "center bottom",
					transform: `scaleY(${1 / step.scale})`,
				})), timing));
			}

			controls.forEach((element, index) => {
				const from = previous.controls[index];
				const to = next.controls[index];
				if (!element || !from || !to) return;
				const dx = from.left - to.left;
				const dy = from.top - to.top - y;
				if (Math.abs(dx) <= 0.5 && Math.abs(dy) <= 0.5) return;
				anims.push(element.animate(
					[{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], timing,
				));
			});
		}

		if (hasAttachedDocs) {
			for (const [element, offset] of [[summaryWrapRef.current, 0.42], [actionWrapRef.current, 0.55]] as const) {
				if (!element) continue;
				anims.push(element.animate(
					reducedMotion ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0 }, { opacity: 0, offset }, { opacity: 1 }],
					{ duration, easing: "ease-out" },
				));
			}
		}

		if (anims.length === 0) return;
		activeAnimsRef.current = anims;
		void Promise.allSettled(anims.map((anim) => anim.finished)).then(() => {
			if (activeAnimsRef.current !== anims) return;
			activeAnimsRef.current = [];
			surface.style.overflow = "";
			prevLayoutRef.current = captureLayout(surface, form);
		});
	}, [hasAttachedDocs, supportsDocumentLayout, captureLayout, documentControls]);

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
				<div ref={editorWrapRef} className={cn("min-w-0", hasAttachedDocs ? "basis-full" : "flex-1")}>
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
