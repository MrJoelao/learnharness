/**
 * Isolated, persistent draft staging for topic-split v3 (`/plan`, `/refine`,
 * cancel, and future durable `/commit`).
 *
 * Every draft gets its own directory under `<data>/topic-split-drafts/<draftId>/`
 * with immutable converted files under `materials/<sourceId>.md` and a
 * `draft.json` manifest. Staging NEVER writes to shared `data/graph/materials/`
 * and NEVER starts background extraction. Duplicate filenames receive distinct
 * draft-scoped `sourceId`s so every uploaded file stays addressable.
 */

import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { mapInBatches } from "../core/map-in-batches.ts";
import { datasetGeneration, isRestoreBlocked, tryEnterAdmittedWrite } from "../core/restore-gate.ts";
import * as path from "node:path";
import { Value } from "typebox/value";
import { PATHS } from "../../config.ts";
import { IMPORT_EXTENSIONS, MAX_IMPORT_BYTES, validNotesPath } from "../../lib/notes-import-limits.ts";
import { topicDraftSchema } from "../core/contracts/topic-split.ts";
import {
	countLines,
	pageOffsets,
	preparedTopicProblems,
	type SplitDraftDocument,
	type TopicDocuments,
	type TopicDraft,
} from "../core/topic-split.ts";
import { writeFileAtomic, writeFileAtomicSync } from "../store/atomic-write.ts";
import { readNotesFile } from "./notes-file.ts";

export const TOPIC_SPLIT_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
const stagingDrafts = new Set<string>();
let lastSweep: { generation: number; time: number } | undefined;
const DRAFT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TopicSplitDraftStatus = "active" | "committed" | "cancelled";

export interface StoredTopicSplitDraftDocument extends SplitDraftDocument {
	path: string;
	notice?: string;
	/** Measured physical PDF page count when converted from a real PDF.
	 *  Omitted for marker-bearing MD/TXT uploads so validation uses real marker bounds. */
	physicalPages?: number;
}

export interface StoredTopicSplitDraft {
	draftId: string;
	status: TopicSplitDraftStatus;
	createdAt: string;
	updatedAt: string;
	expiresAt: string;
	targetGroupId?: string;
	documents: StoredTopicSplitDraftDocument[];
}

interface ActiveDraftLease {
	activeCount: number;
	controllers: Set<AbortController>;
}

interface DraftGlobal {
	__lhTopicSplitDraftLeases?: Map<string, ActiveDraftLease>;
}

function leases(): Map<string, ActiveDraftLease> {
	return ((globalThis as DraftGlobal).__lhTopicSplitDraftLeases ??= new Map());
}

export function isValidDraftId(draftId: unknown): draftId is string {
	return typeof draftId === "string" && DRAFT_UUID_RE.test(draftId);
}

/** Globally draft-scoped staged document ID so a sourceId copied from another
 *  draft cannot pass validation on `/refine` or `/commit`. Legacy `dsrc_<n>`
 *  manifests remain readable in their own directory so pre-upgrade drafts and
 *  committed receipts keep their original IDs and intent hashes. */
export function draftSourceIdFor(draftId: string, index: number): string {
	const hash = createHash("sha256").update(`topic-split-draft-source:${draftId}:${index + 1}`).digest("hex").slice(0, 12);
	return `dsrc_${hash}`;
}

export function topicSplitDraftsRoot(): string {
	return path.join(/* turbopackIgnore: true */ PATHS.data, "topic-split-drafts");
}

export function topicSplitDraftDir(draftId: string): string {
	return path.join(/* turbopackIgnore: true */ topicSplitDraftsRoot(), draftId);
}

/** Durable commit receipts live outside ephemeral draft dirs so completed
 *  receipts survive draft material cleanup. */
export function topicSplitCommitsRoot(): string {
	return path.join(/* turbopackIgnore: true */ PATHS.data, "topic-split-commits");
}

export function topicSplitCommitPath(draftId: string): string {
	return path.join(/* turbopackIgnore: true */ topicSplitCommitsRoot(), `${draftId}.json`);
}

export function archivedTopicSplitCommitPath(draftId: string): string {
	return path.join(topicSplitCommitsRoot(), "settled", draftId.slice(0, 2), `${draftId}.json`);
}

/** True when a durable commit intent has been recorded for `draftId`, even if
 *  a crash happened before `draft.json` was marked committed. */
export function hasTopicSplitCommit(draftId: string): boolean {
	if (!isValidDraftId(draftId)) return false;
	return fs.existsSync(/* turbopackIgnore: true */ topicSplitCommitPath(draftId))
		|| fs.existsSync(/* turbopackIgnore: true */ archivedTopicSplitCommitPath(draftId));
}

