import { useEffect, useRef, useState } from "react";
import { PluginSubmissionRunner, SubmissionModelEpoch, type SubmissionAttempt } from "./plugin-submission-runner";
import { assertClipboardSubmissionFits, builtinClipboardSubmission, encodeClipboardImages, restoreSubmittedText, submissionImages, type BuiltinSubmissionCapture, type CaptureClipboardSubmission, type PrepareBuiltinSubmission, type PrepareThinkingSubmission, type PreparePluginQuestionSubmission, type PreparePluginProblemSubmission, type RestoreClearedThinking } from "./plugin-submission-adapters";
import { afterPathInputComposition, isPathInputComposing } from "./path-input";
import { findSurfaceBoundary } from "./plugin-surface-targets";
import { activeProblemOccurrenceOf, buildAnswer, toClientQuestion, type PluginSubmission, type PluginSubmissionTarget, type QuestionData } from "@/src/core";
import { validatePluginBuiltinSubmissionAnswer } from "@/src/core";
import { useModelSetup, selectedModelUnavailable, openModelPicker } from "@/components/setup-cta";
import { finishDictation } from "@/components/dictation";
import { type ChatInput } from "@/src/core";
import { pendingPluginQuestionOf } from "@/src/core";
import type { SessionInputViewReader } from "./session-view-readers";
import { activeProblemOf, pendingQuestionOf } from "@/src/core";
import type { useChatSession } from "@/components/session";
import type { usePageSurfaceBoundary } from "./plugin-surfaces";
import type { usePlugins } from "./plugins";

type Session = ReturnType<typeof useChatSession>;
type SurfaceTarget = ReturnType<typeof usePageSurfaceBoundary>;
type Kind = "teach" | "practice";
type PendingQuestion = ReturnType<typeof pendingQuestionOf>;
type PendingPlugin = ReturnType<typeof pendingPluginQuestionOf>;
type ActiveProblem = ReturnType<typeof activeProblemOf>;
type ActiveProblemOccurrence = ReturnType<typeof activeProblemOccurrenceOf>;
type SubmissionRuntime = ReturnType<typeof useSubmissionRuntime>;

/** Plugin submission runtime: runner, model epoch, live mirrors and the shared `runSubmission` pipeline. */
export function useSubmissionRuntime({ chatId, kind, surfaceTarget, pluginManager, nativeMessages }: {
	chatId: string;
	kind: Kind;
	surfaceTarget: SurfaceTarget;
	pluginManager: ReturnType<typeof usePlugins>["manager"];
	nativeMessages: Session["nativeMessages"];
}) {
	const [, submissionChanged] = useState(0);
	const [preparationError, setPreparationError] = useState<string>();
	const [submissionRunner] = useState(() => new PluginSubmissionRunner(() => submissionChanged(n => n + 1)));
	const [submissionModel] = useState(() => new SubmissionModelEpoch());
	const submissionMounted = useRef(true);
	useEffect(() => { submissionMounted.current = true; return () => { submissionMounted.current = false; submissionRunner.dispose(); }; }, [submissionRunner]);
	useEffect(() => () => submissionRunner.dispose(), [surfaceTarget, submissionRunner]);
	const refreshPluginActions = useRef<(() => void) | null>(null);
	// One stable object with `changed` from the start: React's development
	// server renderer seals useRef objects, so adding `changed` to a ref later
	// threw "object is not extensible" and every chat page 500ed under next dev.
	const [inputViewReader] = useState<SessionInputViewReader>(() => ({
		current: null,
		changed: () => { if (submissionMounted.current) refreshPluginActions.current?.(); },
	}));
	const submissionLive = useRef({ nativeMessages, surfaceTarget, ready: true });
	submissionLive.current = { nativeMessages, surfaceTarget, ready: true };
	const runSubmission = async (target: PluginSubmissionTarget, capture: (signal: AbortSignal) => PluginSubmission | Promise<PluginSubmission>, current: () => boolean, deliver: (prepared: PluginSubmission, attempt: SubmissionAttempt) => Promise<boolean>): Promise<boolean> => {
		const modelRevision = submissionModel.capture();
		const attempt = submissionRunner.begin(target, pluginManager?.captureSubmissionInterceptors() ?? [], () => submissionMounted.current && submissionModel.isCurrent(modelRevision) && submissionLive.current.surfaceTarget === target.surfaceTarget && !!findSurfaceBoundary(target.surfaceTarget) && current());
		if (!attempt) return false;
		setPreparationError(undefined);
		try {
			try { await attempt.finalize(finishDictation); }
			catch {
				// Dictation owns its error UI. Release the reservation without
				// capturing, preparing or clearing any draft on failed speech.
				attempt.cancel(); attempt.refused();
				return false;
			}
			const input = await attempt.finalize(() => capture(attempt.signal));
			const prepared = await attempt.prepare(input, submissionLive.current.nativeMessages);
			if (!prepared) return false;
			attempt.check();
			return await deliver(prepared, attempt);
		} catch (error) {
			attempt.cancel(); attempt.refused();
			if (!(error instanceof DOMException && error.name === "AbortError")) setPreparationError(attempt.preparationFailure(error).message);
			return false;
		}
	};
	const textTarget = (): Extract<PluginSubmissionTarget, { type: "text" }> | undefined => surfaceTarget ? { type: "text", sessionId: chatId, sessionKind: kind === "practice" ? "practice" : "teaching", surfaceTarget, channels: ["content"] } : undefined;
	return { submissionRunner, submissionModel, submissionMounted, submissionLive, inputViewReader, refreshPluginActions, preparationError, setPreparationError, runSubmission, textTarget };
}

