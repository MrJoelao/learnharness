/**
 * Durable, resumable commit machinery for topic-split v3 (`POST /api/topic-split/commit`).
 *
 * Design guarantees:
 * 1. The first accepted commit intent is written atomically to
 *    `<data>/topic-split-commits/<draftId>.json` BEFORE any side effect runs,
 *    outside the ephemeral draft directory so completed receipts survive draft
 *    material cleanup.
 * 2. Because draft helpers check `hasTopicSplitCommit(draftId)` first, there
 *    is no crash gap between persisting the accepted intent and protecting
 *    staged files from cancel, refine, or TTL sweeps.
 * 3. Replaying the exact same canonical request resumes unfinished work or
 *    returns the stable `{ groupId, firstChatId, chatIds }` result without
 *    recreating post-completion user-deleted chats. A different request with
 *    the same `draftId` receives 409 `commit_conflict` with zero side effects.
 * 4. Slice creation (`mat_<hash>.md` via `topicMaterial`), dormant chat
 *    creation (silent until organization lands), destination revalidation and
 *    order assignment (one synchronous event-loop turn against `organizationV2Store`),
 *    and per-document extraction handoff (deterministic draft-scoped source IDs,
 *    immutable staged snapshots, durable dedup) are all crash-safe and idempotent.
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import path from "node:path";
import * as fsp from "node:fs/promises";
import { loadTopicDocuments } from "../agent/subagents/topic-planner.ts";
import { Value } from "typebox/value";
import type { ChatSettings, SourceDocumentRef, TeachingStyleRef } from "../core/contracts.ts";
import { topicDraftSchema } from "../core/contracts/topic-split.ts";
import { abortExtraction, NotesImportError } from "../agent/subagents/extraction.ts";
import { mapInBatches } from "../core/map-in-batches.ts";
import { emptyCourse } from "../core/courses.ts";
import { emit } from "../core/events.ts";
import { applyOrganizationAction, chatKey, type ItemKey, type OrganizationV2 } from "../core/organization.ts";
import { bumpDatasetGeneration, datasetGeneration, isRestoreBlocked } from "../core/restore-gate.ts";
import { MAX_TOPICS_HARD, topicMaterial, type MaterialRange, type TopicDocuments, type TopicDraft } from "../core/topic-split.ts";
import { writeFileAtomic, writeFileAtomicSync } from "../store/atomic-write.ts";
import { readSettings as readSettingsRecord } from "../store/settings.ts";
import { PATHS } from "../../config.ts";
import { readCourseOrganization } from "./courses.ts";
import { extraction } from "./chat-handler.ts";
import { materialPathFor } from "./session-documents.ts";
import { sourceDirectory } from "./source-organization.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { rememberLastTeachingStyle, teachingStyleRefFor } from "./teaching-styles.ts";
import { groupIdFor, topicChatIdFor, topicMaterialIdFor } from "./topic-split.ts";
import {
	abortActiveDraftLeases,
	abortAllActiveDraftLeases,
	deleteTopicSplitDraft,
	isTopicSplitExtractionTerminal,
	isTopicSplitReceiptSettled,
	isValidDraftId,
	markTopicSplitDraftCommitted,
	readTopicSplitDraft,
	archivedTopicSplitCommitPath,
	topicSplitCommitPath,
	topicSplitCommitsRoot,
	topicSplitDraftDir,
	validateDraftTopics,
	type StoredTopicSplitDraftDocument,
} from "./topic-split-drafts.ts";

export interface TopicSplitCommitIntent {
	draftId: string;
	subject: string;
	topics: TopicDraft[];
	targetGroupId?: string;
	styleId?: string;
	teachingStyle?: TeachingStyleRef;
	settings?: ChatSettings;
}

export type TopicSplitExtractionStatus = "pending" | "enqueued" | "completed" | "failed" | "cancelled";

export interface TopicSplitCommitExtraction {
	draftSourceId: string;
	sourceId: string;
	name: string;
	contentSha256: string;
	snapshotPath: string;
	chunkTokens?: number;
	status: TopicSplitExtractionStatus;
	enqueuedAt?: string;
	finishedAt?: string;
	permanent?: boolean;
	error?: string;
}

export interface TopicSplitCommitReceipt {
	version: 1;
	draftId: string;
	acceptedAt: string;
	intentHash: string;
	intent: TopicSplitCommitIntent;
	groupId: string;
	firstChatId: string;
	chatIds: string[];
	documents: StoredTopicSplitDraftDocument[];
	slicesWrittenAt?: string;
	createdChatIds: string[];
	chatsCreatedAt?: string;
	organizationWrittenAt?: string;
	extractions: TopicSplitCommitExtraction[];
	completedAt?: string;
}

export interface TopicSplitExtractionRequest {
	draftId: string;
	draftSourceId: string;
	sourceId: string;
	filePath: string;
	text: string;
	contentSha256: string;
	chunkTokens?: number;
}

export type TopicSplitCommitErrorCode =
	| "invalid_request"
	| "draft_not_found"
	| "draft_cancelled"
	| "commit_conflict"
	| "destination_unavailable"
	| "commit_failed";

export type TopicSplitCommitResult =
	| {
		ok: true;
		groupId: string;
		firstChatId: string;
		chatIds: string[];
		replayed: boolean;
	}
	| {
		ok: false;
		status: 400 | 404 | 409 | 500;
		code: TopicSplitCommitErrorCode;
		error: string;
	};

export interface TopicSplitCommitDeps {
	/** Test seam for background original-source extraction enqueue. */
	enqueueExtraction?: (input: TopicSplitExtractionRequest, onAdmitted: () => void) => Promise<unknown>;
	/** Test seam for clock control. */
	now?: () => number;
}