/** Single source of truth for whether a topic-split background extraction entry
 *  has reached a terminal state (completed, permanent failure, or explicit
 *  permanent cancellation). Transient failures and interrupts remain unsettled. */
export function isTopicSplitExtractionTerminal(
	entry: { status?: unknown; permanent?: unknown } | null | undefined,
): boolean {
	if (!entry) return false;
	return entry.status === "completed"
		|| (entry.status === "failed" && entry.permanent === true)
		|| (entry.status === "cancelled" && entry.permanent === true);
}

/** Single source of truth for whether a commit receipt is settled and its
 *  ephemeral draft directory is safe to delete. */
export function isTopicSplitReceiptSettled(
	receipt: { completedAt?: unknown; extractions?: unknown } | null | undefined,
): boolean {
	if (typeof receipt?.completedAt !== "string" || !receipt.completedAt) return false;
	const extractions = Array.isArray(receipt.extractions) ? receipt.extractions : [];
	return extractions.every((entry) => isTopicSplitExtractionTerminal(entry as { status?: unknown; permanent?: unknown }));
}

async function isCommitReceiptSettledForCleanup(draftId: string): Promise<boolean> {
	try {
		const raw = await fsp.readFile(/* turbopackIgnore: true */ topicSplitCommitPath(draftId), "utf-8").catch((error: NodeJS.ErrnoException) => {
			if (error.code !== "ENOENT") throw error;
			return fsp.readFile(/* turbopackIgnore: true */ archivedTopicSplitCommitPath(draftId), "utf-8");
		});
		return isTopicSplitReceiptSettled(JSON.parse(raw) as { completedAt?: unknown; extractions?: unknown });
	} catch {
		return false;
	}
}

function draftDirFor(draftId: string): string {
	return path.join(/* turbopackIgnore: true */ topicSplitDraftsRoot(), draftId);
}

function draftManifestPath(draftId: string): string {
	return path.join(/* turbopackIgnore: true */ draftDirFor(draftId), "draft.json");
}

function draftMaterialsDir(draftId: string): string {
	return path.join(/* turbopackIgnore: true */ draftDirFor(draftId), "materials");
}

function writeManifest(draft: StoredTopicSplitDraft): void {
	fs.mkdirSync(draftDirFor(draft.draftId), { recursive: true });
	writeFileAtomicSync(draftManifestPath(draft.draftId), JSON.stringify(draft, null, 2));
}

function isExpired(draft: StoredTopicSplitDraft, now = Date.now()): boolean {
	const expiry = Date.parse(draft.expiresAt);
	return Number.isFinite(expiry) && expiry <= now;
}

export function toPublicDraftDocuments(docs: readonly StoredTopicSplitDraftDocument[]): SplitDraftDocument[] {
	return docs.map(({ path: _path, notice: _notice, physicalPages: _physicalPages, ...pub }) => pub);
}

export function readTopicSplitDraft(draftId: string): StoredTopicSplitDraft | null {
	if (!isValidDraftId(draftId)) return null;
	try {
		const raw = fs.readFileSync(draftManifestPath(draftId), "utf-8");
		return parseManifest(raw, draftId);
	} catch {
		return null;
	}
}

function parseManifest(raw: string, draftId: string): StoredTopicSplitDraft | null {
	const parsed = JSON.parse(raw) as StoredTopicSplitDraft;
	if (!parsed || parsed.draftId !== draftId || !Array.isArray(parsed.documents)) return null;
	return parsed;
}

/** Validate an edited or submitted topic list against a draft's immutable documents. */
export function validateDraftTopics(
	input: { subject: unknown; topics: unknown },
	docs: TopicDocuments,
	opts?: { maxTopics?: number },
): { ok: true; subject: string; topics: TopicDraft[] } | { ok: false; error: string } {
	if (typeof input.subject !== "string") return { ok: false, error: "Invalid subject." };
	const subject = input.subject.trim();
	if (!subject || subject.length > 80) return { ok: false, error: "Subject must be 1 to 80 characters." };
	if (!Array.isArray(input.topics) || input.topics.length === 0) {
		return { ok: false, error: "Provide at least 1 topic." };
	}
	const max = opts?.maxTopics ?? 20;
	if (input.topics.length > max) {
		return { ok: false, error: `At most ${max} topics are allowed.` };
	}

	const seenIds = new Set<string>();
	const topics: TopicDraft[] = [];

	for (const raw of input.topics) {
		if (!Value.Check(topicDraftSchema, raw)) {
			return { ok: false, error: "One or more topics have an invalid shape." };
		}
		const id = raw.id.trim();
		const title = raw.title.trim();
		const goal = raw.goal.trim();
		if (!id) return { ok: false, error: "Topic id must not be empty." };
		if (seenIds.has(id)) return { ok: false, error: `Duplicate topic id "${id}".` };
		seenIds.add(id);
		if (!title || title.length > 80) return { ok: false, error: `Topic "${id}" title must be 1 to 80 characters.` };
		if (!goal || goal.length > 600) return { ok: false, error: `Topic "${id}" goal must be 1 to 600 characters.` };
		const problems = preparedTopicProblems(raw, docs);
		if (problems.length > 0) return { ok: false, error: `Topic "${id}": ${problems.join("; ")}` };
		topics.push({ id, title, goal, material: raw.material });
	}
	return { ok: true, subject, topics };
}

