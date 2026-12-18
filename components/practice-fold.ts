/**
 * Folding the practice dock on send. A send on the active problem folds the
 * dock to its bar so the agent's reply can be read, and the fold is HELD:
 * the at-bottom re-open of the fold machine waits until the learner opens it
 * (the bar, or scrolling away from the bottom and back). With "Reopen practice
 * problem after the reply" on, the end of the reply opens it instead.
 */

export type PracticeFoldEvent =
	/** The learner's submission on the active problem was added to the session. */
	| "sent"
	/** The agent's turn ended. */
	| "reply-ended"
	/** The learner scrolled away from the bottom, or opened the dock themselves. */
	| "released"
	/** The active problem changed or ended. */
	| "problem-changed";

export interface PracticeFoldSettings {
	foldPracticeOnSend: boolean;
	reopenPracticeAfterReply: boolean;
}

/** The next hold state, and whether the dock should fold (false) or open (true) now. */
export function practiceFoldStep(held: boolean, event: PracticeFoldEvent, settings: PracticeFoldSettings): { held: boolean; expanded?: boolean } {
	switch (event) {
		case "sent":
			return settings.foldPracticeOnSend ? { held: true, expanded: false } : { held };
		case "reply-ended":
			return held && settings.reopenPracticeAfterReply ? { held: false, expanded: true } : { held };
		case "released":
		case "problem-changed":
			return { held: false };
	}
}
