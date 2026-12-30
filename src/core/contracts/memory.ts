export type MemoryState = "unverified" | "solid" | "decaying" | "fragile";

export type MemoryEvidenceSource =
	| "teach_quiz"
	| "teach_explain"
	| "teach_widget"
	| "practice_conclude";

export type HintRung = "R0" | "R1" | "R2" | "R3" | "R4" | "R5" | null;

export type PracticeOutcomeKind =
	| "solved"
	| "solvedWithHints"
	| "movedOn"
	| "surrendered";

export type PracticeMissClass =
	| "cue"
	| "discrimination"
	| "execution"
	| "careless"
	| "structural"
	| null;

export type MemorySignalKind =
	| "autonomous_pass"
	| "assisted_pass"
	| "heavy_hints"
	| "low_confidence"
	| "failed"
	| "high_confidence_error"
	| "implicit_credit"
	| "premise_failed";

export interface MemoryObservation {
	id: string;
	chatId: string;
	source: MemoryEvidenceSource;
	at: string;
	nodeIds: string[];
	anchorMessageIds?: string[];
	correct: boolean;
	dontKnow?: boolean;
	confidence?: number;
	rung?: HintRung;
	outcome?: PracticeOutcomeKind;
	missClass?: PracticeMissClass;
	retest?: boolean;
}

export interface NodeMemoryRecord {
	nodeId: string;
	stabilityDays: number;
	difficulty: number;
	lastReviewedAt: string;
	directReviews: number;
	implicitReviews: number;
	fragile: boolean;
	urgencyBoost: number;
	lastSignal: MemorySignalKind;
	destabilizedBy?: string[];
}

export interface NodeMemoryView {
	state: MemoryState;
	retrievability: number | null;
	stabilityDays: number | null;
	priority: number;
	lastReviewedAt: string | null;
	lastSignal: MemorySignalKind | null;
	destabilizedBy?: string[];
}

export interface ReviewQueueItem {
	id: string;
	name: string;
	statement: string;
	state: Exclude<MemoryState, "unverified" | "solid">;
	retrievability: number | null;
	priority: number;
	lastSignal: MemorySignalKind | null;
	isPrerequisite: boolean;
}

export interface ReviewQueueSummary {
	totalDue: number;
	fragileCount: number;
	decayingCount: number;
	batchSize: number;
	batch: ReviewQueueItem[];
}

export interface CourseReviewCount {
	courseId: string;
	totalDue: number;
	fragileCount: number;
	decayingCount: number;
}
