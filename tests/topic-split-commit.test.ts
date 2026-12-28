/**
 * Topic-split v3 §3 durable commit tests (`POST /api/topic-split/commit`).
 * Exercises persistent first-accepted intent, canonical replay & 409 conflicts,
 * single-topic subject folder creation, concurrent same-folder appends,
 * destination revalidation, crash/failure-injection recovery, duplicate-filename
 * original-source extraction with durable dedup, event ordering, and
 * no-resurrection after draft cleanup or user chat deletion.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, beforeEach, describe, it, mock } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type ToolCall } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { TopicSplitExtractionRequest } from "../src/server/topic-split-commit.ts";

assert.equal(process.env.NODE_ENV, "test", "Run with NODE_ENV=test; these tests must not invoke real providers.");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-topic-split-commit-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { PATHS } = await import("../config.ts");
const { subscribe } = await import("../src/core/events.ts");
const { chatKey, workspaceKey } = await import("../src/core/organization.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { stores } = await import("../src/server/stores.ts");
const { sourceIdForFile, materialPathFor } = await import("../src/server/session-documents.ts");
const { sourceDirectory } = await import("../src/server/source-organization.ts");
const { groupIdFor, topicChatIdFor, topicMaterialIdFor } = await import("../src/server/topic-split.ts");
const {
	cancelTopicSplitDraft,
	createTopicSplitDraft,
	deleteTopicSplitDraft,
	hasTopicSplitCommit,
	readTopicSplitDraft,
	sweepExpiredTopicSplitDrafts,
	archivedTopicSplitCommitPath,
	topicSplitCommitPath,
	topicSplitDraftsRoot,
	withDraftLease,
} = await import("../src/server/topic-split-drafts.ts");
const {
	cancelTopicSplitExtractionBySourceId,
	commitTopicSplit,
	extractionSourceIdFor,
	readTopicSplitCommit,
	recoverTopicSplitCommits,
	resetTopicSplitStateOnRestore,
} = await import("../src/server/topic-split-commit.ts");
const { deleteSources } = await import("../src/server/source-deletion.ts");
const { POST: abortActivityRoute } = await import("../app/api/activity/abort/route.ts");
const {
	handleTopicSplitCancel,
	handleTopicSplitCommit,
	handleTopicSplitRefine,
} = await import("../src/server/topic-split-http.ts");
const { abortExtraction, createExtractionPipeline, NotesImportError } = await import("../src/agent/subagents/extraction.ts");
const { setRestoreBlocked } = await import("../src/core/restore-gate.ts");

after(() => {
	fs.rmSync(scratch, { recursive: true, force: true });
});

afterEach(() => {
	mock.restoreAll();
});

beforeEach(() => {
	fs.rmSync(PATHS.data, { recursive: true, force: true });
	fs.mkdirSync(PATHS.data, { recursive: true });
	writeSettings({
		models: {
			strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" }, thinkingLevel: "medium" },
		},
	});
});

function commitRequest(body: unknown): Request {
	return new Request("http://localhost/api/topic-split/commit", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
}

function pdfLikeText(label: string, pages = 6): string {
	return Array.from({ length: pages }, (_, i) => `--- Page ${i + 1} ---\n${label} page ${i + 1} body`).join("\n\n");
}

function makeRecorder() {
	const calls: TopicSplitExtractionRequest[] = [];
	const resolvers: Array<{ resolve: () => void; reject: (err: unknown) => void }> = [];
	const enqueueExtraction = (input: TopicSplitExtractionRequest): Promise<void> => {
		calls.push(input);
		return new Promise<void>((resolve, reject) => {
			resolvers.push({ resolve, reject });
		});
	};
	return {
		calls,
		enqueueExtraction,
		resolveAll: () => {
			for (const entry of resolvers.splice(0)) entry.resolve();
		},
		rejectAt: (index: number, error: Error) => {
			resolvers[index]?.reject(error);
		},
	};
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 15));

describe("POST /api/topic-split/commit", () => {
	it("creates slices (pages, lines, whole), dormant chats with strong settings & style, subject folder, and emits coherent events", async () => {
		const staged = await createTopicSplitDraft([
			new File([pdfLikeText("calc")], "calc.txt", { type: "text/plain" }),
			new File(["# Intro\nLine 2\nLine 3\nLine 4"], "notes.md", { type: "text/markdown" }),
		]);
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const draftId = staged.draft.draftId;
		const [src1, src2] = staged.draft.documents.map((d) => d.sourceId) as [string, string];

		const events: Array<{ type: string; chatCount: number; folderExists: boolean; placementCount: number }> = [];
		const expectedGroup = groupIdFor(draftId);
		const off = subscribe((event) => {
			if (event.type === "chats-changed" || event.type === "chat-organization-changed") {
				const org = stores.organizationV2Store.read();
				events.push({
					type: event.type,
					chatCount: stores.chatStore.listChats().length,
					folderExists: org.folders.some((f) => f.id === expectedGroup),
					placementCount: Object.values(org.placements).filter((p) => p.folderId === expectedGroup).length,
				});
			}
		});

		const recorder = makeRecorder();
		const topics = [
			{ id: "t1", title: "Limits", goal: "Understand limits.", material: [{ kind: "pages" as const, sourceId: src1, fromPage: 1, toPage: 2 }] },
			{ id: "t2", title: "Notes", goal: "Read line slice.", material: [{ kind: "lines" as const, sourceId: src2, fromLine: 2, toLine: 3 }] },
			{ id: "t3", title: "Full Notes", goal: "Review full doc.", material: [{ kind: "whole" as const, sourceId: src2 }] },
		];

		let res: Response;
		try {
			res = await handleTopicSplitCommit(
				commitRequest({ draftId, subject: "Calculus", topics, styleId: "socratic" }),
				{ enqueueExtraction: recorder.enqueueExtraction },
			);
		} finally {
			off();
		}

		assert.equal(res.status, 200);
		const body = await res.json() as { groupId: string; firstChatId: string; chatIds: string[] };
		const expectedIds = ["t1", "t2", "t3"].map((id) => topicChatIdFor(draftId, id));
		assert.deepEqual(body, { groupId: expectedGroup, firstChatId: expectedIds[0], chatIds: expectedIds });

		// Folder exists with deterministic ID.
		const org = stores.organizationV2Store.read();
		const folder = org.folders.find((f) => f.id === expectedGroup);
		assert.equal(folder?.name, "Calculus");
		assert.equal(folder?.parentId, null);
		assert.deepEqual(folder?.course?.lessons.map((lesson) => lesson.chatId), expectedIds);
		assert.deepEqual(folder?.course?.lessons[0]?.material, [{
			...topics[0]!.material[0], sourceId: extractionSourceIdFor(draftId, src1),
		}]);
		assert.deepEqual(folder?.course?.sources.map((source) => source.sourceId), [
			extractionSourceIdFor(draftId, src1), extractionSourceIdFor(draftId, src2),
		]);

		// Verify each chat and its slice.
		for (const [i, id] of expectedIds.entries()) {
			const chat = stores.chatStore.getChat(id)!;
			assert.equal(chat.title, topics[i]!.title);
			assert.equal(chat.messages.length, 0);
			assert.deepEqual(chat.pendingStart, { topicTitle: topics[i]!.title, goal: topics[i]!.goal });
			assert.equal(chat.pendingStart?.assessment, undefined);
			assert.deepEqual(chat.studyGroup, { groupId: expectedGroup });
			assert.equal(chat.replacesChatId, undefined);
			assert.equal(chat.topicSplitMaterializedAt, undefined);
			assert.deepEqual(chat.settings, {
				model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" },
				thinkingLevel: "medium",
			});
			assert.equal(chat.teachingStyle?.id, "socratic");
			assert.deepEqual(org.placements[chatKey(id)], { folderId: expectedGroup, order: i });
			const mat = chat.sourceDocuments![0]!;
			assert.equal(mat.sourceId, topicMaterialIdFor(draftId, topics[i]!.id));
			assert.ok(fs.existsSync(mat.path));
		}

		assert.match(fs.readFileSync(stores.chatStore.getChat(expectedIds[0]!)!.sourceDocuments![0]!.path, "utf-8"), /calc page 2 body/);
		assert.doesNotMatch(fs.readFileSync(stores.chatStore.getChat(expectedIds[0]!)!.sourceDocuments![0]!.path, "utf-8"), /calc page 3 body/);
		assert.match(fs.readFileSync(stores.chatStore.getChat(expectedIds[1]!)!.sourceDocuments![0]!.path, "utf-8"), /Lines 2–3/);
		assert.match(fs.readFileSync(stores.chatStore.getChat(expectedIds[1]!)!.sourceDocuments![0]!.path, "utf-8"), /Line 2\nLine 3/);
		assert.doesNotMatch(fs.readFileSync(stores.chatStore.getChat(expectedIds[1]!)!.sourceDocuments![0]!.path, "utf-8"), /Line 4/);
		assert.match(fs.readFileSync(stores.chatStore.getChat(expectedIds[2]!)!.sourceDocuments![0]!.path, "utf-8"), /Line 4/);

		// Events fire only once all 3 chats and their folder placements are already coherent.
		assert.ok(events.some((e) => e.type === "chat-organization-changed"));
		assert.ok(events.some((e) => e.type === "chats-changed"));
		for (const event of events) {
			assert.equal(event.chatCount, 3);
			assert.equal(event.folderExists, true);
			assert.equal(event.placementCount, 3);
		}

		// Extractions enqueued for both original draft docs.
		assert.equal(recorder.calls.length, 2);
		assert.equal(recorder.calls[0]!.sourceId, extractionSourceIdFor(draftId, src1));
		assert.equal(recorder.calls[1]!.sourceId, extractionSourceIdFor(draftId, src2));

		// Draft dir stays until extractions settle, then cleans up while receipt persists.
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), draftId)), true);
		recorder.resolveAll();
		await flush();
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), draftId)), false);
		assert.equal(readTopicSplitCommit(draftId)?.completedAt !== undefined, true);
		assert.ok(readTopicSplitCommit(draftId)!.extractions.every((e) => e.status === "completed"));
		assert.match(fs.readFileSync(materialPathFor(extractionSourceIdFor(draftId, src1)), "utf8"), /calc page 6 body/);
	});

	it("creates a subject folder even when only a single topic is selected", async () => {
		const staged = await createTopicSplitDraft([new File(["Single doc text"], "solo.md", { type: "text/markdown" })]);
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const draftId = staged.draft.draftId;
		const src1 = staged.draft.documents[0]!.sourceId;
		const recorder = makeRecorder();

		const res = await handleTopicSplitCommit(
			commitRequest({
				draftId,
				subject: "Linear Algebra",
				topics: [{ id: "t1", title: "Vectors", goal: "Understand vectors.", material: [{ kind: "whole", sourceId: src1 }] }],
			}),
			{ enqueueExtraction: recorder.enqueueExtraction },
		);
		assert.equal(res.status, 200);
		const body = await res.json() as { groupId: string; firstChatId: string; chatIds: string[] };
		const expectedGroup = groupIdFor(draftId);
		const expectedChat = topicChatIdFor(draftId, "t1");
		assert.deepEqual(body, { groupId: expectedGroup, firstChatId: expectedChat, chatIds: [expectedChat] });

		const org = stores.organizationV2Store.read();
		assert.equal(org.folders.find((f) => f.id === expectedGroup)?.name, "Linear Algebra");
		assert.deepEqual(org.placements[chatKey(expectedChat)], { folderId: expectedGroup, order: 0 });
		assert.deepEqual(stores.chatStore.getChat(expectedChat)?.studyGroup, { groupId: expectedGroup });
		recorder.resolveAll();
		await flush();
	});

	it("replays canonically identical requests stably after draft cleanup and never recreates user-deleted chats, while returning 409 on changes", async () => {
		stores.teachingStyleStore.createStyle({
			name: "Custom",
			description: "Custom style",
			icon: "Lightbulb",
			body: "Teach concisely.",
			base: false,
			requireQuestion: false,
		}, "user-custom-style");
		const staged = await createTopicSplitDraft([new File(["Alpha\nBeta"], "doc.md", { type: "text/markdown" })]);
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const draftId = staged.draft.draftId;
		const src1 = staged.draft.documents[0]!.sourceId;
		const recorder = makeRecorder();

		const first = await handleTopicSplitCommit(
			commitRequest({
				draftId,
				subject: " Biology ",
				styleId: "user-custom-style",
				topics: [
					{ id: "t1", title: " Cells ", goal: " Learn cells ", material: [{ kind: "lines", sourceId: src1, fromLine: 1, toLine: 1 }] },
					{ id: "t2", title: "DNA", goal: "Learn DNA", material: [{ kind: "lines", sourceId: src1, fromLine: 2, toLine: 2 }] },
				],
			}),
			{ enqueueExtraction: recorder.enqueueExtraction },
		);
		assert.equal(first.status, 200);
		const firstBody = await first.json() as { groupId: string; firstChatId: string; chatIds: string[] };
		recorder.resolveAll();
		await flush();

		// Delete draft materials, delete custom style, and user-delete the first chat.
		deleteTopicSplitDraft(draftId);
		stores.teachingStyleStore.deleteStyle("user-custom-style");
		assert.equal(stores.chatStore.deleteChat(firstBody.chatIds[0]!), true);
		assert.equal(fs.existsSync(topicSplitCommitPath(draftId)), false);
		assert.equal(fs.existsSync(archivedTopicSplitCommitPath(draftId)), true);

		// Canonically identical replay (different object key order, trimmed strings).
		const replay = await handleTopicSplitCommit(
			commitRequest({
				styleId: "user-custom-style",
				topics: [
					{ material: [{ toLine: 1, fromLine: 1, sourceId: src1, kind: "lines" }], goal: "Learn cells", title: "Cells", id: "t1" },
					{ id: "t2", title: "DNA", goal: "Learn DNA", material: [{ kind: "lines", sourceId: src1, fromLine: 2, toLine: 2 }] },
				],
				subject: "Biology",
				draftId,
			}),
			{ enqueueExtraction: recorder.enqueueExtraction },
		);
		assert.equal(replay.status, 200);
		assert.deepEqual(await replay.json(), firstBody);
		assert.equal(stores.chatStore.getChat(firstBody.chatIds[0]!), null, "deleted chat must not be recreated");
		assert.equal(recorder.calls.length, 1, "extraction must not be enqueued again");

		// Changed replays receive 409 commit_conflict with no mutations.
		const variants = [
			{ draftId, subject: "Chemistry", styleId: "user-custom-style", topics: [{ id: "t1", title: "Cells", goal: "Learn cells", material: [{ kind: "lines", sourceId: src1, fromLine: 1, toLine: 1 }] }, { id: "t2", title: "DNA", goal: "Learn DNA", material: [{ kind: "lines", sourceId: src1, fromLine: 2, toLine: 2 }] }] },
			{ draftId, subject: "Biology", styleId: "socratic", topics: [{ id: "t1", title: "Cells", goal: "Learn cells", material: [{ kind: "lines", sourceId: src1, fromLine: 1, toLine: 1 }] }, { id: "t2", title: "DNA", goal: "Learn DNA", material: [{ kind: "lines", sourceId: src1, fromLine: 2, toLine: 2 }] }] },
			{ draftId, subject: "Biology", styleId: "user-custom-style", topics: [{ id: "t2", title: "DNA", goal: "Learn DNA", material: [{ kind: "lines", sourceId: src1, fromLine: 2, toLine: 2 }] }, { id: "t1", title: "Cells", goal: "Learn cells", material: [{ kind: "lines", sourceId: src1, fromLine: 1, toLine: 1 }] }] },
			{ draftId, subject: "Biology", styleId: "user-custom-style", topics: [{ id: "t1", title: "Cells", goal: "Learn cells", material: [{ kind: "lines", sourceId: src1, fromLine: 1, toLine: 2 }] }] },
		];
		for (const variant of variants) {
			const res = await handleTopicSplitCommit(commitRequest(variant), { enqueueExtraction: recorder.enqueueExtraction });
			assert.equal(res.status, 409);
			assert.equal(((await res.json()) as { code: string }).code, "commit_conflict");
		}
		assert.equal(stores.chatStore.getChat(firstBody.chatIds[0]!), null);
		assert.equal(recorder.calls.length, 1);
	});

	it("handles crash gap between receipt write and draft manifest update, protecting staged files from cancel, refine, and TTL sweep", async () => {
		const staged = await createTopicSplitDraft([new File(["Line 1\nLine 2"], "a.md", { type: "text/markdown" })], { ttlMs: 1000, now: 1000 });
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const draftId = staged.draft.draftId;
		const src1 = staged.draft.documents[0]!.sourceId;
		const payload = {
			draftId,
			subject: "Physics",
			topics: [{ id: "t1", title: "Optics", goal: "Light basics", material: [{ kind: "whole", sourceId: src1 }] }],
		};

		// Simulate crash immediately after persisting receipt, BEFORE draft.json transitions to "committed".
		const realMark = await import("../src/server/topic-split-drafts.ts");
		assert.equal(realMark.readTopicSplitDraft(draftId)?.status, "active");

		// Inject failure in writeFileAtomicSync when updating draft.json the first time.
		const fsMod = await import("node:fs");
		const origRename = fsMod.default.renameSync;
		let crashOnce = true;
		mock.method(fsMod.default, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
			if (crashOnce && String(to).endsWith("draft.json")) {
				crashOnce = false;
				throw new Error("simulated crash before draft manifest update");
			}
			return origRename(from, to);
		});

		const crashed = await handleTopicSplitCommit(commitRequest(payload), { now: () => 1200 });
		assert.equal(crashed.status, 500);
		mock.restoreAll();

		// Receipt exists even though draft.json still says "active"!
		assert.equal(hasTopicSplitCommit(draftId), true);
		assert.equal(readTopicSplitDraft(draftId)?.status, "active");

		// Cancel, refine, and TTL sweep MUST ALL protect the staged files.
		assert.deepEqual(cancelTopicSplitDraft(draftId), { ok: false, reason: "committed" });
		assert.equal((await handleTopicSplitCancel(draftId)).status, 409);
		assert.equal(await sweepExpiredTopicSplitDrafts(999_999), 0);
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), draftId)), true);

		const refineRes = await handleTopicSplitRefine(
			new Request("http://localhost/api/topic-split/refine", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ...payload, instruction: "change it" }),
			}),
			{ engine: makeFauxEngine([]) },
		);
		assert.equal(refineRes.status, 409);

		// Recovery heals draft.json and completes commit.
		const recorder = makeRecorder();
		await recoverTopicSplitCommits({ enqueueExtraction: recorder.enqueueExtraction });
		assert.equal(readTopicSplitDraft(draftId)?.status, "committed");
		assert.equal(stores.chatStore.getChat(topicChatIdFor(draftId, "t1"))?.title, "Optics");
		assert.equal(recorder.calls.length, 1);
		recorder.resolveAll();
		await flush();
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), draftId)), false);
		assert.equal(hasTopicSplitCommit(draftId), true);
	});

	it("recovers from failure injections at slices, chats, organization write, and second extraction enqueue without duplicating effects", async () => {
		const staged = await createTopicSplitDraft([
			new File(["Doc one\nLine two"], "one.md", { type: "text/markdown" }),
			new File(["Doc two\nLine two"], "two.md", { type: "text/markdown" }),
		]);
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const draftId = staged.draft.draftId;
		const [src1, src2] = staged.draft.documents.map((d) => d.sourceId) as [string, string];
		const payload = {
			draftId,
			subject: "Math",
			topics: [
				{ id: "t1", title: "One", goal: "G1", material: [{ kind: "whole", sourceId: src1 }] },
				{ id: "t2", title: "Two", goal: "G2", material: [{ kind: "whole", sourceId: src2 }] },
			],
		};

		// 1. Fail during slice 2 write.
		const fsMod = await import("node:fs");
		const origRename = fsMod.default.renameSync;
		const mat2 = materialPathFor(topicMaterialIdFor(draftId, "t2"));
		let failSlice2 = true;
		mock.method(fsMod.default, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
			if (failSlice2 && String(to) === mat2) {
				failSlice2 = false;
				throw new Error("disk full on slice 2");
			}
			return origRename(from, to);
		});
		const r1 = await commitTopicSplit(payload);
		assert.equal(r1.ok, false);
		assert.equal(fs.existsSync(materialPathFor(topicMaterialIdFor(draftId, "t1"))), true);
		assert.equal(fs.existsSync(mat2), false);
		mock.restoreAll();

		// 2. Retry passes slices, fail during chat 2 create.
		const realCreate = stores.chatStore.createChatRecord;
		let createCalls = 0;
		mock.method(stores.chatStore, "createChatRecord", (record: Parameters<typeof realCreate>[0], opts?: Parameters<typeof realCreate>[1]) => {
			createCalls++;
			if (createCalls === 2) throw new Error("boom on chat 2");
			return realCreate(record, opts);
		});
		const r2 = await commitTopicSplit(payload);
		assert.equal(r2.ok, false);
		assert.ok(stores.chatStore.getChat(topicChatIdFor(draftId, "t1")));
		assert.equal(stores.chatStore.getChat(topicChatIdFor(draftId, "t2")), null);
		mock.restoreAll();

		// 3. Retry skips chat 1, creates chat 2, fail during organization write.
		const realOrgWrite = stores.organizationV2Store.write;
		let failOrg = true;
		mock.method(stores.organizationV2Store, "write", (org: Parameters<typeof realOrgWrite>[0]) => {
			if (failOrg) {
				failOrg = false;
				throw new Error("boom on org");
			}
			return realOrgWrite(org);
		});
		const r3 = await commitTopicSplit(payload);
		assert.equal(r3.ok, false);
		assert.ok(stores.chatStore.getChat(topicChatIdFor(draftId, "t2")));
		assert.equal(readTopicSplitCommit(draftId)?.organizationWrittenAt, undefined);
		mock.restoreAll();

		// 4. Retry writes org, enqueues doc 1, throws synchronously on doc 2.
		const seenSources: string[] = [];
		const holdDoc1 = makeRecorder();
		const r4 = await commitTopicSplit(payload, {
			enqueueExtraction: (req) => {
				seenSources.push(req.draftSourceId);
				if (req.draftSourceId === src2) throw new Error("queue full on doc 2");
				return holdDoc1.enqueueExtraction(req);
			},
		});
		assert.equal(r4.ok, false);
		assert.deepEqual(seenSources, [src1, src2]);
		assert.equal(readTopicSplitCommit(draftId)?.extractions[0]?.status, "enqueued");
		assert.equal(readTopicSplitCommit(draftId)?.extractions[1]?.status, "pending");

		// 5. Final retry does NOT re-enqueue src1, only src2, and completes cleanly.
		const r5 = await commitTopicSplit(payload, {
			enqueueExtraction: (req) => {
				seenSources.push(req.draftSourceId);
				return Promise.resolve();
			},
		});
		assert.equal(r5.ok, true);
		assert.deepEqual(seenSources, [src1, src2, src2]);
		holdDoc1.resolveAll();
		await flush();
		assert.equal(readTopicSplitCommit(draftId)?.completedAt !== undefined, true);
		assert.ok(readTopicSplitCommit(draftId)!.extractions.every((e) => e.status === "completed"));
	});

	it("appends two concurrent drafts targeting the same folder with distinct non-overlapping orders and preserves workspace placements", async () => {
		const folderId = "folder_subject_1";
		stores.organizationV2Store.write({
			version: 2,
			folders: [{ id: folderId, name: "Physics", parentId: null, createdAt: "2026-01-01T00:00:00.000Z" }],
			placements: {
				[chatKey("existing_unordered")]: { folderId },
				[workspaceKey("ws_1")]: { folderId, order: 0 },
			},
		});

		const draftA = await createTopicSplitDraft([new File(["A1\nA2"], "a.md", { type: "text/markdown" })], { targetGroupId: folderId });
		const draftB = await createTopicSplitDraft([new File(["B1\nB2"], "b.md", { type: "text/markdown" })], { targetGroupId: folderId });
		assert.ok(draftA.ok && draftB.ok);
		if (!draftA.ok || !draftB.ok) return;
		const srcA = draftA.draft.documents[0]!.sourceId;
		const srcB = draftB.draft.documents[0]!.sourceId;

		const recorder = makeRecorder();
		const [resA, resB] = await Promise.all([
			commitTopicSplit(
				{
					draftId: draftA.draft.draftId,
					subject: "Physics",
					topics: [
						{ id: "t1", title: "A1", goal: "GA1", material: [{ kind: "lines", sourceId: srcA, fromLine: 1, toLine: 1 }] },
						{ id: "t2", title: "A2", goal: "GA2", material: [{ kind: "lines", sourceId: srcA, fromLine: 2, toLine: 2 }] },
					],
				},
				{ enqueueExtraction: recorder.enqueueExtraction },
			),
			commitTopicSplit(
				{
					draftId: draftB.draft.draftId,
					subject: "Physics",
					topics: [
						{ id: "t1", title: "B1", goal: "GB1", material: [{ kind: "lines", sourceId: srcB, fromLine: 1, toLine: 1 }] },
						{ id: "t2", title: "B2", goal: "GB2", material: [{ kind: "lines", sourceId: srcB, fromLine: 2, toLine: 2 }] },
					],
				},
				{ enqueueExtraction: recorder.enqueueExtraction },
			),
		]);
		assert.ok(resA.ok && resB.ok);
		if (!resA.ok || !resB.ok) return;

		const org = stores.organizationV2Store.read();
		const orderOf = (id: string) => org.placements[chatKey(id)]?.order;
		const ordersA = resA.chatIds.map(orderOf) as [number, number];
		const ordersB = resB.chatIds.map(orderOf) as [number, number];

		assert.equal(ordersA[0] + 1, ordersA[1], "draft A internal order preserved");
		assert.equal(ordersB[0] + 1, ordersB[1], "draft B internal order preserved");
		assert.equal(new Set([...ordersA, ...ordersB]).size, 4, "all four orders distinct");
		assert.ok(Math.min(...ordersA, ...ordersB) >= 1, "appended after existing chat (order ?? 0)");
		assert.deepEqual(org.placements[workspaceKey("ws_1")], { folderId, order: 0 }, "workspace placement preserved");
		assert.equal(resA.groupId, folderId);
		assert.equal(resB.groupId, folderId);
		recorder.resolveAll();
		await flush();
	});

	it("revalidates destination folder before first commit and during recovery if archived or deleted", async () => {
		const folderId = "folder_dest";
		stores.organizationV2Store.write({
			version: 2,
			folders: [{ id: folderId, name: "History", parentId: null, createdAt: "2026-01-01T00:00:00.000Z" }],
			placements: {},
		});

		const draftDeleted = await createTopicSplitDraft([new File(["body"], "h1.md", { type: "text/markdown" })], { targetGroupId: folderId });
		const draftRecovery = await createTopicSplitDraft([new File(["body"], "h2.md", { type: "text/markdown" })], { targetGroupId: folderId });
		assert.ok(draftDeleted.ok && draftRecovery.ok);
		if (!draftDeleted.ok || !draftRecovery.ok) return;
		const srcDel = draftDeleted.draft.documents[0]!.sourceId;
		const srcRec = draftRecovery.draft.documents[0]!.sourceId;

		// Fail right before org write on draftRecovery so its intent is persisted.
		const realOrgWrite = stores.organizationV2Store.write;
		mock.method(stores.organizationV2Store, "write", () => {
			throw new Error("crash before org write");
		});
		const failed = await commitTopicSplit({
			draftId: draftRecovery.draft.draftId,
			subject: "History",
			topics: [{ id: "t1", title: "Ancient", goal: "G", material: [{ kind: "whole", sourceId: srcRec }] }],
		});
		assert.equal(failed.ok, false);
		mock.restoreAll();

		// Now archive the destination folder.
		stores.organizationV2Store.write({
			version: 2,
			folders: [{ id: folderId, name: "History", parentId: null, createdAt: "2026-01-01T00:00:00.000Z", archivedAt: "2026-01-02T00:00:00.000Z" }],
			placements: {},
		});

		// First-time commit rejects 400 destination_unavailable with no receipt created.
		const rejected = await handleTopicSplitCommit(
			commitRequest({
				draftId: draftDeleted.draft.draftId,
				subject: "History",
				topics: [{ id: "t1", title: "Modern", goal: "G", material: [{ kind: "whole", sourceId: srcDel }] }],
			}),
		);
		assert.equal(rejected.status, 400);
		assert.equal(((await rejected.json()) as { code: string }).code, "destination_unavailable");
		assert.equal(hasTopicSplitCommit(draftDeleted.draft.draftId), false);

		// Recovery refuses 409 destination_unavailable without placing or recreating.
		const recoveryBlocked = await handleTopicSplitCommit(
			commitRequest({
				draftId: draftRecovery.draft.draftId,
				subject: "History",
				topics: [{ id: "t1", title: "Ancient", goal: "G", material: [{ kind: "whole", sourceId: srcRec }] }],
			}),
		);
		assert.equal(recoveryBlocked.status, 409);
		assert.equal(((await recoveryBlocked.json()) as { code: string }).code, "destination_unavailable");
		assert.equal(readTopicSplitCommit(draftRecovery.draft.draftId)?.organizationWrittenAt, undefined);

		// Unarchive folder -> retry finishes cleanly.
		stores.organizationV2Store.write({
			version: 2,
			folders: [{ id: folderId, name: "History", parentId: null, createdAt: "2026-01-01T00:00:00.000Z" }],
			placements: {},
		});
		const recorder = makeRecorder();
		const recovered = await commitTopicSplit(
			{
				draftId: draftRecovery.draft.draftId,
				subject: "History",
				topics: [{ id: "t1", title: "Ancient", goal: "G", material: [{ kind: "whole", sourceId: srcRec }] }],
			},
			{ enqueueExtraction: recorder.enqueueExtraction },
		);
		assert.equal(recovered.ok, true);
		assert.equal(stores.organizationV2Store.read().placements[chatKey(topicChatIdFor(draftRecovery.draft.draftId, "t1"))]?.folderId, folderId);
		recorder.resolveAll();
		await flush();
	});

	it("keeps duplicate-filename original materials isolated for extraction and uses distinct explicit sourceIds in importNotes", async () => {
		const sharedId = sourceIdForFile("notes.md");
		const sharedPath = materialPathFor(sharedId);
		fs.mkdirSync(PATHS.materials, { recursive: true });
		fs.writeFileSync(sharedPath, "EXISTING OTHER CHAT", "utf-8");

		const staged = await createTopicSplitDraft([
			new File(["Alpha content"], "notes.md", { type: "text/markdown" }),
			new File(["Beta content"], "notes.md", { type: "text/markdown" }),
		]);
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const draftId = staged.draft.draftId;
		const [src1, src2] = staged.draft.documents.map((d) => d.sourceId) as [string, string];

		// Overwrite shared material before commit to prove extraction uses draft snapshots.
		fs.writeFileSync(sharedPath, "OVERWRITTEN SHARED FILE", "utf-8");

		const recorder = makeRecorder();
		const res = await commitTopicSplit(
			{
				draftId,
				subject: "Dupe Notes",
				topics: [
					{ id: "t1", title: "Part A", goal: "A", material: [{ kind: "whole", sourceId: src1 }] },
					{ id: "t2", title: "Part B", goal: "B", material: [{ kind: "whole", sourceId: src2 }] },
				],
			},
			{ enqueueExtraction: recorder.enqueueExtraction },
		);
		assert.equal(res.ok, true);
		assert.equal(recorder.calls.length, 2);
		assert.notEqual(recorder.calls[0]!.sourceId, recorder.calls[1]!.sourceId);
		assert.notEqual(recorder.calls[0]!.sourceId, sharedId);
		assert.equal(recorder.calls[0]!.filePath, "notes.md");
		assert.equal(recorder.calls[1]!.filePath, "notes.md");
		assert.equal(recorder.calls[0]!.text, "Alpha content");
		assert.equal(recorder.calls[1]!.text, "Beta content");
		assert.equal(fs.readFileSync(sharedPath, "utf-8"), "OVERWRITTEN SHARED FILE");

		// Async rejection records failure without throwing or breaking completed receipt.
		recorder.rejectAt(0, new Error("models not configured"));
		recorder.resolveAll();
		await flush();
		const receipt = readTopicSplitCommit(draftId)!;
		assert.equal(receipt.extractions[0]!.status, "failed");
		assert.equal(receipt.extractions[0]!.error, "models not configured");
		assert.equal(receipt.extractions[1]!.status, "completed");

		// Verify real extraction.importNotes + sourceDirectory.registerImport accept distinct explicit sourceIds for the same filename.
		const pipeline = createExtractionPipeline({
			...stores,
			engineFor: () => makeFauxEngine([fauxAssistantMessage("ok")]),
		});
		const idA = extractionSourceIdFor(draftId, src1);
		const idB = extractionSourceIdFor(draftId, src2);
		await pipeline.importNotes({ sourceId: idA, filePath: "notes.md", text: "" }, () => sourceDirectory.registerImport("notes.md", idA));
		await pipeline.importNotes({ sourceId: idB, filePath: "notes.md", text: "" }, () => sourceDirectory.registerImport("notes.md", idB));
		const sources = stores.graphStore.readSources();
		assert.ok(sources.some((s) => s.id === idA && s.filePath === "notes.md"));
		assert.ok(sources.some((s) => s.id === idB && s.filePath === "notes.md"));
	});

	it("aborts active refine leases with 409 when commit accepts the draft and serializes concurrent same-draft requests", async () => {
		const staged = await createTopicSplitDraft([new File(["Line 1\nLine 2"], "r.md", { type: "text/markdown" })]);
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const draftId = staged.draft.draftId;
		const src1 = staged.draft.documents[0]!.sourceId;
		const topics = [{ id: "t1", title: "T1", goal: "G1", material: [{ kind: "whole" as const, sourceId: src1 }] }];

		let releaseRefine!: () => void;
		let refineSignal!: AbortSignal;
		const refinePromise = withDraftLease(draftId, undefined, async (_draft, signal) => {
			refineSignal = signal;
			await new Promise<void>((resolve) => {
				releaseRefine = resolve;
				signal.addEventListener("abort", () => resolve(), { once: true });
			});
			return "aborted";
		});

		const recorder = makeRecorder();
		const [c1, c2] = await Promise.all([
			handleTopicSplitCommit(commitRequest({ draftId, subject: "Same", topics }), { enqueueExtraction: recorder.enqueueExtraction }),
			handleTopicSplitCommit(commitRequest({ draftId, subject: "Different", topics }), { enqueueExtraction: recorder.enqueueExtraction }),
		]);
		assert.equal(refineSignal.aborted, true);
		releaseRefine();
		await refinePromise;

		const statuses = [c1.status, c2.status].sort((a, b) => a - b);
		assert.deepEqual(statuses, [200, 409]);
		assert.equal(recorder.calls.length, 1);

		const winning = c1.status === 200 ? "Same" : "Different";
		assert.equal(readTopicSplitCommit(draftId)?.intent.subject, winning);
		recorder.resolveAll();
		await flush();
	});

	it("returns structured 409 when handleTopicSplitRefine is preempted by a commit", async () => {
		const staged = await createTopicSplitDraft([new File(["Line 1\nLine 2"], "p.md", { type: "text/markdown" })]);
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const draftId = staged.draft.draftId;
		const src1 = staged.draft.documents[0]!.sourceId;
		const topics = [{ id: "t1", title: "T1", goal: "G1", material: [{ kind: "whole" as const, sourceId: src1 }] }];

		const faux = createFauxCore({ provider: "faux-preempt", models: [{ id: "m" }] });
		const model = faux.getModel("m")!;
		let signalSeen: AbortSignal | undefined;
		let startedResolve!: () => void;
		const started = new Promise<void>((resolve) => { startedResolve = resolve; });
		const slowEngine: PiEngine = {
			model,
			streamFn: (_m, ctx, options) => {
				signalSeen = options?.signal;
				startedResolve();
				return faux.stream(model, ctx, options);
			},
		};
		faux.setResponses([
			async (_context, options) => {
				const signal = options?.signal;
				assert.ok(signal);
				if (!signal.aborted) {
					await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
				}
				throw new DOMException("aborted", "AbortError");
			},
		]);

		// Keep planner running long enough for commit to abort it.
		const refineReq = handleTopicSplitRefine(
			new Request("http://localhost/api/topic-split/refine", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ draftId, subject: "S", topics, instruction: "rename" }),
			}),
			{
				engine: {
					model,
					streamFn: (m, ctx, opts) => {
						startedResolve();
						return slowEngine.streamFn(m, ctx, opts);
					},
				},
			},
		);
		await started;
		const recorder = makeRecorder();
		const committed = await handleTopicSplitCommit(
			commitRequest({ draftId, subject: "S", topics }),
			{ enqueueExtraction: recorder.enqueueExtraction },
		);
		assert.equal(committed.status, 200);
		const refineRes = await refineReq;
		assert.equal(signalSeen?.aborted || refineRes.status === 409, true);
		assert.equal(refineRes.status, 409);
		assert.equal(((await refineRes.json()) as { code: string }).code, "commit_conflict");
		recorder.resolveAll();
		await flush();
	});

	it("rejects invalid payloads, unknown styles, cancelled drafts, and missing/expired drafts with structured error shapes", async () => {
		const badJson = await handleTopicSplitCommit(new Request("http://localhost/api/topic-split/commit", { method: "POST", body: "{" }));
		assert.equal(badJson.status, 400);
		assert.equal(((await badJson.json()) as { code: string }).code, "invalid_request");

		const missing = await handleTopicSplitCommit(
			commitRequest({
				draftId: "00000000-0000-4000-8000-000000000000",
				subject: "S",
				topics: [{ id: "t1", title: "T", goal: "G", material: [{ kind: "whole", sourceId: "dsrc_1" }] }],
			}),
		);
		assert.equal(missing.status, 404);
		assert.equal(((await missing.json()) as { code: string }).code, "draft_not_found");

		const staged = await createTopicSplitDraft([new File(["body"], "doc.md", { type: "text/markdown" })]);
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const src1 = staged.draft.documents[0]!.sourceId;
		const badStyle = await handleTopicSplitCommit(
			commitRequest({
				draftId: staged.draft.draftId,
				subject: "S",
				styleId: "does_not_exist",
				topics: [{ id: "t1", title: "T", goal: "G", material: [{ kind: "whole", sourceId: src1 }] }],
			}),
		);
		assert.equal(badStyle.status, 400);
		assert.equal(((await badStyle.json()) as { code: string }).code, "invalid_request");

		const foreignSource = await handleTopicSplitCommit(
			commitRequest({
				draftId: staged.draft.draftId,
				subject: "S",
				topics: [{ id: "t1", title: "T", goal: "G", material: [{ kind: "whole", sourceId: "other_src" }] }],
			}),
		);
		assert.equal(foreignSource.status, 400);
		assert.equal(((await foreignSource.json()) as { code: string }).code, "invalid_request");

		const expired = await createTopicSplitDraft([new File(["old"], "old.md", { type: "text/markdown" })], { ttlMs: 1000, now: 1000 });
		assert.ok(expired.ok);
		if (!expired.ok) return;
		const expRes = await handleTopicSplitCommit(
			commitRequest({
				draftId: expired.draft.draftId,
				subject: "S",
				topics: [{ id: "t1", title: "T", goal: "G", material: [{ kind: "whole", sourceId: expired.draft.documents[0]!.sourceId }] }],
			}),
			{ now: () => 5000 },
		);
		assert.equal(expRes.status, 404);
		assert.equal(((await expRes.json()) as { code: string }).code, "draft_not_found");
	});

	it("recovers enqueued extractions after restart even when completedAt is set and source was already admitted, without resurrecting deleted chats", async () => {
		const staged = await createTopicSplitDraft([
			new File(["Missing source doc"], "missing.md", { type: "text/markdown" }),
			new File(["Partial source doc"], "partial.md", { type: "text/markdown" }),
		]);
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const draftId = staged.draft.draftId;
		const [srcMissing, srcPartial] = staged.draft.documents.map((d) => d.sourceId) as [string, string];

		const firstRecorder = makeRecorder();
		const committed = await commitTopicSplit(
			{
				draftId,
				subject: "Recovery",
				topics: [
					{ id: "t1", title: "One", goal: "G1", material: [{ kind: "whole", sourceId: srcMissing }] },
					{ id: "t2", title: "Two", goal: "G2", material: [{ kind: "whole", sourceId: srcPartial }] },
				],
			},
			{ enqueueExtraction: firstRecorder.enqueueExtraction },
		);
		assert.ok(committed.ok);
		if (!committed.ok) return;

		// Verify completedAt is already stamped while both extractions remain `enqueued`.
		const preRestart = readTopicSplitCommit(draftId)!;
		assert.ok(preRestart.completedAt);
		assert.equal(preRestart.extractions[0]!.status, "enqueued");
		assert.equal(preRestart.extractions[1]!.status, "enqueued");

		// Simulate importNotes having persisted upsertSource for srcPartial BEFORE crashing mid-run.
		const partialGraphSourceId = extractionSourceIdFor(draftId, srcPartial);
		stores.graphStore.upsertSource({ id: partialGraphSourceId, filePath: "partial.md", importedAt: "2026-01-01T00:00:00.000Z" });

		// User deletes the first chat before restart.
		assert.equal(stores.chatStore.deleteChat(committed.chatIds[0]!), true);

		// Simulate process restart (clears in-process active extraction registry and bumps generation).
		resetTopicSplitStateOnRestore();

		// Stale promise settling AFTER restart must be a complete no-op.
		firstRecorder.resolveAll();
		await flush();
		assert.equal(readTopicSplitCommit(draftId)!.extractions[0]!.status, "enqueued");
		assert.equal(readTopicSplitCommit(draftId)!.extractions[1]!.status, "enqueued");
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), draftId)), true);

		// Concurrent recovery + API replay must dedup and enqueue BOTH sources exactly ONCE (including admitted source).
		const recoveryRecorder = makeRecorder();
		await Promise.all([
			recoverTopicSplitCommits({ enqueueExtraction: recoveryRecorder.enqueueExtraction }),
			commitTopicSplit(
				{
					draftId,
					subject: "Recovery",
					topics: [
						{ id: "t1", title: "One", goal: "G1", material: [{ kind: "whole", sourceId: srcMissing }] },
						{ id: "t2", title: "Two", goal: "G2", material: [{ kind: "whole", sourceId: srcPartial }] },
					],
				},
				{ enqueueExtraction: recoveryRecorder.enqueueExtraction },
			),
		]);

		assert.deepEqual(recoveryRecorder.calls.map((c) => c.draftSourceId), [srcMissing, srcPartial]);
		assert.equal(recoveryRecorder.calls[0]!.text, "Missing source doc");
		assert.equal(recoveryRecorder.calls[1]!.text, "Partial source doc");
		assert.equal(stores.chatStore.getChat(committed.chatIds[0]!), null, "deleted chat must never be resurrected");

		// Draft stays until BOTH finish, then cleans up cleanly.
		recoveryRecorder.resolveAll();
		await flush();
		const settled = readTopicSplitCommit(draftId)!;
		assert.equal(settled.extractions[0]!.status, "completed");
		assert.equal(settled.extractions[1]!.status, "completed");
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), draftId)), false);
	});

	it("resumes durable extraction across pre-admission, post-admission, partial chunk, mid-chunk crash, and pre-settlement without duplicate evidence or usage", async () => {
		const waitFor = async (predicate: () => boolean) => {
			for (let i = 0; i < 100; i++) {
				if (predicate()) return;
				await flush();
			}
			assert.fail("Timed out waiting for async extraction settlement");
		};
		const makePipeline = (opts: {
			onExtract: (prompt: string, callIndex: number) => unknown;
			onAudit?: (prompt: string, callIndex: number) => unknown;
			graphStore?: typeof stores.graphStore;
			chunkTokens?: number;
		}) => {
			let extractCalls = 0;
			let auditCalls = 0;
			const makeStage = (toolName: string, cb: (prompt: string, callIndex: number) => unknown): PiEngine => {
				const faux = createFauxCore({ provider: "faux-durable", models: [{ id: "m" }] });
				const model = faux.getModel("m")!;
				type StepFn = Extract<Parameters<typeof faux.setResponses>[0][number], (...args: never[]) => unknown>;
				const step: StepFn = (context) => {
					const idx = toolName === "submit_findings" ? ++extractCalls : ++auditCalls;
					const lastMsg = context.messages[context.messages.length - 1];
					const prompt = typeof lastMsg?.content === "string"
						? lastMsg.content
						: Array.isArray(lastMsg?.content)
							? lastMsg.content.map((p) => (p.type === "text" ? p.text : "")).join("")
							: "";
					const result = cb(prompt, idx);
					return fauxAssistantMessage(
						[fauxToolCall(toolName, result as ToolCall["arguments"], { id: `${toolName}-${idx}` })],
						{ stopReason: "toolUse" },
					);
				};
				faux.setResponses(Array.from({ length: 8 }, () => step));
				return { model, streamFn: faux.stream };
			};
			const pipeline = createExtractionPipeline({
				chatStore: stores.chatStore,
				graphStore: opts.graphStore ?? stores.graphStore,
				getChunkTokens: () => opts.chunkTokens ?? 500,
				engineFor: (role) => role === "extractor"
					? makeStage("submit_findings", opts.onExtract)
					: makeStage("submit_review", opts.onAudit ?? (() => ({ links: [] }))),
			});
			return {
				pipeline,
				counts: () => ({ extractCalls, auditCalls }),
			};
		};

		// Set minimum valid chunk budget (500 tok) at commit time; later we change settings to prove snapshot chunkTokens is preserved.
		writeSettings({
			models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" }, thinkingLevel: "medium" } },
			graph: { extractionChunkTokens: 500 },
		});
		const chunk1 = `First chunk alpha ${"word ".repeat(320)}end1`;
		const chunk2 = `Second chunk beta ${"word ".repeat(320)}end2`;
		const staged = await createTopicSplitDraft([new File([`${chunk1}\n${chunk2}`], "durable.md", { type: "text/markdown" })]);
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const draftId = staged.draft.draftId;
		const docId = staged.draft.documents[0]!.sourceId;
		const sourceId = extractionSourceIdFor(draftId, docId);
		const topics = [{ id: "t1", title: "Durable", goal: "Learn", material: [{ kind: "whole" as const, sourceId: docId }] }];

		// Commit with an initially deferred enqueue so we control each crash/recovery step explicitly.
		const initialHold = makeRecorder();
		const committed = await commitTopicSplit({ draftId, subject: "Durable", topics }, { enqueueExtraction: initialHold.enqueueExtraction });
		assert.ok(committed.ok);
		assert.equal(readTopicSplitCommit(draftId)?.extractions[0]?.chunkTokens, 500);
		assert.equal(stores.graphStore.readSources().length, 0);

		// Change global chunkTokens setting to prove durable snapshot uses 500, not 4096.
		writeSettings({
			models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" }, thinkingLevel: "medium" } },
			graph: { extractionChunkTokens: 4096 },
		});

		// Delete topic chat to ensure extraction recovery never touches chat materialization.
		assert.equal(stores.chatStore.deleteChat(committed.chatIds[0]!), true);

		// 1. Simulate crash after source admission, BEFORE any chunk merges.
		stores.graphStore.upsertSource({ id: sourceId, filePath: "durable.md", importedAt: "2026-02-01T00:00:00.000Z" });
		const preExistingSharedNode = {
			id: "n_shared000001",
			name: "Shared",
			statement: "Shared existing proposition.",
			aliases: [],
			createdAt: "2026-01-01T00:00:00.000Z",
			provenance: [{ chatId: "other_chat", messageId: "m1" }],
		};
		stores.graphStore.appendNode(preExistingSharedNode);

		// 2. Simulate mid-chunk crash on chunk 1: node + link + chain written, appendCoverage throws before committing chunk 1!
		resetTopicSplitStateOnRestore();
		let failCoverageOnce = true;
		const crashingStore: typeof stores.graphStore = {
			...stores.graphStore,
			appendCoverage: (entry) => {
				if (failCoverageOnce) {
					failCoverageOnce = false;
					throw new Error("simulated crash before coverage commit");
				}
				stores.graphStore.appendCoverage(entry);
			},
		};
		const midChunkCrash = makePipeline({
			graphStore: crashingStore,
			onExtract: (_prompt, idx) => idx === 1
				? {
					propositions: [
						{ id: "p1", name: "Alpha", statement: "Alpha idea.", aliases: [] },
						{ id: "p_shared", name: "Shared", statement: "Shared alias.", aliases: ["shared phrasing"] },
					],
					chains: [{ premises: ["p_shared"], conclusion: "p1" }],
				}
				: { propositions: [{ id: "p2", name: "Beta", statement: "Beta idea.", aliases: [] }], chains: [] },
			onAudit: () => ({ links: [{ id: "p_shared", linkTo: preExistingSharedNode.id }] }),
		});
		await recoverTopicSplitCommits({
			enqueueExtraction: (req) => midChunkCrash.pipeline.importNotes(
				{ sourceId: req.sourceId, filePath: req.filePath, text: req.text, durable: { contentSha256: req.contentSha256, chunkTokens: req.chunkTokens } },
			),
		});
		await waitFor(() => readTopicSplitCommit(draftId)?.extractions[0]?.status === "failed");

		// Non-permanent failure MUST preserve the immutable approved snapshot for retry!
		assert.equal(readTopicSplitCommit(draftId)?.extractions[0]?.permanent, undefined);
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), draftId)), true);
		assert.equal(stores.graphStore.readSources().find((s) => s.id === sourceId)?.importedAt, "2026-02-01T00:00:00.000Z");

		// Note: mid-chunk crash happened on chunk 1 while chunk 2 succeeded and committed coverage.
		const coverageAfterMid = stores.graphStore.readCoverage().filter((c) => c.chatId === sourceId);
		assert.equal(coverageAfterMid.length, 1, "only the succeeded chunk wrote coverage");
		const usageAfterMid = stores.graphStore.readSources().find((s) => s.id === sourceId)?.extractions?.length ?? 0;
		assert.equal(usageAfterMid, 2);

		// 3. Recovery replays ONLY the uncommitted chunk (chunk 1), purges its partial lines first,
		//    preserves the shared node & chunk 2, and completes with ZERO duplicate evidence!
		const resumeRun = makePipeline({
			onExtract: (prompt) => {
				assert.match(prompt, /First chunk alpha/);
				return {
					propositions: [
						{ id: "p1", name: "Alpha", statement: "Alpha idea.", aliases: [] },
						{ id: "p_shared", name: "Shared", statement: "Shared alias.", aliases: ["shared phrasing"] },
					],
					chains: [{ premises: ["p_shared"], conclusion: "p1" }],
				};
			},
			onAudit: () => ({ links: [{ id: "p_shared", linkTo: preExistingSharedNode.id }] }),
		});
		await recoverTopicSplitCommits({
			enqueueExtraction: (req) => resumeRun.pipeline.importNotes(
				{ sourceId: req.sourceId, filePath: req.filePath, text: req.text, durable: { contentSha256: req.contentSha256, chunkTokens: req.chunkTokens } },
			),
		});
		await waitFor(() => readTopicSplitCommit(draftId)?.extractions[0]?.status === "completed");
		assert.equal(resumeRun.counts().extractCalls, 1, "committed chunk 2 must not be re-extracted");
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), draftId)), false);
		assert.equal(stores.chatStore.getChat(committed.chatIds[0]!), null);

		const finalNodes = stores.graphStore.readNodes();
		assert.equal(finalNodes.filter((n) => n.name === "Alpha").length, 1, "mid-chunk crash must not duplicate Alpha node");
		assert.equal(finalNodes.filter((n) => n.name === "Beta").length, 1, "Beta must appear exactly once");
		assert.equal(finalNodes.filter((n) => n.id === preExistingSharedNode.id && n.provenance.some((p) => p.chatId === "other_chat")).length, 1, "shared node preserved");
		assert.equal(finalNodes.filter((n) => n.id === preExistingSharedNode.id && n.provenance.some((p) => p.chatId === sourceId)).length, 1, "shared link line not duplicated");
		assert.equal(stores.graphStore.readChains().filter((c) => c.provenance.some((p) => p.chatId === sourceId)).length, 1, "chain line not duplicated");
		assert.equal(stores.graphStore.readCoverage().filter((c) => c.chatId === sourceId).length, 2);
		assert.equal(stores.graphStore.readCheckpoints().filter((c) => c.chatId === sourceId).length, 1);

		// 4. Last chunk completed before receipt settlement: force receipt back to `enqueued`
		//    and re-run recovery. Zero LLM calls, zero ledger appends, zero usage appends!
		const usageBeforeSettle = stores.graphStore.readSources().find((s) => s.id === sourceId)?.extractions?.length ?? 0;
		const nodesBeforeSettle = stores.graphStore.readNodes().length;
		const chainsBeforeSettle = stores.graphStore.readChains().length;
		const staged2 = await createTopicSplitDraft([new File([`${chunk1}\n${chunk2}`], "durable.md", { type: "text/markdown" })]);
		assert.ok(staged2.ok);
		if (!staged2.ok) return;
		const receipt = readTopicSplitCommit(draftId)!;
		receipt.extractions[0] = {
			...receipt.extractions[0]!,
			status: "enqueued",
			snapshotPath: staged2.draft.documents[0]!.path,
			finishedAt: undefined,
		};
		fs.writeFileSync(topicSplitCommitPath(draftId), JSON.stringify(receipt, null, 2));
		const noopRun = makePipeline({
			onExtract: () => { throw new Error("must not re-extract already covered chunks"); },
		});
		await recoverTopicSplitCommits({
			enqueueExtraction: (req) => noopRun.pipeline.importNotes(
				{ sourceId: req.sourceId, filePath: req.filePath, text: req.text, durable: { contentSha256: req.contentSha256, chunkTokens: req.chunkTokens } },
			),
		});
		await waitFor(() => readTopicSplitCommit(draftId)?.extractions[0]?.status === "completed");
		assert.equal(noopRun.counts().extractCalls, 0);
		assert.equal(stores.graphStore.readNodes().length, nodesBeforeSettle);
		assert.equal(stores.graphStore.readChains().length, chainsBeforeSettle);
		assert.equal(stores.graphStore.readCheckpoints().filter((c) => c.chatId === sourceId).length, 1);
		assert.equal(stores.graphStore.readSources().find((s) => s.id === sourceId)?.extractions?.length ?? 0, usageBeforeSettle);
	});

	it("keeps snapshot on aborted/busy interruptions and cleans up only on permanent input failure or completion", async () => {
		const staged = await createTopicSplitDraft([new File(["Snap content"], "snap.md", { type: "text/markdown" })]);
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const draftId = staged.draft.draftId;
		const docId = staged.draft.documents[0]!.sourceId;
		const topics = [{ id: "t1", title: "Snap", goal: "G", material: [{ kind: "whole" as const, sourceId: docId }] }];

		const committed = await commitTopicSplit(
			{ draftId, subject: "Snap", topics },
			{ enqueueExtraction: () => Promise.reject(new NotesImportError("aborted", { nodes: 0, chains: 0 }, "interrupted")) },
		);
		assert.ok(committed.ok);
		await flush();
		assert.equal(readTopicSplitCommit(draftId)?.extractions[0]?.status, "enqueued");
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), draftId)), true);

		// Busy keeps status enqueued and preserves snapshot.
		resetTopicSplitStateOnRestore();
		await recoverTopicSplitCommits({
			enqueueExtraction: () => Promise.reject(new NotesImportError("busy", { nodes: 0, chains: 0 }, "already running")),
		});
		await flush();
		assert.equal(readTopicSplitCommit(draftId)?.extractions[0]?.status, "enqueued");
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), draftId)), true);

		// Tampering with snapshot causes permanent input failure and cleans up draft.
		fs.writeFileSync(staged.draft.documents[0]!.path, "TAMPERED", "utf-8");
		resetTopicSplitStateOnRestore();
		await recoverTopicSplitCommits({ enqueueExtraction: () => Promise.resolve() });
		assert.equal(readTopicSplitCommit(draftId)?.extractions[0]?.status, "failed");
		assert.equal(readTopicSplitCommit(draftId)?.extractions[0]?.permanent, true);
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), draftId)), false);
	});

	it("aborts and fences in-flight extraction writes on restore so stale jobs cannot contaminate replacement dataset", async () => {
		let signalSeen: AbortSignal | undefined;
		let releaseExtract!: () => void;
		const extractStarted = new Promise<void>((resolve) => {
			// assigned below
			releaseExtract = resolve;
		});
		let notifyStarted!: () => void;
		const started = new Promise<void>((resolve) => { notifyStarted = resolve; });

		const faux = createFauxCore({ provider: "faux-restore-fence", models: [{ id: "m" }] });
		const model = faux.getModel("m")!;
		faux.setResponses([
			async () => {
				notifyStarted();
				await extractStarted;
				return fauxAssistantMessage(
					[fauxToolCall("submit_findings", {
						propositions: [{ id: "p1", name: "Stale Node", statement: "Should never land.", aliases: [] }],
						chains: [],
					}, { id: "c1" })],
					{ stopReason: "toolUse" },
				);
			},
		]);
		const ignoringSignalEngine: PiEngine = {
			model,
			streamFn: (m, ctx, opts) => {
				signalSeen = opts?.signal;
				return faux.stream(m, ctx, opts);
			},
		};
		const auditFaux = createFauxCore({ provider: "faux-restore-audit", models: [{ id: "m" }] });
		const auditModel = auditFaux.getModel("m")!;
		auditFaux.setResponses([
			() => fauxAssistantMessage([fauxToolCall("submit_review", { links: [] }, { id: "a1" })], { stopReason: "toolUse" }),
		]);

		const pipeline = createExtractionPipeline({
			...stores,
			engineFor: (role) => role === "extractor" ? ignoringSignalEngine : { model: auditModel, streamFn: auditFaux.stream },
		});

		const staged = await createTopicSplitDraft([new File(["Stale doc text"], "stale.md", { type: "text/markdown" })]);
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const draftId = staged.draft.draftId;
		const docId = staged.draft.documents[0]!.sourceId;

		const committed = await commitTopicSplit(
			{
				draftId,
				subject: "Fence",
				topics: [{ id: "t1", title: "Fence", goal: "G", material: [{ kind: "whole", sourceId: docId }] }],
			},
			{
				enqueueExtraction: (req) => pipeline.importNotes({
					sourceId: req.sourceId,
					filePath: req.filePath,
					text: req.text,
					durable: { contentSha256: req.contentSha256, chunkTokens: req.chunkTokens },
				}),
			},
		);
		assert.ok(committed.ok);
		await started;

		// Simulate sync restore replacing the dataset while the extraction LLM call is in flight.
		setRestoreBlocked(true);
		resetTopicSplitStateOnRestore();
		assert.equal(signalSeen?.aborted, true, "restore must abort in-flight topic-split extraction");
		fs.rmSync(PATHS.data, { recursive: true, force: true });
		fs.mkdirSync(PATHS.data, { recursive: true });
		setRestoreBlocked(false);

		// Now release the stale LLM response that ignored AbortSignal!
		releaseExtract();
		await flush();
		await flush();

		assert.equal(stores.graphStore.readNodes().length, 0, "stale extraction must not write nodes into replacement dataset");
		assert.equal(stores.graphStore.readChains().length, 0, "stale extraction must not write chains into replacement dataset");
		assert.equal(stores.graphStore.readCoverage().length, 0, "stale extraction must not write coverage into replacement dataset");
		assert.equal(stores.graphStore.readCheckpoints().length, 0, "stale extraction must not write checkpoints into replacement dataset");
		assert.equal(stores.graphStore.readSources().length, 0, "stale extraction must not write sources into replacement dataset");
		assert.equal(readTopicSplitCommit(draftId), null, "stale callback must not write receipt into replacement dataset");
	});

	it("stops immediately without merging or advancing when aborted while extractor or auditor ignores signal", async () => {
		const chunk1 = `Chunk one ${"alpha ".repeat(320)}end1`;
		const chunk2 = `Chunk two ${"beta ".repeat(320)}end2`;
		const runIgnoreCase = async (abortDuring: "extract" | "audit") => {
			fs.rmSync(PATHS.data, { recursive: true, force: true });
			fs.mkdirSync(PATHS.data, { recursive: true });
			const sourceId = `src_abort_${abortDuring}`;
			let extractCalls = 0;
			let auditCalls = 0;
			let releaseStage!: () => void;
			const hold = new Promise<void>((resolve) => { releaseStage = resolve; });
			let notifyEntered!: () => void;
			const entered = new Promise<void>((resolve) => { notifyEntered = resolve; });

			const extractFaux = createFauxCore({ provider: `faux-ig-ext-${abortDuring}`, models: [{ id: "m" }] });
			const extractModel = extractFaux.getModel("m")!;
			extractFaux.setResponses([
				async () => {
					extractCalls++;
					if (abortDuring === "extract") {
						notifyEntered();
						await hold;
					}
					return fauxAssistantMessage(
						[fauxToolCall("submit_findings", {
							propositions: [{ id: "p1", name: "Should Not Merge", statement: "Aborted chunk must not write.", aliases: [] }],
							chains: [],
						}, { id: `e-${extractCalls}` })],
						{ stopReason: "toolUse" },
					);
				},
			]);

			const auditFaux = createFauxCore({ provider: `faux-ig-aud-${abortDuring}`, models: [{ id: "m" }] });
			const auditModel = auditFaux.getModel("m")!;
			auditFaux.setResponses([
				async () => {
					auditCalls++;
					if (abortDuring === "audit") {
						notifyEntered();
						await hold;
					}
					return fauxAssistantMessage([fauxToolCall("submit_review", { links: [] }, { id: `a-${auditCalls}` })], { stopReason: "toolUse" });
				},
			]);

			const pipeline = createExtractionPipeline({
				chatStore: stores.chatStore,
				graphStore: stores.graphStore,
				engineFor: (role) => role === "extractor"
					? { model: extractModel, streamFn: (m, ctx, opts) => extractFaux.stream(m, ctx, opts) }
					: { model: auditModel, streamFn: (m, ctx, opts) => auditFaux.stream(m, ctx, opts) },
			});

			const runPromise = pipeline.importNotes({
				sourceId,
				filePath: `abort-${abortDuring}.md`,
				text: `${chunk1}\n${chunk2}`,
				durable: { contentSha256: `sha-${abortDuring}`, chunkTokens: 500 },
			});
			await entered;
			assert.equal(abortExtraction(sourceId), true, `must abort active ${abortDuring} run`);
			releaseStage();

			await assert.rejects(
				() => runPromise,
				(err: unknown) => err instanceof NotesImportError && err.outcome === "aborted",
			);
			assert.equal(extractCalls, 1, `must not advance to chunk 2 after abort during ${abortDuring}`);
			assert.equal(auditCalls, abortDuring === "audit" ? 1 : 0, `must not run auditor after abort during ${abortDuring}`);
			assert.equal(stores.graphStore.readNodes().length, 0, `must not write nodes after abort during ${abortDuring}`);
			assert.equal(stores.graphStore.readChains().length, 0, `must not write chains after abort during ${abortDuring}`);
			assert.equal(stores.graphStore.readCoverage().length, 0, `must not write coverage after abort during ${abortDuring}`);
			assert.equal(stores.graphStore.readCheckpoints().length, 0, `must not write checkpoints after abort during ${abortDuring}`);
		};

		await runIgnoreCase("extract");
		await runIgnoreCase("audit");
	});

	it("persists user stop via /api/activity/abort as permanent cancellation that wins over late success, replay, and recovery", async () => {
		const staged = await createTopicSplitDraft([new File(["User stop content"], "stop.md", { type: "text/markdown" })]);
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const draftId = staged.draft.draftId;
		const docId = staged.draft.documents[0]!.sourceId;
		const sourceId = extractionSourceIdFor(draftId, docId);
		const topics = [{ id: "t1", title: "Stop", goal: "G", material: [{ kind: "whole" as const, sourceId: docId }] }];

		const recorder = makeRecorder();
		const committed = await commitTopicSplit(
			{ draftId, subject: "Stop", topics },
			{ enqueueExtraction: recorder.enqueueExtraction },
		);
		assert.ok(committed.ok);
		assert.equal(recorder.calls.length, 1);
		assert.equal(recorder.calls[0]!.sourceId, sourceId);

		// Simulate the Activity dock Stop button.
		const abortRes = await abortActivityRoute(new Request("http://localhost/api/activity/abort", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ kind: "extraction", id: sourceId }),
		}));
		assert.equal(abortRes.status, 200);
		const afterStop = readTopicSplitCommit(draftId)?.extractions[0];
		assert.equal(afterStop?.status, "cancelled");
		assert.equal(afterStop?.permanent, true);
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), draftId)), false, "settled cancelled receipt cleans up draft dir");

		// A late success arriving after Stop must NOT overwrite permanent cancellation.
		recorder.resolveAll();
		await flush();
		assert.equal(readTopicSplitCommit(draftId)?.extractions[0]?.status, "cancelled");
		assert.equal(readTopicSplitCommit(draftId)?.extractions[0]?.permanent, true);

		// Neither replay nor recovery may re-enqueue a permanently cancelled extraction.
		const replayCalls: TopicSplitExtractionRequest[] = [];
		const replayed = await commitTopicSplit(
			{ draftId, subject: "Stop", topics },
			{ enqueueExtraction: (req) => { replayCalls.push(req); return Promise.resolve(); } },
		);
		assert.ok(replayed.ok);
		await recoverTopicSplitCommits({
			enqueueExtraction: (req) => { replayCalls.push(req); return Promise.resolve(); },
		});
		assert.equal(replayCalls.length, 0);
		assert.equal(readTopicSplitCommit(draftId)?.extractions[0]?.status, "cancelled");
		assert.equal(readTopicSplitCommit(draftId)?.extractions[0]?.permanent, true);
	});

	it("preserves snapshot on transient failure across sweeps, and prevents deleted source resurrection", async () => {
		const staged = await createTopicSplitDraft([new File(["Delete me content"], "del.md", { type: "text/markdown" })]);
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const draftId = staged.draft.draftId;
		const docId = staged.draft.documents[0]!.sourceId;
		const sourceId = extractionSourceIdFor(draftId, docId);
		const topics = [{ id: "t1", title: "Del", goal: "G", material: [{ kind: "whole" as const, sourceId: docId }] }];

		// Register the source as admitted before a transient failure.
		const committed = await commitTopicSplit(
			{ draftId, subject: "Del", topics },
			{
				enqueueExtraction: async () => {
					stores.graphStore.upsertSource({ id: sourceId, filePath: "del.md", importedAt: "2026-01-01T00:00:00.000Z" });
					sourceDirectory.registerImport("del.md", sourceId);
					throw new Error("temporary network timeout");
				},
			},
		);
		assert.ok(committed.ok);
		await flush();
		assert.equal(readTopicSplitCommit(draftId)?.extractions[0]?.status, "failed");
		assert.equal(readTopicSplitCommit(draftId)?.extractions[0]?.permanent, undefined);
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), draftId)), true);

		// TTL sweep must preserve transient (non-permanent) failed snapshots.
		assert.equal(await sweepExpiredTopicSplitDrafts(Date.now() + 999_999_999), 0);
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), draftId)), true);

		// User explicitly deletes the source from the directory.
		deleteSources({ sourceIds: [sourceId], folderIds: [], deleteSessions: false });
		assert.equal(stores.graphStore.readSources().some((s) => s.id === sourceId), false);
		assert.equal(readTopicSplitCommit(draftId)?.extractions[0]?.status, "cancelled");
		assert.equal(readTopicSplitCommit(draftId)?.extractions[0]?.permanent, true);
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), draftId)), false);

		// Recovery and replay must not re-run extraction or resurrect the deleted source.
		const rerunCalls: TopicSplitExtractionRequest[] = [];
		await recoverTopicSplitCommits({
			enqueueExtraction: (req) => {
				rerunCalls.push(req);
				stores.graphStore.upsertSource({ id: req.sourceId, filePath: req.filePath, importedAt: "2026-01-02T00:00:00.000Z" });
				return Promise.resolve();
			},
		});
		assert.equal(rerunCalls.length, 0);
		assert.equal(stores.graphStore.readSources().some((s) => s.id === sourceId), false);

		// Sanity: non-permanent cancelled status stays unsettled across sweeps.
		const nonPermDraft = await createTopicSplitDraft([new File(["Temp"], "temp.md", { type: "text/markdown" })]);
		assert.ok(nonPermDraft.ok);
		if (!nonPermDraft.ok) return;
		const npId = nonPermDraft.draft.draftId;
		const npSrc = nonPermDraft.draft.documents[0]!.sourceId;
		await commitTopicSplit(
			{ draftId: npId, subject: "NP", topics: [{ id: "t1", title: "NP", goal: "G", material: [{ kind: "whole", sourceId: npSrc }] }] },
			{ enqueueExtraction: () => new Promise(() => {}) },
		);
		const npReceipt = readTopicSplitCommit(npId)!;
		fs.writeFileSync(
			topicSplitCommitPath(npId),
			JSON.stringify({ ...npReceipt, extractions: [{ ...npReceipt.extractions[0]!, status: "cancelled" }] }),
		);
		assert.equal(await sweepExpiredTopicSplitDrafts(Date.now() + 999_999_999), 0);
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), npId)), true);
		assert.equal(cancelTopicSplitExtractionBySourceId(npReceipt.extractions[0]!.sourceId), true);
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), npId)), false);
	});

	it("preserves normal non-topic importNotes behavior (whole-file checkpoint, empty messageId, re-import reprocesses)", async () => {
		let calls = 0;
		const makeStage = (toolName: string): PiEngine => {
			const faux = createFauxCore({ provider: "faux-normal", models: [{ id: "m" }] });
			const model = faux.getModel("m")!;
			const reply = () => {
				if (toolName === "submit_findings") {
					calls++;
					return fauxAssistantMessage(
						[fauxToolCall("submit_findings", {
							propositions: [{ id: "p1", name: `Idea ${calls}`, statement: `Statement ${calls}.`, aliases: [] }],
							chains: [],
						}, { id: `c-${calls}` })],
						{ stopReason: "toolUse" },
					);
				}
				return fauxAssistantMessage([fauxToolCall("submit_review", { links: [] }, { id: `a-${calls}` })], { stopReason: "toolUse" });
			};
			faux.setResponses([reply, reply]);
			return { model, streamFn: faux.stream };
		};
		const pipeline = createExtractionPipeline({
			chatStore: stores.chatStore,
			graphStore: stores.graphStore,
			engineFor: (role) => role === "extractor" ? makeStage("submit_findings") : makeStage("submit_review"),
		});
		await pipeline.importNotes({ filePath: "normal.md", text: "Normal notes content" });
		await pipeline.importNotes({ filePath: "normal.md", text: "Normal notes content" });
		assert.equal(calls, 2, "normal non-topic import must reprocess on explicit re-import");
		assert.equal(stores.graphStore.readCoverage().length, 0, "normal non-topic import must not write coverage rows");
		const srcId = stores.graphStore.readSources()[0]!.id;
		assert.equal(stores.graphStore.readCheckpoints().filter((c) => c.chatId === srcId).length, 2);
		assert.ok(stores.graphStore.readNodes().every((n) => n.provenance.every((p) => p.messageId === "")));
	});
});

function makeFauxEngine(steps: Parameters<ReturnType<typeof createFauxCore>["setResponses"]>[0]): PiEngine {
	const faux = createFauxCore({ provider: "faux-commit", models: [{ id: "commit-model" }] });
	const model = faux.getModel("commit-model")!;
	faux.setResponses(steps);
	return { model, streamFn: faux.stream };
}
