export type MemoryState = "unverified" | "solid" | "decaying" | "fragile";

export type MemoryEvidenceSource =
	| "teach_quiz"
	| "teach_explain"
	| "teach_widget"
	| "practice_conclude"
	| "cold_assessment"
	| "teach_back";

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
	hypercorrectionRetest?: boolean;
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

export type CalibrationBucketId = "low" | "medium" | "high" | "certain";

export interface CalibrationBucket {
	id: CalibrationBucketId;
	label: string;
	minConfidence: number;
	maxConfidence: number;
	count: number;
	avgConfidence: number | null;
	accuracy: number | null;
}

export type CalibrationVerdict =
	| "insufficient_data"
	| "well_calibrated"
	| "overconfident"
	| "underconfident";

export interface CalibrationSummary {
	sampleCount: number;
	minSamplesRequired: number;
	dontKnowExcludedCount: number;
	calibrationBias: number | null;
	expectedCalibrationError: number | null;
	verdict: CalibrationVerdict;
	summaryText: string;
	buckets: CalibrationBucket[];
}

export interface AutonomySummary {
	totalChecks: number;
	autonomousCount: number;
	guidedCount: number;
	hintDependentCount: number;
	autonomousRate: number | null;
	guidedRate: number | null;
	hintDependentRate: number | null;
}

export interface BlindSpotItem {
	nodeId: string;
	name: string;
	statement: string;
	occurredAt: string;
	confidence: number | null;
	status: "open" | "repaired";
	repairedAt: string | null;
}

export interface BlindSpotsSummary {
	totalCount: number;
	repairedCount: number;
	openCount: number;
	items: BlindSpotItem[];
}

export interface StudyMetacognitionSummary {
	calibration: CalibrationSummary;
	autonomy: AutonomySummary;
	blindSpots: BlindSpotsSummary;
}
