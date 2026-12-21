import { useEffect, useRef, useState } from "react";
import { clearOpeningPrompt, readOpeningPromptEntry, stashOpeningPrompt } from "@/components/opening-prompt";
import { useLatest } from "./use-latest";
import type { LhMessage } from "@/src/core";
import { scheduleOpeningSubmission } from "./plugin-submission-opening";
import { findSurfaceBoundary } from "./plugin-surface-targets";
import type { useSubmissionPreparers, useSubmissionRuntime } from "./use-chat-submissions";
import type { usePageSurfaceBoundary } from "./plugin-surfaces";

type Runtime = ReturnType<typeof useSubmissionRuntime>;
type PrepareText = ReturnType<typeof useSubmissionPreparers>["prepareText"];

/**
 * Does the opening topic still owe its first send? The topic is the
 * server's ?prompt= or the sessionStorage stash. The gate is "no real
 * conversation yet" (no user/assistant message) — NOT emptiness: a
 * session started with map picks carries a graph-context MARKER as
 * message[0], and that scaffolding must never swallow the first send
 * (owner report, 2026-10-04: the turn went dead behind it — the old
 * `length === 0` check saw the marker and refused to fire).
 */
export function initialPromptOwed(messages: readonly { role: string }[], prompt: string | undefined): boolean {
	if (!prompt) return false;
	return !messages.some((m) => m.role === "user" || m.role === "assistant");
}

const hasConversation = (messages: readonly { role: string }[]) => messages.some((m) => m.role === "user" || m.role === "assistant");

interface OpeningPrompt {
	chatId: string;
	initialPrompt: string | undefined;
	initialMessages: LhMessage[];
	initiallyInFlight: boolean | undefined;
	surfaceTarget: ReturnType<typeof usePageSurfaceBoundary>;
	submissionMounted: Runtime["submissionMounted"];
	submissionLive: Runtime["submissionLive"];
	hasConfirmedConversation: boolean;
	openingDraftRef: { current: string | null };
	draftRef: { current: string | null };
	textRef: { current: string };
	applyText: (text: string) => void;
	prepareText: PrepareText;
}

type SetFlag = (value: boolean) => void;

/** Persists uncertainty BEFORE the POST (another mount must restore, not race the still-arriving
 *  request); no storage means no auto-send. */
function deliverOpeningPrompt(o: OpeningPrompt, setOpeningError: SetFlag, mounted: { readonly current: boolean }, prompt: string, captureNative: boolean) {
	const { chatId, openingDraftRef, draftRef, textRef, applyText } = o;
	let submitted = prompt;
	openingDraftRef.current = prompt;
	if (!stashOpeningPrompt(chatId, prompt, true)) {
		applyText(prompt);
		setOpeningError(true);
		return;
	}
	setOpeningError(false);
	draftRef.current = prompt; // The existing 503 flow must restore it too.
	const onAccepted = () => {
		clearOpeningPrompt(chatId);
		openingDraftRef.current = null;
		if (draftRef.current === submitted) draftRef.current = null;
	};
	const onCaptured = (captured: string) => {
		submitted = captured;
		openingDraftRef.current = captured;
		const saved = stashOpeningPrompt(chatId, captured, true);
		if (!saved) setOpeningError(true);
		return saved;
	};
	void o.prepareText(captureNative ? undefined : prompt, onAccepted, onCaptured).then((accepted) => {
		if (!accepted && mounted.current && openingDraftRef.current === prompt && !textRef.current) applyText(prompt);
	});
}

/** Sends the topic once: from the server's ?prompt= (legacy links) or the stash. An interrupted
 *  start puts it in the composer instead — the learner explicitly resends. */
function sendInitialPrompt(o: OpeningPrompt, deliver: (prompt: string) => void) {
	const entry = readOpeningPromptEntry(o.chatId);
	const prompt = o.initialPrompt || entry?.text;
	if (!prompt || !initialPromptOwed(o.initialMessages, prompt)) {
		if (hasConversation(o.initialMessages)) clearOpeningPrompt(o.chatId);
		return;
	}
	o.openingDraftRef.current = prompt;
	if (entry?.attempted || o.initiallyInFlight) o.applyText(prompt);
	else deliver(prompt);
}

/** A later canonical read may confirm a lost acknowledgment. Clear only the unchanged recovered
 *  draft, never the learner's newer work. */
function clearConfirmedOpening(o: OpeningPrompt) {
	clearOpeningPrompt(o.chatId);
	const opening = o.openingDraftRef.current;
	if (opening !== null && o.textRef.current === opening) o.applyText("");
	if (o.draftRef.current === opening) o.draftRef.current = null;
	o.openingDraftRef.current = null;
}

/** The opening handoff (the topic a session starts from): sent once the surface mounts, and
 *  recovered into the composer for an explicit re-send when delivery cannot be confirmed. */
export function useOpeningPrompt(o: OpeningPrompt) {
	const [openingError, setOpeningError] = useState(false);
	const mountedRef = useRef(false);
	useEffect(() => {
		mountedRef.current = true;
		return () => { mountedRef.current = false; };
	}, []);
	const deliver = (prompt: string, captureNative = false) => deliverOpeningPrompt(o, setOpeningError, mountedRef, prompt, captureNative);
	const sentInitial = useRef(false);
	// Re-armed on every render until it fires: the native boundary may commit after the first
	// pass, and scheduleOpeningSubmission only starts once `isCurrent` holds (sentInitial guards it).
	useEffect(() => {
		if (sentInitial.current || !o.surfaceTarget) return;
		return scheduleOpeningSubmission(
			() => !sentInitial.current && o.submissionMounted.current && o.submissionLive.current.surfaceTarget === o.surfaceTarget && !!findSurfaceBoundary(o.surfaceTarget),
			() => { sentInitial.current = true; sendInitialPrompt(o, deliver); },
		);
	});
	const latest = useLatest(o);
	const { chatId, hasConfirmedConversation, applyText } = o;
	useEffect(() => {
		if (!hasConfirmedConversation) return;
		clearConfirmedOpening(latest.current);
		setOpeningError(false);
	}, [chatId, hasConfirmedConversation, applyText, latest]);
	return { openingError, deliverOpeningPrompt: deliver };
}