interface ActiveExtractionEntry {
	sourceId: string;
	generation: number;
	promise: Promise<unknown>;
}

interface CommitGlobal {
	__lhTopicSplitCommitLocks?: Map<string, Promise<unknown>>;
	__lhTopicSplitActiveExtractions?: Map<string, ActiveExtractionEntry>;
}

function commitLocks(): Map<string, Promise<unknown>> {
	return ((globalThis as CommitGlobal).__lhTopicSplitCommitLocks ??= new Map());
}

function activeExtractions(): Map<string, ActiveExtractionEntry> {
	return ((globalThis as CommitGlobal).__lhTopicSplitActiveExtractions ??= new Map());
}

function isGenerationStale(generation: number): boolean {
	return generation !== datasetGeneration() || isRestoreBlocked();
}

function extractionKey(draftId: string, draftSourceId: string): string {
	return `${draftId}:${draftSourceId}`;
}

/** Invalidate all in-flight topic-split extraction callbacks, abort active
 *  extractions, and abort active draft leases when a sync restore replaces the
 *  dataset. Stale promises completing later become no-ops and cannot write
 *  ledgers, receipts, or delete drafts. */
export function resetTopicSplitStateOnRestore(): void {
	bumpDatasetGeneration();
	const active = activeExtractions();
	for (const entry of active.values()) {
		abortExtraction(entry.sourceId);
	}
	active.clear();
	abortAllActiveDraftLeases("Restore from sync");
}

