import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { TeachBackRecord, TeachBackSummary } from "../core/contracts/teach-back.ts";
import type { TeachBackStore } from "../core/ports.ts";
import { toTeachBackSummary } from "../core/teach-back.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

const VALID_ID = /^[A-Za-z0-9_-]{3,80}$/;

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
		VALID_ID.test(v.id) &&
		typeof v.title === "string" &&
		typeof v.status === "string" &&
		VALID_STATUSES.has(v.status) &&
		Array.isArray(v.targetPropositions) &&
		Array.isArray(v.targetChains) &&
		Array.isArray(v.probingTurns)
	);
}

export function createTeachBackStore(dirPath: string = PATHS.teachBacks): TeachBackStore {
	const fileFor = (id: string): string | null => {
		if (!VALID_ID.test(id)) return null;
		return path.join(dirPath, `${id}.json`);
	};

	const get = (id: string): TeachBackRecord | null => {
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

	const list = (): TeachBackSummary[] => {
		let entries: string[];
		try {
			entries = fs.readdirSync(dirPath);
		} catch {
			return [];
		}
		const summaries: TeachBackSummary[] = [];
		for (const entry of entries) {
			if (!entry.endsWith(".json")) continue;
			const id = entry.slice(0, -".json".length);
			const record = get(id);
			if (!record) continue;
			summaries.push(toTeachBackSummary(record));
		}
		summaries.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id));
		return summaries;
	};

	const save = (record: TeachBackRecord): void => {
		const target = fileFor(record.id);
		if (!target) throw new Error(`Invalid teach-back id: ${record.id}`);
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

export const teachBackStore: TeachBackStore = createTeachBackStore();
