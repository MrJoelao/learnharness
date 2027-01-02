import * as fs from "node:fs";
import * as path from "node:path";
import { MEMORY_FILES } from "../../config.ts";
import type { MemoryObservation } from "../core/contracts/memory.ts";
import type { MemoryStore } from "../core/ports.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

interface StoredMemoryFile {
	version: 1;
	observations: MemoryObservation[];
}

function isValidObservation(value: unknown): value is MemoryObservation {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const v = value as Record<string, unknown>;
	return (
		typeof v.id === "string" &&
		v.id.length > 0 &&
		typeof v.chatId === "string" &&
		typeof v.source === "string" &&
		typeof v.at === "string" &&
		Array.isArray(v.nodeIds) &&
		typeof v.correct === "boolean"
	);
}

function sameStringList(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
	const left = a ?? [];
	const right = b ?? [];
	if (left.length !== right.length) return false;
	for (let i = 0; i < left.length; i++) {
		if (left[i] !== right[i]) return false;
	}
	return true;
}

function observationChanged(prev: MemoryObservation, next: MemoryObservation): boolean {
	return (
		prev.at !== next.at ||
		prev.correct !== next.correct ||
		prev.dontKnow !== next.dontKnow ||
		prev.confidence !== next.confidence ||
		prev.rung !== next.rung ||
		prev.outcome !== next.outcome ||
		prev.missClass !== next.missClass ||
		prev.retest !== next.retest ||
		!sameStringList(prev.nodeIds, next.nodeIds) ||
		!sameStringList(prev.anchorMessageIds, next.anchorMessageIds)
	);
}

const EMPTY_OBSERVATIONS: MemoryObservation[] = [];

export function createMemoryStore(filePath: string = MEMORY_FILES.observations): MemoryStore {
	let cached: { mtimeMs: number; size: number; observations: MemoryObservation[] } | null = null;

	const readObservations = (): MemoryObservation[] => {
		try {
			const stat = fs.statSync(filePath);
			if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
				return cached.observations;
			}
			const raw = fs.readFileSync(filePath, "utf8");
			const parsed = JSON.parse(raw) as Partial<StoredMemoryFile>;
			const observations = parsed && Array.isArray(parsed.observations)
				? parsed.observations.filter(isValidObservation)
				: [];
			cached = { mtimeMs: stat.mtimeMs, size: stat.size, observations };
			return observations;
		} catch {
			cached = null;
			return EMPTY_OBSERVATIONS;
		}
	};

	const writeObservations = (observations: MemoryObservation[]): void => {
		fs.mkdirSync(path.dirname(filePath), { recursive: true });
		const payload: StoredMemoryFile = { version: 1, observations };
		writeFileAtomicSync(filePath, JSON.stringify(payload, null, 2));
		try {
			const stat = fs.statSync(filePath);
			cached = { mtimeMs: stat.mtimeMs, size: stat.size, observations };
		} catch {
			cached = null;
		}
	};

	return {
		readObservations,
		upsertObservations(incoming: readonly MemoryObservation[]): boolean {
			if (incoming.length === 0) return false;
			const current = readObservations();
			const byId = new Map<string, MemoryObservation>(current.map((obs) => [obs.id, obs]));
			let changed = false;
			for (const obs of incoming) {
				const prev = byId.get(obs.id);
				if (!prev || observationChanged(prev, obs)) {
					byId.set(obs.id, obs);
					changed = true;
				}
			}
			if (!changed) return false;
			writeObservations([...byId.values()]);
			return true;
		},
		clear(): void {
			cached = null;
			try {
				fs.rmSync(filePath, { force: true });
			} catch {
				// Already absent.
			}
		},
	};
}

export const memoryStore: MemoryStore = createMemoryStore();