function sha256Hex(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

export function extractionSourceIdFor(draftId: string, draftSourceId: string): string {
	return `src_${sha256Hex(`topic-split-source:${draftId}:${draftSourceId}`).slice(0, 12)}`;
}

function canonicalMaterialRange(range: MaterialRange): MaterialRange {
	if (range.kind === "pages") {
		return { kind: "pages", sourceId: range.sourceId, fromPage: range.fromPage, toPage: range.toPage };
	}
	if (range.kind === "lines") {
		return { kind: "lines", sourceId: range.sourceId, fromLine: range.fromLine, toLine: range.toLine };
	}
	return { kind: "whole", sourceId: range.sourceId };
}

function canonicalIntentKey(input: {
	draftId: string;
	subject: string;
	topics: readonly TopicDraft[];
	styleId?: string;
}): string {
	return JSON.stringify({
		draftId: input.draftId,
		subject: input.subject.trim(),
		topics: input.topics.map((topic) => ({
			id: topic.id.trim(),
			title: topic.title.trim(),
			goal: topic.goal.trim(),
			material: topic.material.map(canonicalMaterialRange),
		})),
		...(input.styleId !== undefined ? { styleId: input.styleId } : {}),
	});
}

function writeReceipt(receipt: TopicSplitCommitReceipt): void {
	fs.mkdirSync(topicSplitCommitsRoot(), { recursive: true });
	writeFileAtomicSync(topicSplitCommitPath(receipt.draftId), JSON.stringify(receipt, null, 2));
}

async function checkpointReceipt(
	draftId: string,
	progress: Pick<TopicSplitCommitReceipt, "slicesWrittenAt" | "chatsCreatedAt" | "organizationWrittenAt" | "completedAt">
		& Partial<Pick<TopicSplitCommitReceipt, "createdChatIds">>,
	generation: number,
): Promise<TopicSplitCommitReceipt> {
	const file = topicSplitCommitPath(draftId);
	const superseded = new Error("Commit receipt changed while staging a checkpoint.");
	for (;;) {
		const previous = await fsp.readFile(/* turbopackIgnore: true */ file, "utf8");
		const current = parseReceipt(previous, draftId);
		if (!current) throw new Error("Invalid topic-split commit receipt.");
		const next = { ...current, ...progress };
		try {
			await writeFileAtomic(file, JSON.stringify(next, null, 2), () => {
				if (isGenerationStale(generation)) throw new Error("Restore from sync is in progress.");
				// Cancellation and background extraction can update the receipt during fsync.
				if (fs.readFileSync(file, "utf8") !== previous) throw superseded;
			});
			return next;
		} catch (error) {
			if (error !== superseded) throw error;
		}
	}
}

function parseReceipt(raw: string, draftId: string): TopicSplitCommitReceipt | null {
	const parsed = JSON.parse(raw) as TopicSplitCommitReceipt;
	return parsed?.version === 1 && parsed.draftId === draftId && Array.isArray(parsed.chatIds)
		&& Array.isArray(parsed.extractions) ? parsed : null;
}

export function readTopicSplitCommit(draftId: string): TopicSplitCommitReceipt | null {
	if (!isValidDraftId(draftId)) return null;
	try {
		const activePath = topicSplitCommitPath(draftId);
		const file = fs.existsSync(/* turbopackIgnore: true */ activePath) ? activePath : archivedTopicSplitCommitPath(draftId);
		return parseReceipt(fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8"), draftId);
	} catch {
		return null;
	}
}

function isExpired(expiresAt: string, nowMs: number): boolean {
	const expiry = Date.parse(expiresAt);
	return Number.isFinite(expiry) && expiry <= nowMs;
}

function parseCommitShape(raw: {
	draftId?: unknown;
	subject?: unknown;
	topics?: unknown;
	styleId?: unknown;
}):
	| { ok: true; draftId: string; subject: string; topics: TopicDraft[]; styleId?: string }
	| { ok: false; error: string } {
	if (!isValidDraftId(raw.draftId)) return { ok: false, error: "Invalid draftId." };
	if (typeof raw.subject !== "string") return { ok: false, error: "Invalid subject." };
	const subject = raw.subject.trim();
	if (!subject || subject.length > 80) return { ok: false, error: "Subject must be 1 to 80 characters." };
	if (!Array.isArray(raw.topics) || raw.topics.length === 0) {
		return { ok: false, error: "Provide at least 1 topic." };
	}
	if (raw.topics.length > MAX_TOPICS_HARD) {
		return { ok: false, error: `At most ${MAX_TOPICS_HARD} topics are allowed.` };
	}
	if (raw.styleId !== undefined && raw.styleId !== null && typeof raw.styleId !== "string") {
		return { ok: false, error: "Invalid teaching style." };
	}
	const styleId = typeof raw.styleId === "string" ? raw.styleId : undefined;

	const seenIds = new Set<string>();
	const topics: TopicDraft[] = [];
	for (const entry of raw.topics) {
		if (!Value.Check(topicDraftSchema, entry)) {
			return { ok: false, error: "One or more topics have an invalid shape." };
		}
		const id = entry.id.trim();
		const title = entry.title.trim();
		const goal = entry.goal.trim();
		if (!id) return { ok: false, error: "Topic id must not be empty." };
		if (seenIds.has(id)) return { ok: false, error: `Duplicate topic id "${id}".` };
		seenIds.add(id);
		if (!title || title.length > 80) return { ok: false, error: `Topic "${id}" title must be 1 to 80 characters.` };
		if (!goal || goal.length > 600) return { ok: false, error: `Topic "${id}" goal must be 1 to 600 characters.` };
		topics.push({ id, title, goal, material: entry.material.map(canonicalMaterialRange) });
	}
	return { ok: true, draftId: raw.draftId, subject, topics, ...(styleId !== undefined ? { styleId } : {}) };
}

async function writeSliceFile(file: string, text: string, generation: number): Promise<void> {
	try {
		if ((await fsp.stat(/* turbopackIgnore: true */ file)).size === Buffer.byteLength(text)
			&& await fsp.readFile(/* turbopackIgnore: true */ file, "utf-8") === text) return;
	} catch {
		// Absent: write it atomically.
	}
	await fsp.mkdir(/* turbopackIgnore: true */ PATHS.materials, { recursive: true });
	await writeFileAtomic(file, text, () => {
		if (isGenerationStale(generation)) throw new Error("Restore from sync is in progress.");
	});
}

function snapshotStrongSettings(): ChatSettings | undefined {
	const strong = readSettingsRecord()?.models?.strong;
	if (!strong?.model) return undefined;
	return {
		model: { provider: strong.model.provider, id: strong.model.id },
		thinkingLevel: strong.thinkingLevel,
	};
}

function defaultEnqueueExtraction(input: TopicSplitExtractionRequest, onAdmitted: () => void): Promise<unknown> {
	const generation = datasetGeneration();
	return extraction.importNotes(
		{
			sourceId: input.sourceId,
			filePath: input.filePath,
			text: input.text,
			durable: {
				contentSha256: input.contentSha256,
				...(input.chunkTokens !== undefined ? { chunkTokens: input.chunkTokens } : {}),
			},
		},
		() => {
			if (isGenerationStale(generation)) return;
			if (isTopicSplitExtractionCancelled(input.draftId, input.draftSourceId)) {
				throw new NotesImportError("aborted", { nodes: 0, chains: 0 }, "Notes import cancelled.");
			}
			sourceDirectory.registerImport(input.filePath, input.sourceId);
			emit("sources-changed", {});
			onAdmitted();
		},
	);
}

function isTopicSplitExtractionCancelled(draftId: string, draftSourceId: string): boolean {
	const receipt = readTopicSplitCommit(draftId);
	const entry = receipt?.extractions.find((item) => item.draftSourceId === draftSourceId);
	return entry?.status === "cancelled" && entry.permanent === true;
}

function maybeCleanupSettledDraft(draftId: string, generation?: number): void {
	if (generation !== undefined && isGenerationStale(generation)) return;
	const receipt = readTopicSplitCommit(draftId);
	if (!isTopicSplitReceiptSettled(receipt)) return;
	deleteTopicSplitDraft(draftId);
	if (fs.existsSync(/* turbopackIgnore: true */ topicSplitDraftDir(draftId))) return;
	try {
		const activePath = topicSplitCommitPath(draftId);
		if (!fs.existsSync(/* turbopackIgnore: true */ activePath)) return;
		const archivedPath = archivedTopicSplitCommitPath(draftId);
		fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(archivedPath), { recursive: true });
		fs.renameSync(/* turbopackIgnore: true */ activePath, /* turbopackIgnore: true */ archivedPath);
	} catch (error) {
		console.warn(`[topic-split ${draftId}] could not archive settled commit:`, error);
	}
}

/** Durably mark matching non-completed topic-split commit extractions as
 *  permanently cancelled so late successes, retries, recovery sweeps, and
 *  source deletions never replay or resurrect them. Returns the number of
 *  extraction entries newly transitioned to permanent cancellation. */
export function cancelTopicSplitExtractionsBySourceIds(sourceIds: ReadonlySet<string>, reason: string): number {
	if (sourceIds.size === 0 || isRestoreBlocked()) return 0;
	const generation = datasetGeneration();
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(/* turbopackIgnore: true */ topicSplitCommitsRoot(), { withFileTypes: true });
	} catch {
		return 0;
	}
	const finishedAt = new Date().toISOString();
	let updatedCount = 0;
	for (const entry of entries) {
		if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
		const draftId = entry.name.slice(0, -5);
		const receipt = readTopicSplitCommit(draftId);
		if (!receipt) continue;
		let changed = false;
		const nextExtractions = receipt.extractions.map((ext) => {
			if (!sourceIds.has(ext.sourceId)) return ext;
			if (ext.status === "completed") return ext;
			if (ext.status === "cancelled" && ext.permanent === true) return ext;
			changed = true;
			updatedCount++;
			return {
				...ext,
				status: "cancelled" as const,
				permanent: true,
				finishedAt,
				error: reason,
			};
		});
		if (!changed) continue;
		writeReceipt({ ...receipt, extractions: nextExtractions });
		maybeCleanupSettledDraft(receipt.draftId, generation);
	}
	return updatedCount;
}

