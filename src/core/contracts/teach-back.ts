export type TeachBackScopeKind = "lesson" | "course" | "cluster" | "nodes";

export interface TeachBackScope {
	kind: TeachBackScopeKind;
	chatId?: string;
	courseId?: string;
	lessonChatIds?: string[];
	clusterId?: string;
	label: string;
	/** Hidden from client until status === "evaluated". */
	nodeIds: string[];
}

export type TeachBackStatus =
	| "free_recall"
	| "probing"
	| "ready_to_evaluate"
	| "evaluating"
	| "evaluated";

export interface TeachBackTargetProposition {
	id: string;
	name: string;
	statement: string;
}

export interface TeachBackTargetChain {
	id: string;
	premiseIds: string[];
	premiseNames: string[];
	conclusionId: string;
	conclusionName: string;
	relation: string;
}

export interface TeachBackTurn {
	id: string;
	role: "student" | "learner";
	text: string;
	dontKnow?: boolean;
	at: string;
}

export type TeachBackPropositionOutcome =
	| "autonomous"
	| "prompted"
	| "omitted"
	| "inaccurate";

export interface TeachBackPropositionDiagnosis {
	nodeId: string;
	name: string;
	statement: string;
	outcome: TeachBackPropositionOutcome;
	evidence: string;
	learnerSaid?: string;
	whatActuallyHolds?: string;
}

export type TeachBackChainStatus = "held" | "partial" | "broken" | "omitted";

export interface TeachBackChainDiagnosis {
	chainId: string;
	premiseNames: string[];
	conclusionName: string;
	relation: string;
	status: TeachBackChainStatus;
	breakPoint?: string;
	note: string;
}

export interface TeachBackReport {
	evaluatedAt: string;
	totalPropositions: number;
	autonomousCount: number;
	promptedCount: number;
	omittedCount: number;
	inaccurateCount: number;
	/** Weighted mastery score (autonomous = 1.0, prompted = 0.5, omitted/inaccurate = 0), 0..100. */
	scorePct: number;
	autonomousPct: number;
	selfConfidencePct: number | null;
	calibrationGapPct: number | null;
	isOverconfidentBlindSpot: boolean;
	solidPoint: string;
	mainGap: string;
	summary: string;
	propositions: TeachBackPropositionDiagnosis[];
	chains: TeachBackChainDiagnosis[];
	/** Node IDs with outcome "omitted" or "inaccurate", ready for 1-click Practice. */
	gapNodeIds: string[];
}

export interface TeachBackRecord {
	id: string;
	title: string;
	status: TeachBackStatus;
	scope: TeachBackScope;
	prompt: string;
	maxProbingTurns: number;
	createdAt: string;
	startedAt: string;
	completedAt: string | null;
	elapsedSeconds: number;
	/** Hidden from client until status === "evaluated". */
	targetPropositions: TeachBackTargetProposition[];
	/** Hidden from client until status === "evaluated". */
	targetChains: TeachBackTargetChain[];
	monologue: string;
	probingTurns: TeachBackTurn[];
	selfConfidence: number | null;
	report: TeachBackReport | null;
}

export interface ClientTeachBack {
	id: string;
	title: string;
	status: TeachBackStatus;
	scope: Omit<TeachBackScope, "nodeIds"> & { nodeIds?: string[] };
	prompt: string;
	maxProbingTurns: number;
	probingTurnCount: number;
	createdAt: string;
	startedAt: string;
	completedAt: string | null;
	elapsedSeconds: number;
	monologue: string;
	probingTurns: TeachBackTurn[];
	selfConfidence: number | null;
	/** Only populated once status === "evaluated". */
	report: TeachBackReport | null;
}

export interface TeachBackSummary {
	id: string;
	title: string;
	status: TeachBackStatus;
	scopeKind: TeachBackScopeKind;
	scopeLabel: string;
	chatId?: string;
	courseId?: string;
	clusterId?: string;
	createdAt: string;
	completedAt: string | null;
	elapsedSeconds: number;
	totalPropositions: number | null;
	autonomousCount: number | null;
	promptedCount: number | null;
	gapCount: number | null;
	scorePct: number | null;
}

export interface TeachBackEligibility {
	eligible: boolean;
	reason?: string;
	propositionCount: number;
	chainCount: number;
}
