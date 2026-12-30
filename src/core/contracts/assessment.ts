import type { PracticeMissClass } from "./memory.ts";

export type AssessmentScopeKind = "course" | "cluster" | "nodes";

export interface AssessmentScope {
	kind: AssessmentScopeKind;
	courseId?: string;
	clusterId?: string;
	label: string;
	nodeIds: string[];
}

export type AssessmentQuestionKind = "open" | "widget_check";

export type AssessmentVerdict = "correct" | "partial" | "incorrect" | "dont_know";

export type AssessmentStatus = "in_progress" | "grading" | "graded";

export interface AssessmentRevealedProposition {
	id: string;
	name: string;
	statement: string;
}

export interface AssessmentWidgetPayload {
	title: string;
	html: string;
	answerFormat: string;
	expectedAnswer?: string;
}

export interface AssessmentQuestion {
	id: string;
	index: number;
	kind: AssessmentQuestionKind;
	prompt: string;
	widget?: AssessmentWidgetPayload;
	/** Hidden from the client while status !== "graded". */
	targetNodeIds: string[];
	revealedTopic: string;
	revealedPropositions: AssessmentRevealedProposition[];
	solutionOutline: string;
}

export interface ClientAssessmentQuestion {
	id: string;
	index: number;
	kind: AssessmentQuestionKind;
	prompt: string;
	widget?: Omit<AssessmentWidgetPayload, "expectedAnswer">;
	/** Only populated once status === "graded". */
	targetNodeIds?: string[];
	revealedTopic?: string;
	revealedPropositions?: AssessmentRevealedProposition[];
	solutionOutline?: string;
}

export interface AssessmentWidgetAnswer {
	summary: string;
	value: unknown;
}

export interface AssessmentResponse {
	questionId: string;
	answerText: string;
	widgetAnswer?: AssessmentWidgetAnswer;
	thinking: string;
	confidence: number | null;
	dontKnow: boolean;
	updatedAt: string;
}

export interface AssessmentQuestionGrade {
	questionId: string;
	verdict: AssessmentVerdict;
	score: number;
	explanation: string;
	correctSolution: string;
	missClass: PracticeMissClass;
	isBlindSpot: boolean;
	repairedBlindSpot: boolean;
}

export interface AssessmentReport {
	gradedAt: string;
	totalQuestions: number;
	correctCount: number;
	partialCount: number;
	incorrectCount: number;
	dontKnowCount: number;
	accuracyPct: number;
	avgConfidencePct: number | null;
	calibrationGapPct: number | null;
	dominantMissClass: PracticeMissClass;
	dominantPatternSummary: string;
	blindSpotCount: number;
	repairedBlindSpotCount: number;
	failedNodeIds: string[];
	grades: AssessmentQuestionGrade[];
}

export interface AssessmentClarificationMessage {
	role: "user" | "assistant";
	text: string;
	at: string;
}

export interface ColdAssessmentRecord {
	id: string;
	title: string;
	status: AssessmentStatus;
	scope: AssessmentScope;
	questionCount: number;
	createdAt: string;
	startedAt: string;
	submittedAt: string | null;
	elapsedSeconds: number;
	questions: AssessmentQuestion[];
	responses: Record<string, AssessmentResponse>;
	report: AssessmentReport | null;
	clarifications?: Record<string, AssessmentClarificationMessage[]>;
}

export interface ClientColdAssessment {
	id: string;
	title: string;
	status: AssessmentStatus;
	scope: Omit<AssessmentScope, "nodeIds"> & { nodeCount: number; nodeIds?: string[] };
	questionCount: number;
	createdAt: string;
	startedAt: string;
	submittedAt: string | null;
	elapsedSeconds: number;
	questions: ClientAssessmentQuestion[];
	responses: Record<string, AssessmentResponse>;
	report: AssessmentReport | null;
	clarifications?: Record<string, AssessmentClarificationMessage[]>;
}

export interface ColdAssessmentSummary {
	id: string;
	title: string;
	status: AssessmentStatus;
	scopeKind: AssessmentScopeKind;
	scopeLabel: string;
	courseId?: string;
	clusterId?: string;
	questionCount: number;
	createdAt: string;
	submittedAt: string | null;
	elapsedSeconds: number;
	correctCount: number | null;
	accuracyPct: number | null;
	blindSpotCount: number | null;
}

export interface AssessmentEligibility {
	eligible: boolean;
	reason?: string;
	propositionCount: number;
	distinctTopicCount: number;
	suggestedCounts: number[];
	defaultCount: number;
	maxCount: number;
}