/** Durably cancel any matching non-completed topic-split extraction for a
 *  single deterministic `sourceId` (used by `POST /api/activity/abort`). */
export function cancelTopicSplitExtractionBySourceId(sourceId: string, reason = "Cancelled by user"): boolean {
	return cancelTopicSplitExtractionsBySourceIds(new Set([sourceId]), reason) > 0;
}

function recordExtractionSettlement(
	draftId: string,
	draftSourceId: string,
	outcome: { status: "enqueued" | "completed" | "failed"; permanent?: boolean; error?: string },
	nowMs: number,
	generation?: number,
): void {
	if (generation !== undefined && isGenerationStale(generation)) return;
	const latest = readTopicSplitCommit(draftId);
	if (!latest) return;
	const idx = latest.extractions.findIndex((entry) => entry.draftSourceId === draftSourceId);
	if (idx === -1) return;
	const next = latest.extractions.slice();
	const current = next[idx]!;
	// Explicit permanent cancellation always wins over late success, failure, or retry.
	if (current.status === "cancelled" && current.permanent === true) return;
	if (outcome.status === "enqueued") {
		next[idx] = {
			...current,
			status: "enqueued",
			...(outcome.error !== undefined ? { error: outcome.error } : {}),
		};
	} else {
		next[idx] = {
			...current,
			status: outcome.status,
			finishedAt: new Date(nowMs).toISOString(),
			...(outcome.permanent ? { permanent: true } : {}),
			...(outcome.error !== undefined ? { error: outcome.error } : {}),
		};
	}
	writeReceipt({ ...latest, extractions: next });
	maybeCleanupSettledDraft(draftId, generation);
}

async function settleUnsettledExtractions(
	initial: TopicSplitCommitReceipt,
	deps: TopicSplitCommitDeps | undefined,
	generation: number,
	alreadyCompleted: boolean,
	retryNonPermanentFailures = false,
	approvedDocs?: TopicDocuments,
): Promise<{ ok: true; receipt: TopicSplitCommitReceipt } | { ok: false; status: 500; code: "commit_failed"; error: string }> {
	const now = deps?.now ?? Date.now;
	const enqueue = deps?.enqueueExtraction ?? defaultEnqueueExtraction;
	const active = activeExtractions();
	const snapshots = new Map<string, { text: string; contentSha256: string } | { error: string }>();
	for (const entry of initial.extractions) {
		if (isGenerationStale(generation)) return { ok: true, receipt: initial };
		if (isTopicSplitExtractionTerminal(entry) || (entry.status === "failed" && !retryNonPermanentFailures)
			|| active.get(extractionKey(initial.draftId, entry.draftSourceId))?.generation === generation) continue;
		try {
			const approved = approvedDocs?.get(entry.draftSourceId);
			const text = approved?.markdown ?? await fsp.readFile(/* turbopackIgnore: true */ entry.snapshotPath, "utf-8");
			snapshots.set(entry.draftSourceId, { text, contentSha256: approved ? entry.contentSha256 : sha256Hex(text) });
		} catch (error) {
			snapshots.set(entry.draftSourceId, { error: error instanceof Error ? error.message : String(error) });
		}
	}
	// A running extraction can settle or be cancelled while a snapshot is read.
	let receipt = readTopicSplitCommit(initial.draftId) ?? initial;

	const beforeEnqueue = receipt;
	try {
		for (let i = 0; i < receipt.extractions.length; i++) {
			if (isGenerationStale(generation)) return { ok: true, receipt };
			const entry = receipt.extractions[i]!;
			if (isTopicSplitExtractionTerminal(entry)) continue;
			if (entry.status === "failed" && !retryNonPermanentFailures) continue;

			const key = extractionKey(receipt.draftId, entry.draftSourceId);
			const running = active.get(key);
			if (running && running.generation === generation) {
				// Already active in this process: deduplicate concurrent recovery/API calls.
				continue;
			}

			const snapshot = snapshots.get(entry.draftSourceId);
			if (!snapshot) continue;
			if ("error" in snapshot) {
				const message = `Could not read approved material for "${entry.name}": ${snapshot.error}`;
				if (alreadyCompleted) {
					const next = receipt.extractions.slice();
					next[i] = { ...entry, status: "failed", permanent: true, finishedAt: new Date(now()).toISOString(), error: message };
					receipt = { ...receipt, extractions: next };
					continue;
				}
				return { ok: false, status: 500, code: "commit_failed", error: message };
			}
			const { text } = snapshot;
			if (snapshot.contentSha256 !== entry.contentSha256) {
				const message = `Approved material for "${entry.name}" changed before extraction could start.`;
				if (alreadyCompleted) {
					const next = receipt.extractions.slice();
					next[i] = { ...entry, status: "failed", permanent: true, finishedAt: new Date(now()).toISOString(), error: message };
					receipt = { ...receipt, extractions: next };
					continue;
				}
				return { ok: false, status: 500, code: "commit_failed", error: message };
			}

			let jobPromise: Promise<unknown>;
			try {
				jobPromise = Promise.resolve(enqueue(
					{
						draftId: receipt.draftId,
						draftSourceId: entry.draftSourceId,
						sourceId: entry.sourceId,
						filePath: entry.name,
						text,
						contentSha256: entry.contentSha256,
						...(entry.chunkTokens !== undefined ? { chunkTokens: entry.chunkTokens } : {}),
					},
					() => {
						// Admission hook runs before upsertSource; caller guards stale generations.
					},
				));
			} catch (error) {
				return {
					ok: false,
					status: 500,
					code: "commit_failed",
					error: `Could not enqueue extraction for "${entry.name}": ${error instanceof Error ? error.message : String(error)}`,
				};
			}

			const next = receipt.extractions.slice();
			const { finishedAt: _finishedAt, permanent: _permanent, error: _error, ...rest } = entry;
			next[i] = { ...rest, status: "enqueued", enqueuedAt: new Date(now()).toISOString() };
			receipt = { ...receipt, extractions: next };

			active.set(key, { sourceId: entry.sourceId, generation, promise: jobPromise });
			void jobPromise.then(
				() => {
					if (active.get(key)?.promise === jobPromise) active.delete(key);
					if (isGenerationStale(generation)) return;
					try {
						recordExtractionSettlement(receipt.draftId, entry.draftSourceId, { status: "completed" }, now(), generation);
					} catch (error) {
						console.error(`[topic-split ${receipt.draftId}] failed to record extraction completion for ${entry.sourceId}:`, error);
					}
				},
				(error: unknown) => {
					if (active.get(key)?.promise === jobPromise) active.delete(key);
					if (isGenerationStale(generation)) return;
					const message = error instanceof Error ? error.message : String(error);
					const retryableInterruption = error instanceof NotesImportError && (error.outcome === "aborted" || error.outcome === "busy");
					console.error(`[topic-split ${receipt.draftId}] background extraction failed for ${entry.sourceId}:`, message);
					try {
						recordExtractionSettlement(
							receipt.draftId,
							entry.draftSourceId,
							retryableInterruption
								? { status: "enqueued", error: message }
								: { status: "failed", error: message },
							now(),
							generation,
						);
					} catch (recordError) {
						console.error(`[topic-split ${receipt.draftId}] failed to record extraction failure for ${entry.sourceId}:`, recordError);
					}
				},
			);
		}
	} finally {
		if (receipt !== beforeEnqueue && !isGenerationStale(generation)) writeReceipt(receipt);
	}

	return { ok: true, receipt };
}