async function removeDraftDir(draftId: string): Promise<void> {
	try {
		const retired = path.join(topicSplitDraftsRoot(), `.expired-${draftId}`);
		fs.renameSync(draftDirFor(draftId), retired);
		await fsp.rm(retired, { recursive: true, force: true });
	} catch {
		// Best effort cleanup; next sweep retries.
	}
}

function hasActiveLease(draftId: string): boolean {
	return (leases().get(draftId)?.activeCount ?? 0) > 0;
}

/** Delete expired active drafts and cancelled drafts whose leases are idle.
 *  Drafts with an active or unsettled commit intent are preserved until durable
 *  commit + background extraction finish (the commit receipt itself lives
 *  separately and is never deleted here). */
export async function sweepExpiredTopicSplitDrafts(now = Date.now()): Promise<number> {
	const generation = datasetGeneration();
	let entries: fs.Dirent[];
	try {
		entries = await fsp.readdir(/* turbopackIgnore: true */ topicSplitDraftsRoot(), { withFileTypes: true });
	} catch {
		return 0;
	}
	let removed = 0;
	for (const entry of entries) {
		if (datasetGeneration() !== generation || isRestoreBlocked()) break;
		const id = entry.name;
		if (!entry.isDirectory()) continue;
		if (id.startsWith(".expired-") && isValidDraftId(id.slice(9))) {
			await fsp.rm(path.join(topicSplitDraftsRoot(), id), { recursive: true, force: true });
			continue;
		}
		if (!isValidDraftId(id) || stagingDrafts.has(id) || hasActiveLease(id)) continue;
		const committed = hasTopicSplitCommit(id);
		if (committed) {
			if (!await isCommitReceiptSettledForCleanup(id)) continue;
		} else {
			let draft: StoredTopicSplitDraft | null = null;
			try {
				draft = parseManifest(await fsp.readFile(/* turbopackIgnore: true */ draftManifestPath(id), "utf-8"), id);
			} catch {
				// Orphaned directory or invalid manifest.
			}
			if (draft && (draft.status === "committed" || (draft.status !== "cancelled" && !isExpired(draft, now)))) continue;
		}
		// Commit acceptance or a new lease can race the asynchronous reads.
		if (datasetGeneration() !== generation || isRestoreBlocked() || stagingDrafts.has(id)
			|| hasActiveLease(id) || committed !== hasTopicSplitCommit(id)) continue;
		const retired = path.join(topicSplitDraftsRoot(), `.expired-${id}`);
		try {
			fs.renameSync(draftDirFor(id), retired);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw error;
		}
		removed++;
		await fsp.rm(retired, { recursive: true, force: true });
	}
	return removed;
}

/** Stage uploaded files into a new isolated draft directory. Reuses the same
 *  file/name/size/PDF conversion constraints as `stageSessionDocuments`, while
 *  keeping every file isolated under a unique draft-scoped `sourceId`. */
