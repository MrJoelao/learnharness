import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { toColdAssessmentSummary } from "../core/assessment.ts";
import type { ColdAssessmentRecord, ColdAssessmentSummary } from "../core/contracts/assessment.ts";
import type { AssessmentStore } from "../core/ports.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

const VALID_ID = /^[A-Za-z0-9_-]{3,80}$/;

function isValidRecord(value: unknown): value is ColdAssessmentRecord {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const v = value as Record<string, unknown>;
	return (
		typeof v.id === "string" &&
		VALID_ID.test(v.id) &&
		typeof v.title === "string" &&
		(v.status === "in_progress" || v.status === "grading" || v.status === "graded") &&
		Array.isArray(v.questions) &&
		typeof v.responses === "object" &&
		v.responses !== null
	);
}

export function createAssessmentStore(dirPath: string = PATHS.assessments): AssessmentStore {
	const fileFor = (id: string): string | null => {
		if (!VALID_ID.test(id)) return null;
		return path.join(dirPath, `${id}.json`);
	};

	const get = (id: string): ColdAssessmentRecord | null => {
		const target = fileFor(id);
		if (!target) return null;
		try {
			const raw = fs.readFileSync(target, "utf8");
			const parsed: unknown = JSON.parse(raw);
			return isValidRecord(parsed) ? parsed : null;
		} catch {
			return null;
		}
	};

	const list = (): ColdAssessmentSummary[] => {
		let entries: string[];
		try {
			entries = fs.readdirSync(dirPath);
		} catch {
			return [];
		}
		const summaries: ColdAssessmentSummary[] = [];
		for (const entry of entries) {
			if (!entry.endsWith(".json")) continue;
			const id = entry.slice(0, -".json".length);
			const record = get(id);
			if (!record) continue;
			summaries.push(toColdAssessmentSummary(record));
		}
		summaries.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id));
		return summaries;
	};

	const save = (record: ColdAssessmentRecord): void => {
		const target = fileFor(record.id);
		if (!target) throw new Error(`Invalid assessment id: ${record.id}`);
		fs.mkdirSync(dirPath, { recursive: true });
		writeFileAtomicSync(target, JSON.stringify(record, null, 2));
	};

	const remove = (id: string): boolean => {
		const target = fileFor(id);
		if (!target) return false;
		try {
			fs.rmSync(target);
			return true;
		} catch {
			return false;
		}
	};

	return {
		list,
		get,
		save,
		delete: remove,
	};
}

export const assessmentStore: AssessmentStore = createAssessmentStore();