/** Synchronously revalidate the destination (when appending to an existing
 *  subject folder), create the subject folder if new (even for a single topic),
 *  and append unplaced topic chats in order. No `await` between read and write,
 *  so concurrent commits targeting the same folder serialize cleanly. */
function placeCommittedTopics(
	receipt: TopicSplitCommitReceipt,
	docs: TopicDocuments,
): { ok: true } | { ok: false; status: 409; code: "destination_unavailable"; error: string } {
	const store = stores.organizationV2Store;
	const org = readCourseOrganization(store, stores.chatStore);
	let next: OrganizationV2 = org;
	if (org.folders.some((folder) => folder.id === receipt.groupId && folder.course?.appliedSplits?.includes(receipt.draftId))) {
		return { ok: true };
	}

	if (receipt.intent.targetGroupId) {
		const target = org.folders.find((folder) => folder.id === receipt.intent.targetGroupId);
		if (!target || target.archivedAt) {
			return {
				ok: false,
				status: 409,
				code: "destination_unavailable",
				error: "Destination folder no longer exists or is archived.",
			};
		}
	} else if (!org.folders.some((folder) => folder.id === receipt.groupId)) {
		next = applyOrganizationAction(
			next,
			{ action: "create-folder", name: receipt.intent.subject, parentId: null },
			new Set<ItemKey>(),
			{ id: receipt.groupId, createdAt: receipt.acceptedAt },
		);
	}

	const folder = next.folders.find((entry) => entry.id === receipt.groupId)!;
	const course = folder.course ?? (receipt.intent.targetGroupId ? undefined : emptyCourse());
	if (course) {
		const knownLessons = new Set(course.lessons.map((lesson) => lesson.chatId));
		const knownSources = new Set(course.sources.map((source) => source.sourceId));
		const lessons = receipt.intent.topics.flatMap((topic, index) => {
			const chatId = receipt.chatIds[index]!;
			const material = topic.material.flatMap((range) => {
				const source = receipt.extractions.find((entry) => entry.draftSourceId === range.sourceId);
				return source ? [{ ...range, sourceId: source.sourceId }] : [];
			});
			return knownLessons.has(chatId) ? [] : [{ chatId, title: topic.title, goal: topic.goal, material }];
		});
		const sources = receipt.extractions.flatMap((source) => {
			if (knownSources.has(source.sourceId)) return [];
			const physicalPages = docs.get(source.draftSourceId)?.pages;
			return [{ sourceId: source.sourceId, name: source.name, ...(physicalPages !== undefined ? { physicalPages } : {}) }];
		});
		next = {
			...next,
			folders: next.folders.map((entry) => entry.id === folder.id ? {
				...entry,
				course: {
					...course,
					appliedSplits: [...course.appliedSplits ?? [], receipt.draftId],
					lessons: [...course.lessons, ...lessons],
					sources: [...course.sources, ...sources],
				},
			} : entry),
		};
	}

	const placements = { ...next.placements };
	const siblingMax = Object.values(placements)
		.filter((placement) => placement.folderId === receipt.groupId)
		.reduce((max, placement) => Math.max(max, placement.order ?? 0), -1);
	let nextOrder = siblingMax + 1;

	for (const chatId of receipt.chatIds) {
		const key = chatKey(chatId);
		if (Object.hasOwn(placements, key)) continue;
		placements[key] = { folderId: receipt.groupId, order: nextOrder++ };
	}

	store.write({ ...next, placements });
	return { ok: true };
}

