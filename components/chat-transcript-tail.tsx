import { Shimmer } from "@/components/ai-elements/shimmer";
import { BrailleSpinner } from "@/components/braille-spinner";
import { OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { TurnErrorNotice } from "@/components/turn-error-notice";
import type { TurnErrorInput } from "@/src/core";
import type { useChatSession } from "@/components/session";

type Session = ReturnType<typeof useChatSession>;

/** The one running label, shown only while a turn is live. */
export function PendingTurnIndicator() {
	return (
		<span className="flex items-center gap-2 font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">
			<BrailleSpinner label="Preparing reply" />
			<Shimmer duration={1}>Preparing reply…</Shimmer>
		</span>
	);
}

/** The transcript's trailing status rows: compaction, pending-turn placeholder, opening-prompt failure and the error banner. */
export function ChatTranscriptTail({ compacting, status, turnInFlight, openingError, error, failure, retryable, hasAlternativeModel, onRetry }: {
	compacting: boolean;
	status: Session["status"];
	turnInFlight: boolean;
	openingError: boolean;
	error: Session["error"];
	failure: Pick<TurnErrorInput, "provider" | "model">;
	retryable: boolean;
	hasAlternativeModel: boolean;
	onRetry: () => void;
}) {
	return (
		<>
			{/* THE placeholder, ACTION-gated (owner, optimistic round
			    3, 2026-10-02): spinner + shimmered Thinking… from the
			    instant of any action that produces tokens — send,
			    answer, session start, reattach (status flips to
			    submitted SYNCHRONOUSLY with the action) — until the
			    turn's first APPLIED event, where the stream takes over
			    with the same look: an arrived-but-empty message renders
			    the thinking ROW (view.ts projects one empty reasoning
			    part), so submitted ⟺ placeholder and streaming ⟺ a
			    rendered row, mutually exclusive by construction.
			    Protocol events (agent_start) apply nothing and release
			    nothing — the placeholder covers the whole
			    provider-connect gap.
			    turnInFlight: the same state
			    entered by external discovery (wake) / the poll
			    fallback. Never collapsible itself. */}
			{/* Compaction (owner round 15): the same register as the
		    thinking placeholder — a visible session-wide state while
		    the summarizer holds the model gate. Mutually exclusive with
		    the Preparing placeholder by construction (the gate sits
		    BEFORE beginTurn; the settle kick runs after endTurn). */}
			{compacting && (
				<span className="flex items-center gap-2 font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">
					<BrailleSpinner label="Compacting context" />
					<Shimmer duration={1}>COMPACTING CONTEXT…</Shimmer>
				</span>
			)}
			{(status === "submitted" || turnInFlight) && (
				<PendingTurnIndicator />
			)}
			{openingError && <p role="alert" className="text-sm text-destructive">{OPENING_PROMPT_FAILURE}</p>}
			{error && <TurnErrorNotice message={error.message} provider={failure.provider} model={failure.model} retryable={retryable} hasAlternativeModel={hasAlternativeModel} onRetry={onRetry} />}
		</>
	);
}
