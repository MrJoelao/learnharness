import { Shimmer } from "@/components/ai-elements/shimmer";
import { BrailleSpinner } from "@/components/braille-spinner";
import { OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { Button } from "@/components/ui/button";
import type { useChatSession } from "@/components/session";

type Session = ReturnType<typeof useChatSession>;

/** One immediate optimistic placeholder; only its wording changes during
 * host-managed submission evaluation. The spinner keeps its identity. */
export function PendingTurnIndicator({ evaluating }: { evaluating: boolean }) {
	return (
		<span className="flex items-center gap-2 font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">
			<BrailleSpinner label={evaluating ? "Evaluating" : "Thinking"} />
			<Shimmer duration={1}>{evaluating ? "EVALUATING…" : "THINKING…"}</Shimmer>
		</span>
	);
}

/** The transcript's trailing status rows: compaction, pending-turn placeholder, opening-prompt failure and the error banner. */
export function ChatTranscriptTail({ compacting, status, turnInFlight, evaluating, openingError, error, retryable, onRetry }: {
	compacting: boolean;
	status: Session["status"];
	turnInFlight: boolean;
	evaluating: boolean;
	openingError: boolean;
	error: Session["error"];
	retryable: boolean;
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
			    provider-connect gap. Optional plugin grading/processing
			    uses EVALUATING… until its POST acknowledges; this changes
			    only the wording, never the action or stream gates.
			    turnInFlight: the same state
			    entered by external discovery (wake) / the poll
			    fallback. Never collapsible itself. */}
			{/* Compaction (owner round 15): the same register as the
		    thinking placeholder — a visible session-wide state while
		    the summarizer holds the model gate. Mutually exclusive with
		    the THINKING placeholder by construction (the gate sits
		    BEFORE beginTurn; the settle kick runs after endTurn). */}
			{compacting && (
				<span className="flex items-center gap-2 font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">
					<BrailleSpinner label="Compacting context" />
					<Shimmer duration={1}>COMPACTING CONTEXT…</Shimmer>
				</span>
			)}
			{(status === "submitted" || turnInFlight) && (
				<PendingTurnIndicator evaluating={evaluating} />
			)}
			{openingError && <p role="alert" className="text-sm text-destructive">{OPENING_PROMPT_FAILURE}</p>}
			{error && (
				<div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm">
					<span>Something went wrong: {error.message}</span>
					{retryable && (
						<Button variant="outline" size="xs" data-testid="retry-failed-turn" onClick={onRetry}>
							Retry
						</Button>
					)}
				</div>
			)}
		</>
	);
}