async function advanceReceipt(
	initial: TopicSplitCommitReceipt,
	docs: TopicDocuments,
	replayed: boolean,
	deps?: TopicSplitCommitDeps,
	retryNonPermanentFailures = false,
): Promise<TopicSplitCommitResult> {
	const now = deps?.now ?? Date.now;
	const generation = datasetGeneration();
	let receipt = initial;
	const docById = new Map(receipt.documents.map((doc) => [doc.sourceId, doc]));

	if (isGenerationStale(generation)) {
		return { ok: false, status: 409, code: "commit_conflict", error: "Restore from sync is in progress." };
	}

	if (receipt.completedAt) {
		// Never touch slices, chats, or folder placements once completed (so
		// post-completion user-deleted chats are never resurrected). Only recover
		// any persisted unsettled background extractions and clean up settled drafts.
		const extResult = await settleUnsettledExtractions(receipt, deps, generation, true, retryNonPermanentFailures);
		if (!extResult.ok) {
			return {
				ok: true,
				groupId: receipt.groupId,
				firstChatId: receipt.firstChatId,
				chatIds: receipt.chatIds,
				replayed: true,
			};
		}
		maybeCleanupSettledDraft(receipt.draftId, generation);
		return {
			ok: true,
			groupId: receipt.groupId,
			firstChatId: receipt.firstChatId,
			chatIds: receipt.chatIds,
			replayed: true,
		};
	}

	// Ensure manifest reflects committed status if the draft crashed right after receipt write.
	markTopicSplitDraftCommitted(receipt.draftId);
	abortActiveDraftLeases(receipt.draftId, "Draft committed");

	// 1. Atomic slices (pages, lines, or whole) via topicMaterial.
	if (!receipt.slicesWrittenAt) {
		await mapInBatches(receipt.intent.topics, 2, async (topic) => {
			if (isGenerationStale(generation)) return;
			const material = topicMaterial(topic, docs);
			if (!material.ok) throw new Error(`${topic.title}: ${material.error}`);
			const sourceId = topicMaterialIdFor(receipt.draftId, topic.id);
			await writeSliceFile(materialPathFor(sourceId), material.text, generation);
		});
		if (isGenerationStale(generation)) {
			return { ok: false, status: 409, code: "commit_conflict", error: "Restore from sync is in progress." };
		}
		receipt = await checkpointReceipt(receipt.draftId, { slicesWrittenAt: new Date(now()).toISOString() }, generation);
	}

	// 2. Dormant topic chats (silent until organization lands).
	if (!receipt.chatsCreatedAt) {
		const baseMs = Date.parse(receipt.acceptedAt);
		const createdSet = new Set(receipt.createdChatIds);
		const newlyCreated = !replayed;

		try {
			await mapInBatches(receipt.intent.topics, 4, async (topic, i) => {
				if (isGenerationStale(generation)) {
					return;
				}
				const chatId = receipt.chatIds[i]!;
				if (createdSet.has(chatId)) return;

				const materialId = topicMaterialIdFor(receipt.draftId, topic.id);
				const originNames = [...new Set(topic.material.map((range) => docById.get(range.sourceId)?.name ?? range.sourceId))];
				const sourceDocuments: SourceDocumentRef[] = [{
					sourceId: materialId,
					name: topic.title,
					path: materialPathFor(materialId),
					origin: topic.material,
					originNames,
				}];
				const stamp = new Date((Number.isFinite(baseMs) ? baseMs : now()) + i).toISOString();

				const staged = await stores.chatStore.stageChatRecord(
					{
						id: chatId,
						title: topic.title,
						createdAt: stamp,
						updatedAt: stamp,
						messages: [],
						...(receipt.intent.teachingStyle ? { teachingStyle: receipt.intent.teachingStyle } : {}),
						...(receipt.intent.settings ? { settings: receipt.intent.settings } : {}),
						sourceDocuments,
						pendingStart: { topicTitle: topic.title, goal: topic.goal },
						studyGroup: { groupId: receipt.groupId },
					},
				);
				try {
					if (isGenerationStale(generation)) return;
					staged?.publish();
					createdSet.add(chatId);
				} finally {
					staged?.discard();
				}
			});
			if (isGenerationStale(generation)) {
				return { ok: false, status: 409, code: "commit_conflict", error: "Restore from sync is in progress." };
			}
		} catch (error) {
			if (!isGenerationStale(generation) && createdSet.size !== receipt.createdChatIds.length) {
				writeReceipt({ ...(readTopicSplitCommit(receipt.draftId) ?? receipt), createdChatIds: receipt.chatIds.filter((id) => createdSet.has(id)) });
			}
			throw error;
		}

		if (newlyCreated && receipt.intent.teachingStyle && !isGenerationStale(generation)) {
			try {
				rememberLastTeachingStyle(receipt.intent.teachingStyle.id);
			} catch (error) {
				console.error(`[topic-split ${receipt.draftId}] remembering the last teaching style failed:`, error);
			}
		}

		receipt = await checkpointReceipt(receipt.draftId, {
			createdChatIds: receipt.chatIds.filter((id) => createdSet.has(id)),
			chatsCreatedAt: new Date(now()).toISOString(),
		}, generation);
	}

	// 3. Atomic organization append (or new subject folder even when topics.length === 1).
	if (!receipt.organizationWrittenAt) {
		if (isGenerationStale(generation)) {
			return { ok: false, status: 409, code: "commit_conflict", error: "Restore from sync is in progress." };
		}
		const destination = receipt.intent.targetGroupId
			? readCourseOrganization(stores.organizationV2Store, stores.chatStore).folders.find((folder) => folder.id === receipt.groupId)
			: undefined;
		if (!receipt.intent.targetGroupId || (destination?.course && !destination.archivedAt)) {
			await mapInBatches(receipt.extractions, 2, async (source) => {
				const doc = docs.get(source.draftSourceId);
				if (doc && !isGenerationStale(generation)) await writeSliceFile(materialPathFor(source.sourceId), doc.markdown, generation);
			});
		}
		if (isGenerationStale(generation)) {
			return { ok: false, status: 409, code: "commit_conflict", error: "Restore from sync is in progress." };
		}
		const placed = placeCommittedTopics(receipt, docs);
		if (!placed.ok) return placed;
		receipt = await checkpointReceipt(receipt.draftId, { organizationWrittenAt: new Date(now()).toISOString() }, generation);
	}

	// 4. Durable deduplicated enqueue of original-source extraction using immutable snapshots.
	const extResult = await settleUnsettledExtractions(receipt, deps, generation, false, false, replayed ? undefined : docs);
	if (!extResult.ok) return extResult;
	receipt = readTopicSplitCommit(receipt.draftId) ?? extResult.receipt;

	if (isGenerationStale(generation)) {
		return { ok: false, status: 409, code: "commit_conflict", error: "Restore from sync is in progress." };
	}

	receipt = await checkpointReceipt(receipt.draftId, { completedAt: new Date(now()).toISOString() }, generation);
	maybeCleanupSettledDraft(receipt.draftId, generation);

	return {
		ok: true,
		groupId: receipt.groupId,
		firstChatId: receipt.firstChatId,
		chatIds: receipt.chatIds,
		replayed,
	};
}

