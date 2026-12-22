import type { ReactNode } from "react";
import { TurnErrorNotice } from "@/components/turn-error-notice";
import type { TurnErrorInput } from "@/src/core";
import type { useChatSession } from "@/components/session";
import type { TranscriptEntry } from "./transcript-flow";
import { TranscriptWorkingNote } from "./transcript-entry";

type Session = ReturnType<typeof useChatSession>;

/** From the action that produces tokens until the turn's first applied event.
 * Optional plugin grading or processing reads "Evaluating" until its POST
 * acknowledges; only the wording changes, never the gates. */
export function PendingTurnIndicator({ evaluating }: { evaluating: boolean }) {
	return <TranscriptWorkingNote label={evaluating ? "Evaluating" : "Thinking"} />;
}

/** The transcript's trailing entries: the opening state, compaction, the
 * pending-turn cue, the opening-prompt failure and the error notice. */
export function chatTranscriptTail({ start, lessonAlreadyStarted, compacting, status, turnInFlight, evaluating, openingError, error, failure, retryable, hasAlternativeModel, onRetry }: {
	/** The empty state or a dormant topic's start card, shown before any message. */
	start?: ReactNode;
	lessonAlreadyStarted: boolean;
	compacting: boolean;
	status: Session["status"];
	turnInFlight: boolean;
	evaluating: boolean;
	openingError: string | undefined;
	error: Session["error"];
	failure: Pick<TurnErrorInput, "provider" | "model">;
	retryable: boolean;
	hasAlternativeModel: boolean;
	onRetry: () => void;
}): TranscriptEntry[] {
	const tail: TranscriptEntry[] = [];
	if (start) tail.push({ key: "empty", kind: "block", node: start });
	if (lessonAlreadyStarted) tail.push({ key: "already-started", kind: "block", node: <p role="alert" className="text-sm text-muted-foreground">This lesson has already been started.</p> });
	// These cues use the spacing of reasoning but may disappear without
	// leaving a row, so neither can commit a rule. Compaction and the
	// pending turn are exclusive: the gate sits before the turn begins.
	if (compacting) tail.push({ key: "compacting", kind: "work", provisional: true, node: <TranscriptWorkingNote label="Compacting context" /> });
	if (status === "submitted" || turnInFlight) tail.push({ key: "working", kind: "work", provisional: true, node: <PendingTurnIndicator evaluating={evaluating} /> });
	if (openingError) tail.push({ key: "opening-error", kind: "block", node: <p role="alert" className="text-sm text-destructive">{openingError}</p> });
	if (error) tail.push({ key: "error", kind: "block", node: <TurnErrorNotice message={error.message} provider={failure.provider} model={failure.model} retryable={retryable} hasAlternativeModel={hasAlternativeModel} onRetry={onRetry} /> });
	return tail;
}
