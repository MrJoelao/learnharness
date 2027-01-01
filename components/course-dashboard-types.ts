import type {
	AssessmentEligibility,
	ChatDirectoryItem,
	ColdAssessmentSummary,
	CourseIconId,
	ReviewQueueSummary,
	StudyMetacognitionSummary,
	TeachBackSummary,
} from "@/src/core";

export type LessonStatus =
	| "probing"
	| "free_recall"
	| "ready_to_evaluate"
	| "evaluating"
	| "review_due"
	| "in_progress"
	| "evaluated"
	| "not_started";

export interface CourseLessonRow {
	chatId: string;
	courseId: string;
	courseName: string;
	title: string;
	goal: string;
	started: boolean;
	updatedAt: string;
	status: LessonStatus;
	dueCount: number;
	nextReviewLabel: string;
	nextReviewSortMs: number | null;
	teachBackEligible: boolean;
	pendingTeachBackId: string | null;
	latestEvaluatedTeachBack: {
		id: string;
		gapCount: number;
		completedAt: string;
	} | null;
}

export interface CourseDetailData {
	id: string;
	name: string;
	icon?: CourseIconId;
	instructions: string;
	sourcesCount: number;
	lessons: CourseLessonRow[];
	assessmentEligibility: AssessmentEligibility | null;
	assessments: ColdAssessmentSummary[];
	recalls: TeachBackSummary[];
	practices: ChatDirectoryItem[];
	reviewQueue: ReviewQueueSummary;
}

export interface CoursesDashboardData {
	courses: CourseDetailData[];
	allLessons: CourseLessonRow[];
	globalReviewQueue: ReviewQueueSummary;
	studyTodaySeconds: number;
	studyWeekSeconds: number;
	studyMetacognition: StudyMetacognitionSummary | null;
}