async function acceptAndCommit(
	raw: { draftId?: unknown; subject?: unknown; topics?: unknown; styleId?: unknown },
	deps?: TopicSplitCommitDeps,
	retryNonPermanentFailures = false,
): Promise<TopicSplitCommitResult> {
	const now = deps?.now ?? Date.now;
	const shape = parseCommitShape(raw);
	if (!shape.ok) {
		return { ok: false, status: 400, code: "invalid_request", error: shape.error };
	}

	const generation = datasetGeneration();
	const intentHash = sha256Hex(canonicalIntentKey(shape));

	// Fast path: existing durable receipt governs idempotent replay and 409 conflicts,
	// even if the ephemeral draft directory was already deleted.
	const existing = readTopicSplitCommit(shape.draftId);
	if (existing) {
		if (existing.intentHash !== intentHash) {
			return {
				ok: false,
				status: 409,
				code: "commit_conflict",
				error: "This draft was already committed with different settings or topics.",
			};
		}
		try {
			const docs = existing.organizationWrittenAt || existing.completedAt
				? new Map()
				: await loadTopicDocuments(readTopicSplitDraft(existing.draftId)?.documents ?? existing.documents);
			if (isGenerationStale(generation)) {
				return { ok: false, status: 409, code: "commit_conflict", error: "Restore from sync is in progress." };
			}
			return await advanceReceipt(existing, docs, true, deps, retryNonPermanentFailures);
		} catch (error) {
			return {
				ok: false,
				status: 500,
				code: "commit_failed",
				error: error instanceof Error ? error.message : "Could not complete topic split commit.",
			};
		}
	}

	// Confirm the draft and destination before persisting the accepted intent.
	const draft = readTopicSplitDraft(shape.draftId);
	if (!draft) {
		return { ok: false, status: 404, code: "draft_not_found", error: "Draft not found or expired." };
	}
	if (draft.status === "cancelled") {
		return { ok: false, status: 409, code: "draft_cancelled", error: "This draft was cancelled." };
	}
	if (draft.status === "committed") {
		return {
			ok: false,
			status: 409,
			code: "commit_conflict",
			error: "This draft is already committed without a readable commit receipt.",
		};
	}
	if (isExpired(draft.expiresAt, now())) {
		deleteTopicSplitDraft(draft.draftId);
		return { ok: false, status: 404, code: "draft_not_found", error: "Draft not found or expired." };
	}

	const docs = await loadTopicDocuments(draft.documents);
	if (isGenerationStale(generation)) {
		return { ok: false, status: 409, code: "commit_conflict", error: "Restore from sync is in progress." };
	}
	const latest = readTopicSplitDraft(shape.draftId);
	if (latest?.status === "cancelled") {
		return { ok: false, status: 409, code: "draft_cancelled", error: "This draft was cancelled." };
	}
	if (!latest || isExpired(latest.expiresAt, now())) {
		return { ok: false, status: 404, code: "draft_not_found", error: "Draft not found or expired." };
	}
	const validated = validateDraftTopics({ subject: shape.subject, topics: shape.topics }, docs, { maxTopics: MAX_TOPICS_HARD });
	if (!validated.ok) {
		return { ok: false, status: 400, code: "invalid_request", error: validated.error };
	}

	let teachingStyle: TeachingStyleRef | undefined;
	if (shape.styleId !== undefined) {
		const ref = teachingStyleRefFor(shape.styleId);
		if (!ref) {
			return { ok: false, status: 400, code: "invalid_request", error: "Unknown teaching style." };
		}
		teachingStyle = ref;
	}

	if (draft.targetGroupId) {
		let organization: OrganizationV2;
		try {
			organization = stores.organizationV2Store.read();
		} catch (error) {
			return {
				ok: false,
				status: 500,
				code: "commit_failed",
				error: error instanceof Error ? error.message : "Could not read folder organization.",
			};
		}
		const folder = organization.folders.find((entry) => entry.id === draft.targetGroupId);
		if (!folder || folder.archivedAt) {
			return {
				ok: false,
				status: 400,
				code: "destination_unavailable",
				error: "Destination folder no longer exists or is archived.",
			};
		}
	}

	const chunkTokens = effectiveSettings().graph.extractionChunkTokens;
	const extractions: TopicSplitCommitExtraction[] = [];
	for (const doc of draft.documents) {
		const text = docs.get(doc.sourceId)?.markdown;
		if (text === undefined) {
			return {
				ok: false,
				status: 500,
				code: "commit_failed",
				error: `Could not read staged material for "${doc.name}".`,
			};
		}
		extractions.push({
			draftSourceId: doc.sourceId,
			sourceId: extractionSourceIdFor(draft.draftId, doc.sourceId),
			name: doc.name,
			contentSha256: sha256Hex(text),
			snapshotPath: doc.path,
			chunkTokens,
			status: "pending",
		});
	}

	const acceptedAt = new Date(now()).toISOString();
	const groupId = draft.targetGroupId ?? groupIdFor(draft.draftId);
	const chatIds = validated.topics.map((topic) => topicChatIdFor(draft.draftId, topic.id));
	const settings = snapshotStrongSettings();

	const receipt: TopicSplitCommitReceipt = {
		version: 1,
		draftId: draft.draftId,
		acceptedAt,
		intentHash,
		intent: {
			draftId: draft.draftId,
			subject: validated.subject,
			topics: validated.topics.map((topic) => ({
				id: topic.id,
				title: topic.title,
				goal: topic.goal,
				material: topic.material.map(canonicalMaterialRange),
			})),
			...(draft.targetGroupId ? { targetGroupId: draft.targetGroupId } : {}),
			...(shape.styleId !== undefined ? { styleId: shape.styleId } : {}),
			...(teachingStyle ? { teachingStyle } : {}),
			...(settings ? { settings } : {}),
		},
		groupId,
		firstChatId: chatIds[0]!,
		chatIds,
		documents: draft.documents,
		createdChatIds: [],
		extractions,
	};

	// Persist the first accepted intent BEFORE any effect and BEFORE updating
	// draft.json so cancel/refine/sweep cannot delete staged files on crash.
	try {
		writeReceipt(receipt);
		markTopicSplitDraftCommitted(draft.draftId);
		abortActiveDraftLeases(draft.draftId, "Draft committed");
	} catch (error) {
		return {
			ok: false,
			status: 500,
			code: "commit_failed",
			error: error instanceof Error ? error.message : "Could not persist topic split commit intent.",
		};
	}

	try {
		return await advanceReceipt(receipt, docs, false, deps);
	} catch (error) {
		return {
			ok: false,
			status: 500,
			code: "commit_failed",
			error: error instanceof Error ? error.message : "Could not complete topic split commit.",
		};
	}
}

