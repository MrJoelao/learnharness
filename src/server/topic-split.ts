/**
 * Topic split, server half. The prober's tools have no effects: once the turn
 * holding a successful `split_into_topics` is saved, this module creates the
 * dormant topic chats from the frozen SplitCommit in the transcript, then
 * retires the preparation chat. Every step is idempotent (deterministic ids,
 * `topicSplitMaterializedAt`), so a crash or a retry converges.
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { PROBE_DONE_ACK_TEXT } from "../core/contracts.ts";
import type { ChatRecord, SourceDocumentRef } from "../core/contracts.ts";
import type { ProbeAssessment } from "../core/contracts/probe.ts";
import type { JsonValue } from "../core/plugin-questions.ts";
import { emit } from "../core/events.ts";
import { chatKey, applyOrganizationAction, type ItemKey, type OrganizationV2 } from "../core/organization.ts";
import { isRestoreBlocked } from "../core/restore-gate.ts";
import { topicSeedMarker, type LhMessage } from "../core/native-messages.ts";
import {
	SEED_PROBE_DONE_MODEL,
	committedSplit,
	endsInCommittedSplit,
	topicMaterial,
	type PendingStart,
	type SplitCommit,
	type TopicDocuments,
} from "../core/topic-split.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { safePluginDataDirectory } from "../store/plugin-data-paths.ts";
import { deleteChatSession } from "./chats.ts";
import { abortJob } from "./jobs.ts";
import { materialPathFor } from "./session-documents.ts";
import { stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";

export type SplitOutcome = { ok: true; firstChatId: string; chatIds: string[] } | { ok: false; error: string };
export type RetireOutcome = "retired" | "not-owed" | "retry-later";

// ─── deterministic ids ───────────────────────────────────────────────────────

const hex = (text: string, length: number): string => createHash("sha256").update(text).digest("hex").slice(0, length);

export const groupIdFor = (setupId: string): string => `folder_grp_${hex(`group:${setupId}`, 12)}`;
export const topicChatIdFor = (setupId: string, topicId: string): string => `chat_tp_${hex(`chat:${setupId}:${topicId}`, 16)}`;
export const topicMaterialIdFor = (setupId: string, topicId: string): string => `mat_${hex(`material:${setupId}:${topicId}`, 12)}`;

// ─── the seed of a started topic chat ────────────────────────────────────────

function jsonAssessment({ strands, summary }: ProbeAssessment): JsonValue {
	return { strands: strands.map(({ strand, assessment }) => ({ strand, assessment })), ...(summary !== undefined ? { summary } : {}) };
}

/** The transcript a started topic chat begins with: the topic marker, then a
 *  synthetic probe_done call and its result, so the teacher is built from the
 *  first turn on. Ids are deterministic from the chat. */