export async function createTopicSplitDraft(
	files: readonly File[],
	opts?: { targetGroupId?: string; ttlMs?: number; now?: number },
): Promise<{ ok: true; draft: StoredTopicSplitDraft } | { ok: false; error: string }> {
	if (!files.length) return { ok: false, error: "Attach at least one document." };
	if (files.reduce((total, file) => total + file.size, 0) > MAX_IMPORT_BYTES) {
		return { ok: false, error: "Session documents are too large. Max 25 MB in total." };
	}

	const generation = datasetGeneration();
	for (const file of files) {
		if (!validNotesPath(file.name, file.name)) {
			return { ok: false, error: `"${file.name}" is not a usable file name.` };
		}
		if (!IMPORT_EXTENSIONS.test(file.name)) {
			return { ok: false, error: `${file.name}: This file type isn't supported. Use text, Markdown, or PDF.` };
		}
	}
	const converted = await mapInBatches(files, 2, readNotesFile);
	for (const [index, notes] of converted.entries()) {
		if (notes.kind === "refused") return { ok: false, error: `${files[index]!.name}: ${notes.error}` };
	}

	const nowMs = opts?.now ?? Date.now();
	const release = generation === datasetGeneration() ? tryEnterAdmittedWrite() : null;
	if (!release) return { ok: false, error: "Restore from sync is in progress." };
	if (opts?.now === undefined && (lastSweep?.generation !== generation || nowMs - lastSweep.time >= 60_000)) {
		lastSweep = { generation, time: nowMs };
		void sweepExpiredTopicSplitDrafts(nowMs).catch((error: unknown) =>
			console.warn("[topic-split] Could not sweep expired drafts:", error));
	}

	const draftId = randomUUID();
	const matDir = draftMaterialsDir(draftId);
	stagingDrafts.add(draftId);
	const checkGeneration = () => {
		if (generation !== datasetGeneration()) throw new Error("Restore from sync is in progress.");
	};

	const documents: StoredTopicSplitDraftDocument[] = [];
	try {
		await fsp.mkdir(matDir, { recursive: true });
		for (const [i, item] of converted.entries()) {
			if (item.kind === "refused") throw new Error(item.error);
			const name = files[i]!.name;
			const sourceId = draftSourceIdFor(draftId, i);
			const docPath = path.join(/* turbopackIgnore: true */ matDir, `${sourceId}.md`);
			await writeFileAtomic(docPath, item.text, checkGeneration);

			const textPages = pageOffsets(item.text);
			if (item.pageCount !== undefined && item.pageCount > 0) {
				documents.push({
					sourceId,
					name,
					path: docPath,
					pages: item.pageCount,
					physicalPages: item.pageCount,
					textPages: textPages.length,
					...(item.notice ? { notice: item.notice } : {}),
				});
			} else if (textPages.length > 0) {
				documents.push({
					sourceId,
					name,
					path: docPath,
					pages: textPages.length,
					textPages: textPages.length,
					...(item.notice ? { notice: item.notice } : {}),
				});
			} else {
				const { lines, nonblankLines } = countLines(item.text);
				documents.push({
					sourceId,
					name,
					path: docPath,
					...(lines > 0 ? { lines } : {}),
					nonblankLines,
					...(item.notice ? { notice: item.notice } : {}),
				});
			}
		}

		const createdAt = new Date(nowMs).toISOString();
		const expiresAt = new Date(nowMs + (opts?.ttlMs ?? TOPIC_SPLIT_DRAFT_TTL_MS)).toISOString();
		const draft: StoredTopicSplitDraft = {
			draftId,
			status: "active",
			createdAt,
			updatedAt: createdAt,
			expiresAt,
			...(opts?.targetGroupId ? { targetGroupId: opts.targetGroupId } : {}),
			documents,
		};
		await writeFileAtomic(draftManifestPath(draftId), JSON.stringify(draft, null, 2), checkGeneration);
		return { ok: true, draft };
	} catch (error) {
		if (generation === datasetGeneration()) await fsp.rm(draftDirFor(draftId), { recursive: true, force: true }).catch(() => undefined);
		return { ok: false, error: error instanceof Error ? error.message : "Could not stage draft documents." };
	} finally {
		stagingDrafts.delete(draftId);
		release();
	}
}

export type DraftLeaseResult<T> =
	| { ok: true; value: T }
	| { ok: false; reason: "not_found" | "expired" | "cancelled" | "committed" };

/** Run an operation holding a use-lease on an active draft. Aborts cleanly if
 *  the caller's signal or `cancelTopicSplitDraft` fires (or if a commit claims
 *  the draft), and defers directory removal until the last lease releases. */