async function runCommit(
	raw: { draftId?: unknown; subject?: unknown; topics?: unknown; styleId?: unknown },
	deps: TopicSplitCommitDeps | undefined,
	retryNonPermanentFailures: boolean,
): Promise<TopicSplitCommitResult> {
	const draftId = typeof raw.draftId === "string" && isValidDraftId(raw.draftId) ? raw.draftId : null;
	if (!draftId) {
		return acceptAndCommit(raw, deps, retryNonPermanentFailures);
	}

	const locks = commitLocks();
	const prior = locks.get(draftId);
	const run = (prior?.catch(() => undefined) ?? Promise.resolve())
		.then(() => acceptAndCommit(raw, deps, retryNonPermanentFailures));
	locks.set(draftId, run);
	try {
		return await run;
	} finally {
		if (locks.get(draftId) === run) locks.delete(draftId);
	}
}

/** Commit or resume a topic-split draft, serialized per `draftId` while allowing
 *  distinct drafts targeting the same folder to commit concurrently. */
export async function commitTopicSplit(
	raw: { draftId?: unknown; subject?: unknown; topics?: unknown; styleId?: unknown },
	deps?: TopicSplitCommitDeps,
): Promise<TopicSplitCommitResult> {
	return runCommit(raw, deps, false);
}

/** Resume any durable topic-split commit receipts that did not finish before a
 *  crash, including receipts whose `completedAt` is already set when background
 *  extractions remain `pending`, `enqueued`, or failed transiently (or draft
 *  cleanup is still owed after terminal completion/permanent input failure). */
export async function recoverTopicSplitCommits(deps?: TopicSplitCommitDeps): Promise<void> {
	if (isRestoreBlocked()) return;
	const generation = datasetGeneration();
	let entries: fs.Dirent[];
	try {
		entries = await fsp.readdir(/* turbopackIgnore: true */ topicSplitCommitsRoot(), { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		if (isGenerationStale(generation)) return;
		if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
		const draftId = entry.name.slice(0, -5);
		if (!isValidDraftId(draftId)) continue;
		let receipt: TopicSplitCommitReceipt | null;
		try {
			const raw = await fsp.readFile(/* turbopackIgnore: true */ topicSplitCommitPath(draftId), "utf-8");
			receipt = parseReceipt(raw, draftId);
		} catch {
			continue;
		}
		if (isGenerationStale(generation)) return;
		if (!receipt) continue;
		if (isTopicSplitReceiptSettled(receipt)) {
			maybeCleanupSettledDraft(draftId, generation);
			continue;
		}
		await runCommit(
			{
				draftId: receipt.draftId,
				subject: receipt.intent.subject,
				topics: receipt.intent.topics,
				...(receipt.intent.styleId !== undefined ? { styleId: receipt.intent.styleId } : {}),
			},
			deps,
			true,
		);
	}
}
