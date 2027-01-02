import * as fs from "node:fs";
import * as path from "node:path";
import { writeFileAtomicSync } from "./atomic-write.ts";

export const VALID_ENTITY_ID = /^[A-Za-z0-9_-]{3,80}$/;

export interface JsonDirStore<TRecord extends { id: string }, TSummary> {
	list(): TSummary[];
	get(id: string): TRecord | null;
	save(record: TRecord): void;
	delete(id: string): boolean;
}

export function createJsonDirStore<
	TRecord extends { id: string },
	TSummary extends { id: string; createdAt: string },
>(options: {
	dirPath: string;
	entityName: string;
	isValidRecord: (value: unknown) => value is TRecord;
	toSummary: (record: TRecord) => TSummary;
	maxCacheEntries?: number;
}): JsonDirStore<TRecord, TSummary> {
	const { dirPath, entityName, isValidRecord, toSummary } = options;
	const maxCacheEntries = Math.max(1, options.maxCacheEntries ?? 256);
	const cache = new Map<string, { mtimeMs: number; ctimeMs: number; size: number; ino: number; record: TRecord; summary: TSummary }>();

	const setCache = (
		id: string,
		entry: { mtimeMs: number; ctimeMs: number; size: number; ino: number; record: TRecord; summary: TSummary },
	): void => {
		if (cache.has(id)) cache.delete(id);
		cache.set(id, entry);
		while (cache.size > maxCacheEntries) {
			const oldest = cache.keys().next().value;
			if (oldest === undefined) break;
			cache.delete(oldest);
		}
	};

	const fileFor = (id: string): string | null => {
		if (!VALID_ENTITY_ID.test(id)) return null;
		return path.join(dirPath, `${id}.json`);
	};

	const readEntry = (id: string): { record: TRecord; summary: TSummary } | null => {
		const target = fileFor(id);
		if (!target) return null;
		try {
			const stat = fs.statSync(target);
			const hit = cache.get(id);
			if (
				hit
				&& hit.mtimeMs === stat.mtimeMs
				&& hit.ctimeMs === stat.ctimeMs
				&& hit.size === stat.size
				&& hit.ino === stat.ino
			) {
				return hit;
			}
			const raw = fs.readFileSync(target, "utf8");
			const parsed: unknown = JSON.parse(raw);
			if (!isValidRecord(parsed)) {
				cache.delete(id);
				return null;
			}
			const entry = {
				mtimeMs: stat.mtimeMs,
				ctimeMs: stat.ctimeMs,
				size: stat.size,
				ino: stat.ino,
				record: parsed,
				summary: toSummary(parsed),
			};
			setCache(id, entry);
			return entry;
		} catch {
			cache.delete(id);
			return null;
		}
	};

	const get = (id: string): TRecord | null => {
		const hit = readEntry(id);
		return hit ? structuredClone(hit.record) : null;
	};

	const list = (): TSummary[] => {
		let entries: string[];
		try {
			entries = fs.readdirSync(dirPath);
		} catch {
			cache.clear();
			return [];
		}
		const liveIds = new Set<string>();
		const summaries: TSummary[] = [];
		for (const entry of entries) {
			if (!entry.endsWith(".json")) continue;
			const id = entry.slice(0, -".json".length);
			liveIds.add(id);
			const hit = readEntry(id);
			if (!hit) continue;
			summaries.push(hit.summary);
		}
		for (const cachedId of cache.keys()) {
			if (!liveIds.has(cachedId)) cache.delete(cachedId);
		}
		summaries.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id));
		return summaries;
	};

	const save = (record: TRecord): void => {
		const target = fileFor(record.id);
		if (!target) throw new Error(`Invalid ${entityName} id: ${record.id}`);
		fs.mkdirSync(dirPath, { recursive: true });
		writeFileAtomicSync(target, JSON.stringify(record, null, 2));
		try {
			const stat = fs.statSync(target);
			const snapshot = structuredClone(record);
			setCache(record.id, {
				mtimeMs: stat.mtimeMs,
				ctimeMs: stat.ctimeMs,
				size: stat.size,
				ino: stat.ino,
				record: snapshot,
				summary: toSummary(snapshot),
			});
		} catch {
			cache.delete(record.id);
		}
	};

	const remove = (id: string): boolean => {
		const target = fileFor(id);
		if (!target) return false;
		cache.delete(id);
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
