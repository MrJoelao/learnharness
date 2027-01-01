import { PATHS } from "../../config.ts";
import { toColdAssessmentSummary } from "../core/assessment.ts";
import type { ColdAssessmentRecord } from "../core/contracts/assessment.ts";
import type { AssessmentStore } from "../core/ports.ts";
import { createJsonDirStore, VALID_ENTITY_ID } from "./json-dir-store.ts";

function isValidRecord(value: unknown): value is ColdAssessmentRecord {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const v = value as Record<string, unknown>;
	return (
		typeof v.id === "string" &&
		VALID_ENTITY_ID.test(v.id) &&
		typeof v.title === "string" &&
		(v.status === "in_progress" || v.status === "grading" || v.status === "graded") &&
		Array.isArray(v.questions) &&
		typeof v.responses === "object" &&
		v.responses !== null
	);
}

export function createAssessmentStore(dirPath: string = PATHS.assessments): AssessmentStore {
	return createJsonDirStore({
		dirPath,
		entityName: "assessment",
		isValidRecord,
		toSummary: toColdAssessmentSummary,
	});
}

export const assessmentStore: AssessmentStore = createAssessmentStore();