export async function withDraftLease<T>(
	draftId: string,
	callerSignal: AbortSignal | undefined,
	fn: (draft: StoredTopicSplitDraft, signal: AbortSignal) => Promise<T>,
	now = Date.now(),
): Promise<DraftLeaseResult<T>> {
	if (hasTopicSplitCommit(draftId)) return { ok: false, reason: "committed" };
	const draft = readTopicSplitDraft(draftId);
	if (!draft) return { ok: false, reason: "not_found" };
	if (draft.status === "committed") return { ok: false, reason: "committed" };
	if (draft.status === "cancelled") return { ok: false, reason: "cancelled" };
	if (isExpired(draft, now)) {
		if (!hasActiveLease(draftId) && !hasTopicSplitCommit(draftId)) await removeDraftDir(draftId);
		return { ok: false, reason: "expired" };
	}

	const generation = datasetGeneration();
	const controller = new AbortController();
	const onCallerAbort = () => controller.abort(callerSignal?.reason);
	if (callerSignal?.aborted) controller.abort(callerSignal.reason);
	else callerSignal?.addEventListener("abort", onCallerAbort, { once: true });

	const table = leases();
	const entry = table.get(draftId) ?? { activeCount: 0, controllers: new Set<AbortController>() };
	entry.activeCount++;
	entry.controllers.add(controller);
	table.set(draftId, entry);

	try {
		const value = await fn(draft, controller.signal);
		return { ok: true, value };
	} finally {
		callerSignal?.removeEventListener("abort", onCallerAbort);
		entry.activeCount--;
		entry.controllers.delete(controller);
		if (entry.activeCount === 0) {
			table.delete(draftId);
			if (generation === datasetGeneration() && !isRestoreBlocked() && !hasTopicSplitCommit(draftId)) {
				const latest = readTopicSplitDraft(draftId);
				if (latest && latest.status === "cancelled") await removeDraftDir(draftId);
			}
		}
	}
}

/** Abort any active non-commit leases on `draftId` (e.g., when a commit is accepted). */
export function abortActiveDraftLeases(draftId: string, reason = "Draft committed"): number {
	const entry = leases().get(draftId);
	if (!entry || entry.activeCount === 0) return 0;
	let count = 0;
	for (const controller of entry.controllers) {
		if (!controller.signal.aborted) {
			controller.abort(new Error(reason));
			count++;
		}
	}
	return count;
}

/** Abort all active draft leases across all drafts (e.g., when a sync restore begins). */
export function abortAllActiveDraftLeases(reason = "Restore from sync"): number {
	let count = 0;
	for (const entry of leases().values()) {
		for (const controller of entry.controllers) {
			if (!controller.signal.aborted) {
				controller.abort(new Error(reason));
				count++;
			}
		}
	}
	return count;
}

export type CancelDraftResult =
	| { ok: true; cancelled: boolean; deferred: boolean }
	| { ok: false; reason: "committed" };

/** Safely cancel a draft: marks it cancelled, aborts in-flight operations, and
 *  removes staged files immediately when idle (or upon last lease release).
 *  Idempotent for already cancelled or missing drafts. Refuses committed drafts
 *  (including drafts whose commit receipt exists before manifest update). */
export function cancelTopicSplitDraft(draftId: string): CancelDraftResult {
	if (!isValidDraftId(draftId)) return { ok: true, cancelled: false, deferred: false };
	if (hasTopicSplitCommit(draftId)) return { ok: false, reason: "committed" };
	const draft = readTopicSplitDraft(draftId);
	if (!draft) return { ok: true, cancelled: false, deferred: false };
	if (draft.status === "committed") return { ok: false, reason: "committed" };

	if (draft.status === "active") {
		writeManifest({ ...draft, status: "cancelled", updatedAt: new Date().toISOString() });
	}

	const entry = leases().get(draftId);
	if (entry && entry.activeCount > 0) {
		for (const controller of entry.controllers) controller.abort(new Error("Draft cancelled"));
		return { ok: true, cancelled: draft.status === "active", deferred: true };
	}
	void removeDraftDir(draftId);
	return { ok: true, cancelled: draft.status === "active", deferred: false };
}

/** Reserve a draft for durable commit so TTL sweeps and cancel requests do not
 *  remove its immutable source files before commit and extraction finish.
 *  When a durable commit receipt already exists, promotes even a draft that
 *  crashed before its manifest transitioned out of `active`. */
export function markTopicSplitDraftCommitted(draftId: string): StoredTopicSplitDraft | null {
	const draft = readTopicSplitDraft(draftId);
	if (!draft) return null;
	if (draft.status === "cancelled" && !hasTopicSplitCommit(draftId)) return null;
	if (draft.status === "committed") return draft;
	const updated: StoredTopicSplitDraft = { ...draft, status: "committed", updatedAt: new Date().toISOString() };
	writeManifest(updated);
	return updated;
}

/** Remove a draft directory once durable commit + extraction no longer need it.
 *  Never removes the separate durable commit receipt. */
export function deleteTopicSplitDraft(draftId: string): boolean {
	if (!isValidDraftId(draftId) || hasActiveLease(draftId)) return false;
	void removeDraftDir(draftId);
	return true;
}