/** The per-dock submission preparers: each targets one input surface and funnels through `runSubmission`. */
export function useSubmissionPreparers({
	chatId, kind, surfaceTarget, nativeMessages, runtime,
	pending, pendingPlugin, pluginOwnsDock, activeProblem, activeProblemOccurrence, requiresReveal, compacting,
	busyRef, pendingRef, activeProblemRef, readingThinkingRef, textRef, composerEditRevision, draftRef, applyText, composerInputRef,
	saveQuestionDraft, send, steer, zeroKeys, catalog, selectedModel, setSetupOpen,
}: {
	chatId: string;
	kind: Kind;
	surfaceTarget: SurfaceTarget;
	nativeMessages: Session["nativeMessages"];
	runtime: Pick<SubmissionRuntime, "runSubmission" | "textTarget" | "submissionLive" | "submissionMounted">;
	pending: PendingQuestion;
	pendingPlugin: PendingPlugin;
	pluginOwnsDock: boolean;
	activeProblem: ActiveProblem;
	activeProblemOccurrence: ActiveProblemOccurrence;
	requiresReveal: boolean;
	compacting: boolean;
	busyRef: React.RefObject<boolean>;
	pendingRef: React.RefObject<PendingQuestion>;
	activeProblemRef: React.RefObject<ActiveProblem>;
	readingThinkingRef: React.RefObject<string>;
	textRef: React.RefObject<string>;
	composerEditRevision: React.RefObject<number>;
	draftRef: React.RefObject<string | null>;
	applyText: (text: string) => void;
	/** The composer field: a failed send restores its text only after an IME composition ends. */
	composerInputRef: React.RefObject<HTMLDivElement | null>;
	saveQuestionDraft: Session["saveQuestionDraft"];
	send: Session["send"];
	steer: Session["steer"];
	zeroKeys: boolean;
	catalog: ReturnType<typeof useModelSetup>["catalog"];
	selectedModel: string | undefined;
	setSetupOpen: (open: boolean) => void;
}) {
	const { runSubmission, textTarget, submissionLive, submissionMounted } = runtime;
	const builtinTarget = (question: QuestionData): Extract<PluginSubmissionTarget, { type: "answer" }> | undefined => {
		if (!surfaceTarget || !pending) return;
		return { type: "answer", sessionId: chatId, sessionKind: kind === "practice" ? "practice" : "teaching", surfaceTarget,
			channels: ["answer", "thinking", ...(requiresReveal ? ["readingThinking" as const] : [])],
			question: { ...toClientQuestion(question), occurrence: { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool }, ...(question.questionType ? { questionType: question.questionType } : {}) },
		};
	};
	const prepareBuiltin: PrepareBuiltinSubmission = ({ question, capture, isCurrent, captureImages }: BuiltinSubmissionCapture) => {
		const target = builtinTarget(question), original = pending;
		if (!target || !original || busyRef.current || compacting) return;
		let clipboard: ReturnType<CaptureClipboardSubmission> | undefined;
		void runSubmission(target, signal => {
			const raw = capture();
			const reading = readingThinkingRef.current;
			clipboard = captureImages?.();
			saveQuestionDraft(original.key, { readingThinking: reading });
			return builtinClipboardSubmission(question, raw, requiresReveal ? reading : "", clipboard?.files ?? [], signal);
		}, () => {
			const now = pendingQuestionOf(submissionLive.current.nativeMessages);
			if (!isCurrent() || busyRef.current) return false;
		return now?.messageId === original.messageId && now.contentIndex === original.contentIndex && now.toolCallId === original.toolCallId && now.tool === original.tool;
		}, async (prepared, attempt) => {
			if (prepared.type !== "answer") return false;
			const raw = validatePluginBuiltinSubmissionAnswer(question, prepared.answer);
			const answer = buildAnswer(question, { ...raw, ...(prepared.thinking.text ? { thinking: prepared.thinking.text } : {}), ...(requiresReveal && prepared.readingThinking.text ? { readingThinking: prepared.readingThinking.text } : {}) }, original.tool);
			const images = submissionImages(prepared, target.channels);
			// Save newer native edits without changing the prepared payload.
			capture(); saveQuestionDraft(original.key, { readingThinking: readingThinkingRef.current });
			const input = { type: "answer" as const, toolCallId: original.toolCallId, occurrence: target.question.occurrence, answer: { ...answer, ...(images ? { images } : {}) } };
			if (clipboard?.files.length && images) assertClipboardSubmissionFits(chatId, input);
			attempt.deliver();
			return send(input, () => { clipboard?.accepted(); attempt.accepted(); }, original.key, attempt.refused);
		});
	};
	const thinkingTarget = (): Extract<PluginSubmissionTarget, { type: "thinking" }> | undefined => {
		const occurrence = activeProblemOccurrenceOf(nativeMessages);
		if (!surfaceTarget || !activeProblem || activeProblem.pluginProblem || !occurrence) return;
		return { type: "thinking", sessionId: chatId, sessionKind: kind === "practice" ? "practice" : "teaching", surfaceTarget, channels: ["content"], problem: { occurrence, statement: (activeProblem.input as { statement: string }).statement } };
	};
	const prepareThinking: PrepareThinkingSubmission = (capture, clear, captureImages, widgetAnswer) => {
		const target = thinkingTarget();
		if (!target || busyRef.current || compacting) return;
		let captured = "";
		let clipboard: ReturnType<CaptureClipboardSubmission> | undefined;
		void runSubmission(target, async signal => {
			captured = capture();
			clipboard = captureImages?.();
			return { type: "thinking", content: { text: captured, images: await encodeClipboardImages(clipboard?.files ?? [], signal) } };
		}, () => !busyRef.current && JSON.stringify(activeProblemOccurrenceOf(submissionLive.current.nativeMessages)) === JSON.stringify(target.problem.occurrence), async (prepared, attempt) => {
			if (prepared.type !== "thinking") return false;
			if (!prepared.content.text.trim() && !prepared.content.images.length && !widgetAnswer) throw new Error("Thinking text, images or a widget answer are required. Your input has been kept.");
			const input = { type: "thinking" as const, problemCallId: target.problem.occurrence.toolCallId, occurrence: target.problem.occurrence, text: prepared.content.text, ...(widgetAnswer ? { widgetAnswer } : {}), ...(prepared.content.images.length ? { images: prepared.content.images.map(image => ({ ...image })) } : {}) };
			if (clipboard?.files.length && input.images) assertClipboardSubmissionFits(chatId, input);
			attempt.deliver();
			let accepted = false;
			let restoreText: RestoreClearedThinking | void;
			return send(input, () => {
				accepted = true;
				clipboard?.accepted();
				attempt.accepted();
			}, undefined, () => {
				if (!accepted) {
					clipboard?.restore();
					if (restoreText) { restoreText(attempt.refused); return; }
				}
				attempt.refused();
			}, () => { restoreText = clear(captured); clipboard?.hide(); });
		});
	};
	const pluginProblemTarget = (): Extract<PluginSubmissionTarget, { type: "plugin-problem-submission" }> | undefined => {
		const original = activeProblem?.pluginProblem, occurrence = activeProblemOccurrence;
		if (!surfaceTarget || !original || !occurrence) return;
		return { type: "plugin-problem-submission", sessionId: chatId, sessionKind: "practice", surfaceTarget,
			channels: ["submission", "thinking"], problem: { problemId: original.problemId, occurrence, pluginId: original.pluginId, typeId: original.typeId, contractVersion: original.contractVersion, label: original.label, statement: original.input.statement } };
	};
	const preparePluginProblem: PreparePluginProblemSubmission = (capture, isCurrent, onAccepted) => {
		const original = activeProblem?.pluginProblem, occurrence = activeProblemOccurrence, target = pluginProblemTarget();
		if (!target || !original || !occurrence || busyRef.current || compacting) return Promise.resolve(false);
		return runSubmission(target, () => {
			const raw = capture();
			return { type: "plugin-problem-submission", submission: raw.submission, submissionImages: [], thinking: { text: raw.thinking ?? "", images: [] } };
		}, () => isCurrent() && !busyRef.current && activeProblemOf(submissionLive.current.nativeMessages)?.pluginProblem?.problemId === original.problemId, async (prepared, attempt) => {
			if (prepared.type !== "plugin-problem-submission") return false;
			const images = { ...(prepared.submissionImages.length ? { submission: prepared.submissionImages } : {}), ...(prepared.thinking.images.length ? { thinking: prepared.thinking.images } : {}) };
			attempt.deliver();
			return send({ type: "plugin-problem-submission", problemId: original.problemId, occurrence, submission: prepared.submission as Extract<ChatInput, { type: "plugin-problem-submission" }>["submission"],
				thinking: prepared.thinking.text, ...(Object.keys(images).length ? { images } : {}),
			}, () => { onAccepted(); attempt.accepted(); }, undefined, attempt.refused);
		});
	};
	const pluginQuestionTarget = (): Extract<PluginSubmissionTarget, { type: "plugin-question-answer" }> | undefined => {
		if (!surfaceTarget || !pendingPlugin) return;
		const original = pendingPlugin;
		return { type: "plugin-question-answer", sessionId: chatId, sessionKind: kind === "practice" ? "practice" : "teaching", surfaceTarget,
			channels: ["answer", ...(original.showThinking ? ["thinking" as const] : []), ...(requiresReveal ? ["readingThinking" as const] : [])],
			question: { questionId: original.questionId, occurrence: original.occurrence, pluginId: original.pluginId, typeId: original.typeId, contractVersion: original.contractVersion, label: original.label, variant: original.variant, showThinking: original.showThinking },
		};
	};
	const preparePluginQuestion: PreparePluginQuestionSubmission = (capture, isCurrent) => {
		const target = pluginQuestionTarget();
		if (!target || !pendingPlugin || busyRef.current || compacting) return Promise.resolve(false);
		const original = pendingPlugin;
		return runSubmission(target, () => {
			const raw = capture();
			return { type: "plugin-question-answer", answer: raw.answer, answerImages: [], thinking: { text: raw.thinking ?? "", images: [] }, readingThinking: { text: raw.readingThinking ?? "", images: [] } };
		}, () => isCurrent() && !busyRef.current && pendingPluginQuestionOf(submissionLive.current.nativeMessages)?.questionId === original.questionId, async (prepared, attempt) => {
			if (prepared.type !== "plugin-question-answer") return false;
			const images = submissionImages(prepared, target.channels);
			attempt.deliver();
			return send({ type: "plugin-question-answer", questionId: original.questionId, occurrence: original.occurrence, answer: prepared.answer as Extract<ChatInput, { type: "plugin-question-answer" }>["answer"],
				...(original.showThinking ? { thinking: prepared.thinking.text } : {}), ...(requiresReveal ? { readingThinking: prepared.readingThinking.text } : {}), ...(images ? { images } : {}),
			}, attempt.accepted, undefined, attempt.refused);
		});
	};
	const prepareText = (supplied?: string, openingAccepted?: () => void, beforePost?: (captured: string) => boolean, captureImages?: CaptureClipboardSubmission) => {
		const target = textTarget();
		if (!target || pendingRef.current || pluginOwnsDock || activeProblemRef.current || compacting) return Promise.resolve(false);
		if (!busyRef.current && zeroKeys) { setSetupOpen(true); return Promise.resolve(false); }
		if (!busyRef.current && selectedModelUnavailable(catalog, selectedModel)) { openModelPicker(); return Promise.resolve(false); }
		let captured = "", capturedRevision = 0;
		let clipboard: ReturnType<CaptureClipboardSubmission> | undefined;
		return runSubmission(target, async signal => {
			capturedRevision = composerEditRevision.current;
			captured = supplied ?? textRef.current.trim();
			clipboard = captureImages?.();
			return { type: "text", content: { text: captured, images: await encodeClipboardImages(clipboard?.files ?? [], signal) } };
		}, () => submissionLive.current.ready && !pendingQuestionOf(submissionLive.current.nativeMessages) && !pendingPluginQuestionOf(submissionLive.current.nativeMessages) && !activeProblemOf(submissionLive.current.nativeMessages), async (prepared, attempt) => {
			if (prepared.type !== "text") return false;
			if (!prepared.content.text.trim() && !prepared.content.images.length) throw new Error("Message text or images are required. Your input has been kept.");
			if (beforePost && !beforePost(captured)) { attempt.cancel(); return false; }
			const input = { type: "text" as const, text: prepared.content.text, ...(prepared.content.images.length ? { images: prepared.content.images.map(image => ({ ...image })) } : {}) };
			if (clipboard?.files.length && input.images) assertClipboardSubmissionFits(chatId, input);
			draftRef.current = captured;
			const clearText = () => {
				if (isPathInputComposing(composerInputRef.current) || composerEditRevision.current !== capturedRevision || textRef.current.trim() !== captured) return;
				const previous = textRef.current;
				applyText("");
				return previous;
			};
			let previewed = false, delivered = false;
			let clearedText: string | undefined;
			const preview = () => {
				previewed = true;
				clearedText = clearText();
				clipboard?.hide();
			};
			const accepted = () => {
				delivered = true;
				// A queued steer has no optimistic transcript row. Its existing
				// ACK clears the draft unless it fell back to an ordinary send.
				if (!previewed) clearText();
				clipboard?.accepted();
				openingAccepted?.();
				attempt.accepted();
			};
			const settled = () => {
				if (previewed && !delivered && submissionMounted.current) {
					clipboard?.restore();
					const previous = clearedText;
					if (previous) {
						// This restore owns the failed text, including for BYOK refusal.
						// Do not queue a stale external reset over the learner's IME.
						if (draftRef.current === captured) draftRef.current = null;
						afterPathInputComposition(composerInputRef.current, () => {
							if (submissionMounted.current) applyText(restoreSubmittedText(previous, textRef.current));
							attempt.refused();
						});
						return;
					}
				}
				attempt.refused();
			};
			attempt.deliver();
			if (busyRef.current) return steer(prepared.content.text, prepared.content.images, accepted, settled, preview);
			return send(input, accepted, undefined, settled, preview);
		});
	};
	const prepareTextRef = useRef(prepareText);
	prepareTextRef.current = prepareText;
	return { builtinTarget, prepareBuiltin, thinkingTarget, prepareThinking, pluginProblemTarget, preparePluginProblem, pluginQuestionTarget, preparePluginQuestion, prepareText, prepareTextRef };
}
