"use client";

import { ColdAssessmentView } from "@/components/cold-assessment-view";
import { TeachBackView } from "@/components/teach-back-view";
import type { ClientColdAssessment, ClientTeachBack } from "@/src/core";

export type PreloadedCourseAttempt =
	| { kind: "assessment"; record: ClientColdAssessment }
	| { kind: "recall"; record: ClientTeachBack };

export function CourseAttempt({ attempt, courseHref, courseId }: {
	attempt: PreloadedCourseAttempt;
	courseHref: string;
	courseId: string;
}) {
	return attempt.kind === "assessment"
		? <ColdAssessmentView initialAssessment={attempt.record} courseHref={courseHref} />
		: <TeachBackView initialTeachBack={attempt.record} courseHref={courseHref} courseId={courseId} />;
}