export function topicSeedMessages(chatId: string, pending: PendingStart & { assessment: ProbeAssessment }): LhMessage[] {
	const callId = `call_probe_done_${chatId}`;
	const now = Date.now();
	return [
		topicSeedMarker(chatId, pending),
		{
			id: `topic_seed_probe_${chatId}`,
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "probe_done", arguments: { assessment: jsonAssessment(pending.assessment) } }],
			api: "faux",
			provider: "synthetic",
			model: SEED_PROBE_DONE_MODEL,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: now,
		},
		{
			id: `topic_seed_result_${chatId}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "probe_done",
			content: [{ type: "text", text: PROBE_DONE_ACK_TEXT }],
			details: { ok: true },
			isError: false,
			timestamp: now,
		},
	];
}

// ─── materialization ─────────────────────────────────────────────────────────

/** The same resolution rule as the agent: the staged material by sourceId, else the saved path. */
function readDocuments(record: ChatRecord): TopicDocuments | string {
	const docs = new Map<string, { name: string; markdown: string }>();
	for (const doc of record.sourceDocuments ?? []) {
		const candidate = materialPathFor(doc.sourceId);
		try {
			docs.set(doc.sourceId, { name: doc.name, markdown: fs.readFileSync(fs.existsSync(candidate) ? candidate : doc.path, "utf-8") });
		} catch {
			return `Could not read the material of "${doc.name}".`;
		}
	}
	return docs;
}

function writeMaterial(file: string, text: string): void {
	try { if (fs.readFileSync(file, "utf-8") === text) return; } catch { /* absent: write it */ }
	fs.mkdirSync(PATHS.materials, { recursive: true });
	writeFileAtomicSync(file, text);
}

function placeTopicChats(setup: ChatRecord, commit: SplitCommit, chatIds: readonly string[]): void {
	const store = stores.organizationV2Store;
	const org = store.read();
	const setupPlacement = org.placements[chatKey(setup.id)];
	let next: OrganizationV2 = org;
	if (chatIds.length > 1) {
		const groupId = groupIdFor(setup.id);
		const parent = setupPlacement?.folderId && !setupPlacement.archivedAt
			? org.folders.find((f) => f.id === setupPlacement.folderId && !f.archivedAt)?.id ?? null
			: null;
		if (!org.folders.some((f) => f.id === groupId)) {
			next = applyOrganizationAction(next, { action: "create-folder", name: commit.subject, parentId: parent }, new Set<ItemKey>(), { id: groupId, createdAt: new Date().toISOString() });
		}
		const placements = { ...next.placements };
		chatIds.forEach((id, order) => { if (!placements[chatKey(id)]) placements[chatKey(id)] = { folderId: groupId, order }; });
		next = { ...next, placements };
	} else if (setupPlacement && !next.placements[chatKey(chatIds[0]!)]) {
		const { archivedAt: _archived, ...position } = setupPlacement;
		next = { ...next, placements: { ...next.placements, [chatKey(chatIds[0]!)]: position } };
	}
	if (next !== org) store.write(next);
}

/** Create what is missing from the DURABLE SplitCommit of the preparation chat. */
export function materializeSplit(setupId: string): SplitOutcome {
	const setup = stores.chatStore.getChat(setupId);
	if (!setup) return { ok: false, error: `Chat not found: ${setupId}` };
	const commit = committedSplit(setup.messages);
	if (!commit) return { ok: false, error: "No successful split in this session." };
	const chatIds = commit.topics.map((topic) => topicChatIdFor(setupId, topic.topicId));
	const outcome: SplitOutcome = { ok: true, firstChatId: chatIds[0]!, chatIds };
	if (setup.topicSplitMaterializedAt) return outcome;

	const docs = readDocuments(setup);
	if (typeof docs === "string") return { ok: false, error: docs };
	const slices: Array<{ sourceDocuments: SourceDocumentRef[] }> = [];
	for (const topic of commit.topics) {
		const material = topicMaterial(topic, docs);
		if (!material.ok) return { ok: false, error: `${topic.title}: ${material.error}` };
		const sourceId = topicMaterialIdFor(setupId, topic.topicId);
		const file = materialPathFor(sourceId);
		writeMaterial(file, material.text);
		const originNames = [...new Set(topic.material.map((range) => docs.get(range.sourceId)!.name))];
		slices.push({ sourceDocuments: [{ sourceId, name: topic.title, path: file, origin: topic.material, originNames }] });
	}

	const now = Date.now();
	commit.topics.forEach((topic, i) => {
		const stamp = new Date(now + i).toISOString();
		stores.chatStore.createChatRecord({
			id: chatIds[i]!,
			title: topic.title,
			createdAt: stamp,
			updatedAt: stamp,
			messages: [],
			...(setup.teachingStyle ? { teachingStyle: setup.teachingStyle } : {}),
			...(setup.settings ? { settings: setup.settings } : {}),
			sourceDocuments: slices[i]!.sourceDocuments,
			pendingStart: { topicTitle: topic.title, goal: topic.goal, assessment: topic.assessment },
			...(chatIds.length > 1 ? { studyGroup: { groupId: groupIdFor(setupId) } } : {}),
			replacesChatId: setupId,
			// Data saved by the removed notes panel must survive the deletion of the setup chat.
			...(i === 0 && setup.notes ? { notes: setup.notes } : {}),
		});
	});
	placeTopicChats(setup, commit, chatIds);
	stores.chatStore.markSplitMaterialized(setupId, new Date().toISOString());
	return outcome;
}

// ─── retirement ──────────────────────────────────────────────────────────────

/** Server-side retries of one "retry-later" retirement; a connected page does not poll for it. */
const RETIRE_RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000] as const;

interface RetireRetry { attempts: number; timer?: ReturnType<typeof setTimeout> }
interface TopicSplitGlobal { __lhRetiringSetups?: Map<string, Promise<RetireOutcome>>; __lhRetireRetries?: Map<string, RetireRetry> }
const retries = (): Map<string, RetireRetry> => ((globalThis as TopicSplitGlobal).__lhRetireRetries ??= new Map());
const retiring = (): Map<string, Promise<RetireOutcome>> => ((globalThis as TopicSplitGlobal).__lhRetiringSetups ??= new Map());

async function retire(setupId: string): Promise<RetireOutcome> {
	const record = stores.chatStore.getChat(setupId);
	if (!record || !committedSplit(record.messages)) return "not-owed";
	if (isTurnRunning(setupId)) return "retry-later";
	const split = materializeSplit(setupId);
	if (!split.ok) {
		console.error(`[chat ${setupId}] topic split could not be materialized: ${split.error}`);
		return "retry-later";
	}
	for (const job of stores.jobStore.listJobs(setupId)) if (job.status === "running") abortJob(job.id);
	// Resolved once, at deletion time: the notes and the announcement name the same chat.
	let target = split.firstChatId;
	const deleted = await deleteChatSession(setupId, "preserve-graph", () => {
		target = replacementFor(setupId) ?? target;
		carrySessionNotes(setupId, target);
	});
	if (!deleted.ok) {
		console.error(`[chat ${setupId}] preparation chat not retired: ${deleted.error}`);
		return "retry-later";
	}
	if (stores.chatStore.getChat(setupId)) return "retry-later";
	removePlacement(setupId);
	emit("chat-replaced", { from: setupId, to: target });
	return "retired";
}

/** Copy the preparation chat's Session Notes file (one Markdown file per chat in the
 *  plugin's data) to the topic chat. The source is never removed, so a failed copy
 *  loses nothing and does not hold up the split. */
function carrySessionNotes(setupId: string, targetId: string): void {
	try {
		const directory = safePluginDataDirectory(path.join(/* turbopackIgnore: true */ PATHS.data, "plugins"), "session-notes",
			{ directory: PATHS.corePluginData, ids: ["session-notes"] });
		if (!directory) return;
		const source = path.join(/* turbopackIgnore: true */ directory, `${setupId}.md`);
		if (!fs.lstatSync(/* turbopackIgnore: true */ source, { throwIfNoEntry: false })?.isFile()) return;
		const target = path.join(/* turbopackIgnore: true */ directory, `${targetId}.md`);
		const notes = fs.readFileSync(/* turbopackIgnore: true */ source, "utf-8");
		const held = fs.existsSync(/* turbopackIgnore: true */ target) ? fs.readFileSync(/* turbopackIgnore: true */ target, "utf-8") : "";
		// A retried retirement finds the copy already there.
		if (held.includes(notes)) return;
		writeFileAtomicSync(target, held ? `${held}\n\n${notes}` : notes, { mode: 0o600 });
	} catch (error) {
		console.error(`[chat ${setupId}] Session Notes not copied to ${targetId}; the original file is kept:`, error);
	}
}

function removePlacement(chatId: string): void {
	const store = stores.organizationV2Store;
	try {
		const org = store.read();
		if (!Object.hasOwn(org.placements, chatKey(chatId))) return;
		const placements = { ...org.placements };
		delete placements[chatKey(chatId)];
		store.write({ ...org, placements });
	} catch (error) {
		console.error(`[chat ${chatId}] placement cleanup failed:`, error);
	}
}

function scheduleRetry(setupId: string, outcome: RetireOutcome): RetireOutcome {
	const retry = retries().get(setupId) ?? { attempts: 0 };
	if (outcome !== "retry-later") {
		clearTimeout(retry.timer);
		retries().delete(setupId);
	} else if (!retry.timer && retry.attempts < RETIRE_RETRY_MS.length) {
		retry.timer = setTimeout(() => {
			retry.timer = undefined;
			void retireSetupChat(setupId);
		}, RETIRE_RETRY_MS[retry.attempts++]);
		retry.timer.unref?.();
		retries().set(setupId, retry);
	}
	return outcome;
}

/** The retirement owed by a saved split: materialize (once), cancel the chat's jobs,
 *  delete it, verify, announce. Serialized per chat; "retry-later" leaves the obligation
 *  durable in the transcript. */
export function retireSetupChat(setupId: string): Promise<RetireOutcome> {
	const running = retiring().get(setupId);
	if (running) return running;
	const work = retire(setupId).catch((error: unknown) => {
		console.error(`[chat ${setupId}] retiring the preparation chat failed:`, error);
		return "retry-later" as const;
	}).then((outcome) => scheduleRetry(setupId, outcome)).finally(() => retiring().delete(setupId));
	retiring().set(setupId, work);
	return work;
}

/** Startup: every chat whose transcript ends in a committed split still owes its retirement. */
export async function recoverTopicSplits(): Promise<void> {
	if (isRestoreBlocked()) return;
	for (const summary of stores.chatStore.listChats()) {
		if (isRestoreBlocked()) return;
		const record = stores.chatStore.getChat(summary.id);
		if (record && endsInCommittedSplit(record.messages)) await retireSetupChat(record.id);
	}
}

/** The chat that took a deleted preparation chat's place: the first (in group order)
 *  topic chat, still present and not archived, that names it. */
export function replacementFor(chatId: string): string | null {
	const org = stores.organizationV2Store.read();
	const candidates = stores.chatStore.listChats()
		.filter((chat) => chat.replacesChatId === chatId && !org.placements[chatKey(chat.id)]?.archivedAt);
	const order = (id: string) => org.placements[chatKey(id)]?.order ?? Number.MAX_SAFE_INTEGER;
	candidates.sort((a, b) => order(a.id) - order(b.id) || a.createdAt.localeCompare(b.createdAt));
	return candidates[0]?.id ?? null;
}
