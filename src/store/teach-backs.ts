import { PATHS } from "../../config.ts";
import type { TeachBackRecord } from "../core/contracts/teach-back.ts";
import type { TeachBackStore } from "../core/ports.ts";
import { toTeachBackSummary } from "../core/teach-back.ts";
import { createJsonDirStore, VALID_ENTITY_ID } from "./json-dir-store.ts";

const VALID_STATUSES = new Set([
	"free_recall",
	"probing",
	"ready_to_evaluate",
	"evaluating",
	"evaluated",
]);

function isValidRecord(value: unknown): value is TeachBackRecord {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const v = value as Record<string, unknown>;
	return (
		typeof v.id === "string" &&
		VALID_ENTITY_ID.test(v.id) &&
		typeof v.title === "string" &&
		typeof v.status === "string" &&
		VALID_STATUSES.has(v.status) &&
		Array.isArray(v.targetPropositions) &&
		Array.isArray(v.targetChains) &&
		Array.isArray(v.probingTurns)
	);
}

export function createTeachBackStore(dirPath: string = PATHS.teachBacks): TeachBackStore {
	return createJsonDirStore({
		dirPath,
		entityName: "teach-back",
		isValidRecord,
		toSummary: toTeachBackSummary,
	});
}

export const teachBackStore: TeachBackStore = createTeachBackStore();
