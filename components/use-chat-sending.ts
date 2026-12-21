import { useCallback, type RefObject } from "react";
import { endsInFailedTurn, practiceProblemForCall, type ChatInput } from "@/src/core";
import type { useChatSession } from "@/components/session";
import type { useLearnerImageClipboard } from "./learner-image-clipboard";
import type { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { retryFailedResponse } from "./chat-refusal";
import type { useSubmissionPreparers, useSubmissionRuntime } from "./use-chat-submissions";
import type { usePlugins } from "./plugins";

type Session = ReturnType<typeof useChatSession>;
type Runtime = ReturnType<typeof useSubmissionRuntime>;
type Preparers = ReturnType<typeof useSubmissionPreparers>;

type Native = Session["nativeMessages"];

/** At least one problem has ever been posed (a fresh session's opening turn is owed, not the move-on). */
function hasPosedProblem(nativeMessages: Native): boolean {
	return nativeMessages.some((m) => m.role === "assistant" && m.content.some(
		(b, contentIndex) => b.type === "toolCall" && !!practiceProblemForCall(nativeMessages, { messageId: m.id, contentIndex, toolCallId: b.id, toolName: b.name }),
	));
}

interface GateInput {
	kind: "teach" | "practice";
	status: Session["status"];
	busy: boolean;
	compacting: boolean;
	pluginOwnsDock: boolean;
	isArchived: boolean;
	reconciliation: Session["reconciliation"];
	hasPending: boolean;
	hasActiveProblem: boolean;
	occupied: boolean;
	nativeMessages: Native;
}

/** A failed model response is retryable from "error" too: a dropped stream leaves the model
 *  there, and send() recovers from it. */
function canRetry(g: GateInput, idle: boolean): boolean {
	const settledStatus = g.status === "ready" || g.status === "error";
	return !g.pluginOwnsDock && settledStatus && idle && endsInFailedTurn(g.nativeMessages);
}

/** Jobs never gate the composer (async protocol §4); a turn in flight no longer gates it either
 *  (Enter STEERS it) — only a pending question or an active problem owns the interaction. */
function canSend(g: GateInput): boolean {
	const composable = !g.isArchived && !g.pluginOwnsDock && g.reconciliation === "ready";
	const interactionFree = !g.hasPending && !g.hasActiveProblem && !g.compacting;
	return composable && interactionFree && !g.occupied;
}

/** The PRACTICE PAUSE (owner round 16): between problems — Enter-on-empty and the Next chip key on it. */
function inPracticePause(g: GateInput, idle: boolean): boolean {
	const dockFree = !g.pluginOwnsDock && !g.hasPending && !g.hasActiveProblem;
	return g.kind === "practice" && idle && dockFree && hasPosedProblem(g.nativeMessages);
}

export function sendGates(g: GateInput) {
	const idle = !g.busy && !g.compacting;
	return { retryable: canRetry(g, idle), sendAllowed: canSend(g), nextReady: inPracticePause(g, idle) };
}

interface Sending extends GateInput {
	submissionLive: Runtime["submissionLive"];
	submissionRunner: Runtime["submissionRunner"];
	textTarget: Runtime["textTarget"];
	thinkingTarget: Preparers["thinkingTarget"];
	pluginManager: ReturnType<typeof usePlugins>["manager"];
	send: (input: ChatInput) => Promise<boolean> | void;
	draftRef: { current: string | null };
	openingDraftRef: { current: string | null };
	textRef: { current: string };
	composerClipboard: ReturnType<typeof useLearnerImageClipboard>;
	prepareText: Preparers["prepareText"];
	prepareTextRef: Preparers["prepareTextRef"];
	deliverOpeningPrompt: (prompt: string, captureNative?: boolean) => void;
	controller: ReturnType<typeof useOptionalInteractionLayers>;
	scopeRef: RefObject<HTMLElement | null>;
}

type PendingInputTarget = ReturnType<Sending["textTarget"]> | ReturnType<Sending["thinkingTarget"]>;

function hasPendingInput(manager: Sending["pluginManager"], target: PendingInputTarget): boolean {
	return !!target && !!manager?.hasPendingSubmissionInput(target);
}

/** The practice pause's Next (also on a window-level Enter): sends with any pending composer
 *  input or images instead when there is some. */
function useSendNext(s: Sending, nextReady: boolean, pendingTextInput: boolean) {
	const { send, submissionRunner, openingDraftRef, composerClipboard, prepareTextRef } = s;
	return useCallback(() => {
		if (!nextReady || submissionRunner.occupied) return;
		if (openingDraftRef.current === null && composerClipboard.images.length) { void prepareTextRef.current(undefined, undefined, undefined, composerClipboard.capture); return; }
		if (pendingTextInput) { void prepareTextRef.current(); return; }
		void send({ type: "next" });
	}, [nextReady, send, submissionRunner, pendingTextInput, composerClipboard, prepareTextRef, openingDraftRef]);
}

function sendFromComposer(s: Sending) {
	if (!isInteractionScopeEligible(s.scopeRef.current, s.controller) || s.submissionRunner.occupied) return;
	if (s.openingDraftRef.current === null) void s.prepareText(undefined, undefined, undefined, s.composerClipboard.capture);
	else s.deliverOpeningPrompt(s.textRef.current.trim(), true);
}

/** The composer's send lanes: Send, the practice pause's Next, Retry for a failed response, and
 *  whether a plugin interceptor holds pending input. */
export function useChatSending(s: Sending) {
	s.submissionLive.current.ready = !s.compacting && s.reconciliation === "ready";
	const gates = sendGates({ ...s, occupied: s.submissionRunner.occupied });
	const pendingTextInput = hasPendingInput(s.pluginManager, s.textTarget());
	const pendingThinkingInput = hasPendingInput(s.pluginManager, s.thinkingTarget());
	const sendNext = useSendNext(s, gates.nextReady, pendingTextInput);
	return {
		...gates, pendingTextInput, pendingThinkingInput, sendNext,
		retryFailedTurn: () => retryFailedResponse(s.send, s.draftRef),
		onSend: () => sendFromComposer(s),
	};
}
