/**
 * Topic-split v3 draft staging & HTTP route handler tests.
 * Uses an isolated scratch data dir and faux engines (no real providers).
 */

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, type FauxResponseStep, type ToolCall } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";

assert.equal(process.env.NODE_ENV, "test", "Run with NODE_ENV=test; these tests must not invoke real providers.");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-topic-split-drafts-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { PATHS } = await import("../config.ts");
const { handleCourseAction } = await import("../src/server/course-actions.ts");
const { getChat, listChats, renameSession } = await import("../src/server/chats.ts");
const { getChatBoot } = await import("../src/server/boot.ts");
const { readNotesFile } = await import("../src/server/notes-file.ts");
const { directoryService } = await import("../src/server/directory.ts");
const { bumpDatasetGeneration, hasActiveAdmittedWrites } = await import("../src/core/restore-gate.ts");
const { chatKey } = await import("../src/core/organization.ts");
const { stores } = await import("../src/server/stores.ts");
const { sourceIdForFile, materialPathFor } = await import("../src/server/session-documents.ts");
const {
	cancelTopicSplitDraft,
	createTopicSplitDraft,
	markTopicSplitDraftCommitted,
	readTopicSplitDraft,
	sweepExpiredTopicSplitDrafts,
	topicSplitDraftsRoot,
	withDraftLease,
} = await import("../src/server/topic-split-drafts.ts");
const {
	handleTopicSplitCancel,
	handleTopicSplitCommit,
	handleTopicSplitMeasure,
	handleTopicSplitPlan,
	handleTopicSplitRefine,
} = await import("../src/server/topic-split-http.ts");
const { materialPageCount, slicePages } = await import("../src/core/topic-split.ts");
const { CURRENT_SETTINGS_VERSION } = await import("../src/core/settings.ts");
const { SUBMIT_TOPIC_PLAN_TOOL, SUBMIT_PLAN_CHAT_REPLY_TOOL } = await import("../src/agent/subagents/topic-planner.ts");
const { tinyPdf } = await import("./helpers/tiny-pdf.ts");

after(() => {
	fs.rmSync(scratch, { recursive: true, force: true });
});

beforeEach(() => {
	fs.rmSync(PATHS.data, { recursive: true, force: true });
	fs.mkdirSync(PATHS.data, { recursive: true });
});

function makeFauxEngine(steps: FauxResponseStep[], onPrompt?: (text: string) => void): PiEngine {
	const faux = createFauxCore({ provider: "faux-routes", models: [{ id: "route-model" }] });
	const model = faux.getModel("route-model")!;
	faux.setResponses(steps);
	return {
		model,
		streamFn: (m, context, options) => {
			onPrompt?.(JSON.stringify(context));
			return faux.stream(m, context, options);
		},
	};
}

function planRequest(files: File[], meta?: Record<string, unknown>, signal?: AbortSignal): Request {
	const form = new FormData();
	for (const file of files) form.append("files", file);
	if (meta) form.set("request", JSON.stringify(meta));
	return new Request("http://localhost/api/topic-split/plan", {
		method: "POST",
		body: form,
		signal,
	});
}

describe("isolated draft staging", () => {
	it("isolates duplicate filenames without touching shared materials and records line metadata", async () => {
		const sharedId = sourceIdForFile("notes.md");
		const sharedFile = materialPathFor(sharedId);
		fs.mkdirSync(PATHS.materials, { recursive: true });
		fs.writeFileSync(sharedFile, "EXISTING CHAT MATERIAL", "utf-8");

		const staged = await createTopicSplitDraft([
			new File(["# First\n\nOne"], "notes.md", { type: "text/markdown" }),
			new File(["# Second\n\nTwo\nThree"], "notes.md", { type: "text/markdown" }),
		]);
		assert.equal(staged.ok, true);
		if (!staged.ok) return;

		assert.equal(staged.draft.documents.length, 2);
		assert.notEqual(staged.draft.documents[0]!.sourceId, staged.draft.documents[1]!.sourceId);
		assert.doesNotMatch(staged.draft.documents[0]!.sourceId, /^dsrc_\d+$/);
		assert.equal(staged.draft.documents[0]!.lines, 3);
		assert.equal(staged.draft.documents[0]!.nonblankLines, 2);
		assert.equal(staged.draft.documents[1]!.lines, 4);
		assert.equal(staged.draft.documents[1]!.nonblankLines, 3);
		assert.equal(fs.readFileSync(sharedFile, "utf-8"), "EXISTING CHAT MATERIAL");
	});

	it("assigns globally draft-scoped sourceIds so a real ID from another draft fails both /refine and /commit", async () => {
		const draftA = await createTopicSplitDraft([new File(["Alpha"], "a.md", { type: "text/markdown" })]);
		const draftB = await createTopicSplitDraft([new File(["Beta"], "b.md", { type: "text/markdown" })]);
		assert.ok(draftA.ok && draftB.ok);
		if (!draftA.ok || !draftB.ok) return;
		const srcA = draftA.draft.documents[0]!.sourceId;
		const srcB = draftB.draft.documents[0]!.sourceId;
		assert.notEqual(srcA, srcB);

		const refineForeign = await handleTopicSplitRefine(
			new Request("http://localhost/api/topic-split/refine", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					draftId: draftB.draft.draftId,
					subject: "S",
					instruction: "split",
					topics: [{ id: "t1", title: "T", goal: "G", material: [{ kind: "whole", sourceId: srcA }] }],
				}),
			}),
			{ engine: makeFauxEngine([]) },
		);
		assert.equal(refineForeign.status, 400);

		const commitForeign = await handleTopicSplitCommit(
			new Request("http://localhost/api/topic-split/commit", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					draftId: draftB.draft.draftId,
					subject: "S",
					topics: [{ id: "t1", title: "T", goal: "G", material: [{ kind: "whole", sourceId: srcA }] }],
				}),
			}),
		);
		assert.equal(commitForeign.status, 400);

		// Legacy sequential id `dsrc_1` is also rejected on new drafts.
		const commitLegacy = await handleTopicSplitCommit(
			new Request("http://localhost/api/topic-split/commit", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					draftId: draftB.draft.draftId,
					subject: "S",
					topics: [{ id: "t1", title: "T", goal: "G", material: [{ kind: "whole", sourceId: "dsrc_1" }] }],
				}),
			}),
		);
		assert.equal(commitLegacy.status, 400);
	});

	it("keeps legacy v3 active drafts readable in their isolated directory", async () => {
		const legacyDraftId = "11111111-1111-4111-8111-111111111111";
		const matDir = path.join(topicSplitDraftsRoot(), legacyDraftId, "materials");
		fs.mkdirSync(matDir, { recursive: true });
		const docPath = path.join(matDir, "dsrc_1.md");
		fs.writeFileSync(docPath, "Legacy line 1\nLegacy line 2", "utf-8");
		fs.writeFileSync(
			path.join(topicSplitDraftsRoot(), legacyDraftId, "draft.json"),
			JSON.stringify({
				draftId: legacyDraftId,
				status: "active",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
				expiresAt: "2099-01-01T00:00:00.000Z",
				documents: [{ sourceId: "dsrc_1", name: "legacy.md", path: docPath, lines: 2, nonblankLines: 2 }],
			}),
		);

		const loaded = readTopicSplitDraft(legacyDraftId);
		assert.equal(loaded?.documents[0]?.sourceId, "dsrc_1");
	});

	it("reports physical PDF page count consistently across measure, draft, and whole range while keeping sparse marker slicing accurate", async () => {
		const sparsePdfBytes = tinyPdf([
			{ runs: [] },
			{ runs: [{ text: "Page two content", x: 72, y: 700 }] },
			{ runs: [] },
			{ runs: [{ text: "Page four content", x: 72, y: 700 }] },
			{ runs: [] },
		]);
		const pdfFile = new File([sparsePdfBytes], "sparse.pdf", { type: "application/pdf" });

		const form = new FormData();
		form.append("files", pdfFile);
		const measureRes = await handleTopicSplitMeasure(
			new Request("http://localhost/api/topic-split/measure", { method: "POST", body: form }),
		);
		assert.equal(measureRes.status, 200);
		const measured = await measureRes.json() as { documents: Array<{ name: string; pages?: number }> };
		assert.equal(measured.documents[0]?.pages, 5);

		const staged = await createTopicSplitDraft([new File([sparsePdfBytes], "sparse.pdf", { type: "application/pdf" })]);
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const doc = staged.draft.documents[0]!;
		assert.equal(doc.pages, 5);
		assert.equal(doc.textPages, 2);
		assert.equal(doc.physicalPages, 5);
		assert.equal(materialPageCount([{ kind: "whole", sourceId: doc.sourceId }], [doc]), 5);

		const markdown = fs.readFileSync(doc.path, "utf-8");
		// v2 marker-bound semantics stay intact when pageCount is omitted.
		assert.equal(slicePages(markdown, 2, 4).ok, true);
		assert.equal(slicePages(markdown, 3, 3).ok, false);
		assert.equal(slicePages(markdown, 1, 2).ok, false);
		// v3 physical-bound semantics accept blank endpoints when the range has text.
		assert.equal(slicePages(markdown, 1, 2, doc.pages).ok, true);
		assert.equal(slicePages(markdown, 4, 5, doc.pages).ok, true);
		assert.equal(slicePages(markdown, 1, 5, doc.pages).ok, true);
		assert.equal(slicePages(markdown, 1, 1, doc.pages).ok, false);
		assert.equal(slicePages(markdown, 3, 3, doc.pages).ok, false);
		assert.equal(slicePages(markdown, 5, 5, doc.pages).ok, false);
		assert.equal(slicePages(markdown, 0, 2, doc.pages).ok, false);
		assert.equal(slicePages(markdown, 4, 6, doc.pages).ok, false);
		assert.equal(materialPageCount([{ kind: "pages", sourceId: doc.sourceId, fromPage: 1, toPage: 5 }], [doc]), 5);

		// Planner, refine, and commit all validate consistently with physical bounds.
		const sparseFaux = createFauxCore({ provider: "faux-sparse", models: [{ id: "route-model" }] });
		const sparseModel = sparseFaux.getModel("route-model")!;
		const engine: PiEngine = {
			model: sparseModel,
			streamFn: (m, context, options) => {
				const match = /sparse\.pdf \(`([^`]+)`\)/.exec(JSON.stringify(context));
				const srcId = match?.[1] ?? "";
				sparseFaux.setResponses([
					fauxAssistantMessage([{
						type: "toolCall",
						id: "s1",
						name: SUBMIT_TOPIC_PLAN_TOOL,
						arguments: {
							subject: "Sparse Study",
							topics: [
								{ id: "t1", title: "Part 1", goal: "Read p1-2", material: [{ kind: "pages", sourceId: srcId, fromPage: 1, toPage: 2 }] },
								{ id: "t2", title: "Part 2", goal: "Read p4-5", material: [{ kind: "pages", sourceId: srcId, fromPage: 4, toPage: 5 }] },
							],
						},
					}]),
				]);
				return sparseFaux.stream(m, context, options);
			},
		};
		const planRes = await handleTopicSplitPlan(
			planRequest([new File([sparsePdfBytes], "sparse.pdf", { type: "application/pdf" })]),
			{ engine },
		);
		assert.equal(planRes.status, 200);
		const planBody = await planRes.json() as { draft: { draftId: string; documents: Array<{ sourceId: string; pages?: number; physicalPages?: number }>; topics: Array<{ id: string; title: string; goal: string; material: Array<{ kind: "pages"; sourceId: string; fromPage: number; toPage: number }> }> } };
		assert.equal(planBody.draft.documents[0]?.pages, 5);
		assert.equal(planBody.draft.documents[0]?.physicalPages, undefined);
		const sparseSrc = planBody.draft.documents[0]!.sourceId;
		// Refine accepts 1-5 and rejects 4-6 / 3-3.
		const badRefine = await handleTopicSplitRefine(
			new Request("http://localhost/api/topic-split/refine", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					draftId: planBody.draft.draftId,
					subject: "Sparse Study",
					topics: [{ id: "t1", title: "Bad", goal: "G", material: [{ kind: "pages", sourceId: sparseSrc, fromPage: 4, toPage: 6 }] }],
					instruction: "refine",
				}),
			}),
			{ engine },
		);
		assert.equal(badRefine.status, 400);
		const emptyRefine = await handleTopicSplitRefine(
			new Request("http://localhost/api/topic-split/refine", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					draftId: planBody.draft.draftId,
					subject: "Sparse Study",
					topics: [{ id: "t1", title: "Empty", goal: "G", material: [{ kind: "pages", sourceId: sparseSrc, fromPage: 3, toPage: 3 }] }],
					instruction: "refine",
				}),
			}),
			{ engine },
		);
		assert.equal(emptyRefine.status, 400);
		// Commit accepts blank-endpoint range 1-5.
		const commitOk = await handleTopicSplitCommit(
			new Request("http://localhost/api/topic-split/commit", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					draftId: planBody.draft.draftId,
					subject: "Sparse Study",
					topics: [{ id: "t1", title: "All Sparse", goal: "Read all", material: [{ kind: "pages", sourceId: sparseSrc, fromPage: 1, toPage: 5 }] }],
				}),
			}),
			{ enqueueExtraction: () => Promise.resolve() },
		);
		assert.equal(commitOk.status, 200);
		const committed = await commitOk.json() as { firstChatId: string; groupId: string };
		const chat = stores.chatStore.getChat(committed.firstChatId)!;
		const matText = fs.readFileSync(chat.sourceDocuments![0]!.path, "utf-8");
		assert.match(matText, /# sparse\.pdf, pp\. 1\u20135/);
		assert.match(matText, /Page two content/);
		assert.match(matText, /Page four content/);

		const organization = stores.organizationV2Store.read();
		const folder = organization.folders.find((entry) => entry.id === committed.groupId);
		assert.ok(folder?.course);
		const { course } = folder;
		assert.equal(course.sources[0]?.physicalPages, 5);
		let coursePrompt = "";
		const discussion = await handleCourseAction(courseRequest({
			action: "revise-outline", courseId: folder.id, instruction: "Confirm the source page count",
			conversation: { history: [], selectedTopicIds: [] },
		}), { engine: makeFauxEngine([fauxAssistantMessage([
			{ type: "toolCall", id: "count", name: SUBMIT_PLAN_CHAT_REPLY_TOOL, arguments: { reply: "Five pages." } },
		])], (prompt) => { coursePrompt = prompt; }) });
		assert.equal(discussion.status, 200);
		assert.match(coursePrompt, /Range format: 5 pages/);
		const lesson = course.lessons[0]!;
		const renameOutline = (title: string, material = lesson.material) => handleCourseAction(courseRequest({
			action: "apply-outline", courseId: folder.id, requestId: randomUUID(),
			base: createHash("sha256").update(JSON.stringify([folder.name, course])).digest("hex"),
			topics: [{ id: lesson.chatId, title, goal: lesson.goal, material }], removed: [],
		}));
		assert.equal((await renameOutline("Sparse revised")).status, 200);
		assert.equal(getChatBoot(chat.id)?.title, "Sparse revised");

		// Pre-fix courses can still edit the lesson without acquiring bounds
		// from a draft receipt or making newly supplied page ranges valid.
		delete course.sources[0]!.physicalPages;
		stores.organizationV2Store.write(organization);
		assert.equal((await renameOutline("Out of range", [{
			kind: "pages", sourceId: course.sources[0]!.sourceId, fromPage: 1, toPage: 6,
		}])).status, 400);
		assert.equal((await renameOutline("Legacy sparse revised")).status, 200);
		assert.equal(getChat(chat.id)?.pendingStart?.topicTitle, "Legacy sparse revised");
	});

	it("allows valid offset marker-bearing MD/TXT uploads and legacy manifests to plan, refine, and commit", async () => {
		const offsetText = "--- Page 3 ---\nChapter One\n\n--- Page 5 ---\nChapter Two";
		const faux = createFauxCore({ provider: "faux-offset", models: [{ id: "route-model" }] });
		const model = faux.getModel("route-model")!;
		let seenPrompt = "";
		const engine: PiEngine = {
			model,
			streamFn: (m, context, options) => {
				const ctxText = JSON.stringify(context);
				seenPrompt = ctxText;
				const match = /offset\.md \(`([^`]+)`\)/.exec(ctxText);
				const srcId = match?.[1] ?? "";
				faux.setResponses([
					fauxAssistantMessage([{
						type: "toolCall",
						id: "s1",
						name: SUBMIT_TOPIC_PLAN_TOOL,
						arguments: {
							subject: "Offset Study",
							topics: [
								{ id: "t1", title: "Page Three", goal: "Read p3", material: [{ kind: "pages", sourceId: srcId, fromPage: 3, toPage: 3 }] },
								{ id: "t2", title: "Page Five", goal: "Read p5", material: [{ kind: "pages", sourceId: srcId, fromPage: 5, toPage: 5 }] },
							],
						},
					}]),
				]);
				return faux.stream(m, context, options);
			},
		};

		const planRes = await handleTopicSplitPlan(
			planRequest([new File([offsetText], "offset.md", { type: "text/markdown" })]),
			{ engine },
		);
		assert.equal(planRes.status, 200);
		const planBody = await planRes.json() as {
			draft: {
				draftId: string;
				documents: Array<{ sourceId: string; pages?: number; textPages?: number; physicalPages?: number }>;
				topics: Array<{ id: string; title: string; goal: string; material: Array<{ kind: "pages"; sourceId: string; fromPage: number; toPage: number }> }>;
			};
		};
		const pubDoc = planBody.draft.documents[0]!;
		assert.equal(pubDoc.pages, 2);
		assert.equal(pubDoc.textPages, 2);
		assert.equal(pubDoc.physicalPages, undefined, "public draft must not leak physicalPages");
		assert.match(seenPrompt, /page markers 3\u20135/);

		const stored = readTopicSplitDraft(planBody.draft.draftId)!;
		assert.equal(stored.documents[0]!.physicalPages, undefined, "marker-bearing MD/TXT must not set physicalPages");

		// Reject out-of-marker-bounds 1..2 and empty gap 4..4.
		for (const [fromPage, toPage] of [[1, 2], [4, 4]] as const) {
			const bad = await handleTopicSplitRefine(
				new Request("http://localhost/api/topic-split/refine", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						draftId: planBody.draft.draftId,
						subject: "Offset Study",
						topics: [{ id: "t1", title: "Bad", goal: "G", material: [{ kind: "pages", sourceId: pubDoc.sourceId, fromPage, toPage }] }],
						instruction: "refine",
					}),
				}),
				{ engine },
			);
			assert.equal(bad.status, 400);
		}

		// Refine succeeds with Page 3 and Page 5.
		const refineRes = await handleTopicSplitRefine(
			new Request("http://localhost/api/topic-split/refine", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					draftId: planBody.draft.draftId,
					subject: "Offset Study",
					topics: planBody.draft.topics,
					instruction: "keep both",
				}),
			}),
			{ engine },
		);
		assert.equal(refineRes.status, 200);

		// Commit succeeds with Page 3 and Page 5.
		const commitRes = await handleTopicSplitCommit(
			new Request("http://localhost/api/topic-split/commit", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					draftId: planBody.draft.draftId,
					subject: "Offset Study",
					topics: planBody.draft.topics,
				}),
			}),
			{ enqueueExtraction: () => Promise.resolve() },
		);
		assert.equal(commitRes.status, 200);
		const committed = await commitRes.json() as { chatIds: string[] };
		assert.match(fs.readFileSync(stores.chatStore.getChat(committed.chatIds[0]!)!.sourceDocuments![0]!.path, "utf-8"), /Chapter One/);
		assert.match(fs.readFileSync(stores.chatStore.getChat(committed.chatIds[1]!)!.sourceDocuments![0]!.path, "utf-8"), /Chapter Two/);

		// Legacy manifest without physicalPages (pages: 2, textPages: 2, markers 3 & 5) also refines & commits.
		const legacyDraftId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
		const legacyDir = path.join(topicSplitDraftsRoot(), legacyDraftId, "materials");
		fs.mkdirSync(legacyDir, { recursive: true });
		const legacyDocPath = path.join(legacyDir, "dsrc_1.md");
		fs.writeFileSync(legacyDocPath, offsetText, "utf-8");
		fs.writeFileSync(
			path.join(topicSplitDraftsRoot(), legacyDraftId, "draft.json"),
			JSON.stringify({
				draftId: legacyDraftId,
				status: "active",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
				expiresAt: "2099-01-01T00:00:00.000Z",
				documents: [{ sourceId: "dsrc_1", name: "offset.md", path: legacyDocPath, pages: 2, textPages: 2 }],
			}),
		);
		const legacyCommitRes = await handleTopicSplitCommit(
			new Request("http://localhost/api/topic-split/commit", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					draftId: legacyDraftId,
					subject: "Legacy Offset",
					topics: [{ id: "t1", title: "Page Three to Five", goal: "G", material: [{ kind: "pages", sourceId: "dsrc_1", fromPage: 3, toPage: 5 }] }],
				}),
			}),
			{ enqueueExtraction: () => Promise.resolve() },
		);
		assert.equal(legacyCommitRes.status, 200);
	});

	it("sweeps expired active drafts while preserving unexpired and committed drafts", async () => {
		const expired = await createTopicSplitDraft([new File(["old"], "old.txt", { type: "text/plain" })], { ttlMs: 1000, now: 1000 });
		const committed = await createTopicSplitDraft([new File(["keep"], "keep.txt", { type: "text/plain" })], { ttlMs: 1000, now: 1000 });
		const fresh = await createTopicSplitDraft([new File(["fresh"], "fresh.txt", { type: "text/plain" })], { ttlMs: 60_000, now: 1000 });
		assert.ok(expired.ok && committed.ok && fresh.ok);
		if (!expired.ok || !committed.ok || !fresh.ok) return;

		markTopicSplitDraftCommitted(committed.draft.draftId);
		const removed = await sweepExpiredTopicSplitDrafts(5000);
		assert.equal(removed, 1);
		assert.equal(readTopicSplitDraft(expired.draft.draftId), null);
		assert.equal(readTopicSplitDraft(committed.draft.draftId)?.status, "committed");
		assert.equal(readTopicSplitDraft(fresh.draft.draftId)?.status, "active");
	});
});

describe("topic-split route handlers", () => {
	it("returns 503 models_not_configured when strong slot is missing", async () => {
		const res = await handleTopicSplitPlan(planRequest([new File(["hello"], "notes.md", { type: "text/markdown" })]));
		assert.equal(res.status, 503);
		const body = await res.json() as { code?: string };
		assert.equal(body.code, "models_not_configured");
	});

	it("rejects Antigravity for both configured Strong and explicit planner selections", async () => {
		const nativeModel = { provider: "antigravity", id: "native-planner" };
		stores.settingsStore.writeSettings({
			version: CURRENT_SETTINGS_VERSION,
			models: { strong: { model: nativeModel } },
		});
		const plan = await handleTopicSplitPlan(planRequest([new File(["hello"], "notes.md", { type: "text/markdown" })]));
		assert.equal(plan.status, 503);
		assert.equal((await plan.json()).code, "model_unavailable");

		for (const model of [undefined, nativeModel]) {
			const refine = await handleTopicSplitRefine(new Request("http://localhost/api/topic-split/refine", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ draftId: "11111111-1111-4111-8111-111111111111", instruction: "Explain the outline", model }),
			}));
			assert.equal(refine.status, 503);
			const body = await refine.json();
			assert.equal(body.code, "model_unavailable");
			assert.match(body.error, /Antigravity models are unavailable for topic planning/);
		}
	});

	it("validates targetGroupId, returns draft without server paths, and forwards existing titles", async () => {
		const engineMissing = makeFauxEngine([]);
		const badGroup = await handleTopicSplitPlan(
			planRequest([new File(["hello"], "notes.md", { type: "text/markdown" })], { targetGroupId: "grp_missing" }),
			{ engine: engineMissing },
		);
		assert.equal(badGroup.status, 400);

		stores.chatOrganizationStore.write({
			version: 1,
			folders: [{ id: "grp_1", name: "Physics", parentId: null, createdAt: "2026-01-01T00:00:00.000Z" }],
			placements: { c1: { folderId: "grp_1", order: 0 }, c2: { folderId: "grp_1", order: 1, archivedAt: "2026-01-02T00:00:00.000Z" } },
		});
		stores.chatStore.createChatRecord({ id: "c1", title: "Kinematics", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", messages: [] });
		stores.chatStore.createChatRecord({ id: "c2", title: "Archived Topic", createdAt: "2026-01-01T00:00:01.000Z", updatedAt: "2026-01-01T00:00:01.000Z", messages: [] });

		let promptSeen = "";
		let capturedSourceId = "";
		const faux = createFauxCore({ provider: "faux-routes", models: [{ id: "route-model" }] });
		const model = faux.getModel("route-model")!;
		const engine: PiEngine = {
			model,
			streamFn: (m, context, options) => {
				const ctxText = JSON.stringify(context);
				promptSeen = ctxText;
				const match = /dynamics\.md \(`([^`]+)`\)/.exec(ctxText);
				if (match) capturedSourceId = match[1]!;
				faux.setResponses([
					fauxAssistantMessage([
						{
							type: "toolCall",
							id: "s1",
							name: SUBMIT_TOPIC_PLAN_TOOL,
							arguments: {
								subject: "Physics",
								topics: [
									{ id: "t1", title: "Dynamics", goal: "Forces and Newton laws", material: [{ kind: "lines", sourceId: capturedSourceId, fromLine: 1, toLine: 3 }] },
								],
							},
						},
					]),
				]);
				return faux.stream(m, context, options);
			},
		};

		const res = await handleTopicSplitPlan(
			planRequest([new File(["# Dynamics\n\nF = ma"], "dynamics.md", { type: "text/markdown" })], { targetGroupId: "grp_1" }),
			{ engine },
		);
		assert.equal(res.status, 200);
		const body = await res.json() as { draft: { draftId: string; documents: Array<Record<string, unknown>>; topics: unknown[] } };
		assert.equal(body.draft.topics.length, 1);
		assert.equal(body.draft.documents[0]!.path, undefined);
		assert.equal(body.draft.documents[0]!.notice, undefined);
		assert.equal(body.draft.documents[0]!.lines, 3);
		assert.equal(body.draft.documents[0]!.nonblankLines, 2);
		assert.match(promptSeen, /Kinematics/);
		assert.doesNotMatch(promptSeen, /Archived Topic/);
	});

	it("cleans up draft directory when planning fails", async () => {
		const engine = makeFauxEngine([fauxAssistantMessage("Not calling tool")]);
		const res = await handleTopicSplitPlan(
			planRequest([new File(["content"], "notes.md", { type: "text/markdown" })]),
			{ engine },
		);
		assert.equal(res.status, 500);
		const entries = fs.existsSync(topicSplitDraftsRoot()) ? fs.readdirSync(topicSplitDraftsRoot()) : [];
		assert.equal(entries.length, 0);
	});

	it("answers plan questions and applies only validated outline and style changes on a follow-up", async () => {
		const staged = await createTopicSplitDraft([new File(["Limits come before derivatives."], "notes.md")]);
		assert.ok(staged.ok);
		const { draftId, documents } = staged.draft;
		const topics = [{ id: "limits", title: "Limits", goal: "Understand limits", material: [{ kind: "whole", sourceId: documents[0]!.sourceId }] }];
		const submit = (id: string, args: ToolCall["arguments"]) => fauxAssistantMessage([
			{ type: "toolCall", id, name: SUBMIT_PLAN_CHAT_REPLY_TOOL, arguments: args },
		]);
		const turn = (instruction: string, history: { instruction: string; reply: string }[], engine: PiEngine) =>
			handleTopicSplitRefine(new Request("http://localhost/api/topic-split/refine", {
				method: "POST",
				body: JSON.stringify({ draftId, subject: "Calculus", topics, instruction,
					conversation: { history, styleId: "socratic", selectedTopicIds: ["limits"] } }),
			}), { engine });

		const question = "Why are limits first?";
		const reply = "Limits are prerequisites for derivatives.";
		const answer = await turn(question, [], makeFauxEngine([submit("answer", { reply })]));
		assert.equal(answer.status, 200);
		assert.deepEqual(await answer.json(), { reply });

		const nextTopics = [{ ...topics[0]!, title: "Limits from graphs" }];
		const seen: string[] = [];
		const edit = await turn("Reflect that prerequisite in the title and use Guided lesson.", [{ instruction: question, reply }], makeFauxEngine([
			submit("invalid-style", { reply: "Changed the style.", styleId: "unavailable-style" }),
			submit("invalid-plan", { reply: "Changed the lesson.", editScope: { subject: false, structure: false, topics: [{ id: "limits", fields: ["material"] }] }, plan: { subject: "Calculus", topics: [{
				...nextTopics[0], material: [{ kind: "whole", sourceId: "foreign-draft" }],
			}] } }),
			submit("undeclared-edit", { reply: "I clarified the title and applied Guided lesson.", styleId: "guided-lesson", editScope: { subject: false, structure: false, topics: [{ id: "limits", fields: ["title"] }] }, plan: { subject: "Unwanted subject", topics: [{ ...nextTopics[0], goal: "Unwanted goal" }] } }),
			submit("update", { reply: "I clarified the title and applied Guided lesson.", styleId: "guided-lesson", editScope: { subject: false, structure: false, topics: [{ id: "limits", fields: ["title"] }] }, plan: { subject: "Calculus", topics: nextTopics } }),
		], (context) => seen.push(context)));
		assert.equal(edit.status, 200);
		assert.deepEqual(await edit.json(), {
			reply: "I clarified the title and applied Guided lesson.",
			styleId: "guided-lesson",
			draft: { draftId, subject: "Calculus", topics: nextTopics, documents: [{ sourceId: documents[0]!.sourceId, name: "notes.md", lines: 1, nonblankLines: 1 }] },
		});
		assert.ok(seen[0]?.includes(question) && seen[0].includes(reply));
		assert.equal(seen.length, 4);
		assert.equal(readTopicSplitDraft(draftId)?.draftId, draftId);
	});

	it("refines an active draft, rejects foreign sourceIds and out-of-bounds ranges, and blocks committed drafts", async () => {
		const staged = await createTopicSplitDraft([new File(["# A\n\nB\nC"], "a.md", { type: "text/markdown" })]);
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const draftId = staged.draft.draftId;
		const srcId = staged.draft.documents[0]!.sourceId;

		const badSource = await handleTopicSplitRefine(
			new Request("http://localhost/api/topic-split/refine", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					draftId,
					subject: "S",
					instruction: "split",
					topics: [{ id: "t1", title: "T", goal: "G", material: [{ kind: "whole", sourceId: "other_draft_src" }] }],
				}),
			}),
			{ engine: makeFauxEngine([]) },
		);
		assert.equal(badSource.status, 400);

		const badRange = await handleTopicSplitRefine(
			new Request("http://localhost/api/topic-split/refine", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					draftId,
					subject: "S",
					instruction: "split",
					topics: [{ id: "t1", title: "T", goal: "G", material: [{ kind: "lines", sourceId: srcId, fromLine: 1, toLine: 99 }] }],
				}),
			}),
			{ engine: makeFauxEngine([]) },
		);
		assert.equal(badRange.status, 400);

		const refineOk = await handleTopicSplitRefine(
			new Request("http://localhost/api/topic-split/refine", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					draftId,
					subject: "S",
					instruction: "rename topic",
					topics: [{ id: "t1", title: "T", goal: "G", material: [{ kind: "lines", sourceId: srcId, fromLine: 1, toLine: 4 }] }],
				}),
			}),
			{
				engine: makeFauxEngine([
					fauxAssistantMessage([
						{
							type: "toolCall",
							id: "s1",
							name: SUBMIT_TOPIC_PLAN_TOOL,
							arguments: {
								subject: "S",
								topics: [{ id: "t1", title: "Renamed", goal: "G", material: [{ kind: "lines", sourceId: srcId, fromLine: 1, toLine: 4 }] }],
							},
						},
					]),
				]),
			},
		);
		assert.equal(refineOk.status, 200);
		const refinedBody = await refineOk.json() as { draft: { draftId: string; topics: Array<{ title: string }> } };
		assert.equal(refinedBody.draft.draftId, draftId);
		assert.equal(refinedBody.draft.topics[0]!.title, "Renamed");

		markTopicSplitDraftCommitted(draftId);
		const refineCommitted = await handleTopicSplitRefine(
			new Request("http://localhost/api/topic-split/refine", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					draftId,
					subject: "S",
					instruction: "again",
					topics: [{ id: "t1", title: "Renamed", goal: "G", material: [{ kind: "whole", sourceId: srcId }] }],
				}),
			}),
			{ engine: makeFauxEngine([]) },
		);
		assert.equal(refineCommitted.status, 409);

		const cancelCommitted = await handleTopicSplitCancel(draftId);
		assert.equal(cancelCommitted.status, 409);
	});

	it("returns 499 from measure when aborted", async () => {
		const controller = new AbortController();
		controller.abort();
		const form = new FormData();
		form.append("files", new File(["hello"], "a.md", { type: "text/markdown" }));
		const res = await handleTopicSplitMeasure(
			new Request("http://localhost/api/topic-split/measure", {
				method: "POST",
				body: form,
				signal: controller.signal,
			}),
		);
		assert.equal(res.status, 499);
	});

	it("re-checks commit (409) and abort (499) in refine even when the planner resolves cleanly", async () => {
		const staged = await createTopicSplitDraft([new File(["Line 1\nLine 2"], "race.md", { type: "text/markdown" })]);
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const draftId = staged.draft.draftId;
		const srcId = staged.draft.documents[0]!.sourceId;

		// Case 1: cancelled right as planner resolves -> must return 499, not 200.
		const abortController = new AbortController();
		const fauxAbort = createFauxCore({ provider: "faux-abort", models: [{ id: "m" }] });
		fauxAbort.setResponses([
			fauxAssistantMessage([
				{
					type: "toolCall",
					id: "s1",
					name: SUBMIT_TOPIC_PLAN_TOOL,
					arguments: {
						subject: "S",
						topics: [{ id: "t1", title: "After Abort", goal: "G", material: [{ kind: "whole", sourceId: srcId }] }],
					},
				},
			]),
		]);
		const refineAbortRes = await handleTopicSplitRefine(
			new Request("http://localhost/api/topic-split/refine", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				signal: abortController.signal,
				body: JSON.stringify({
					draftId,
					subject: "S",
					instruction: "rename",
					topics: [{ id: "t1", title: "Before", goal: "G", material: [{ kind: "whole", sourceId: srcId }] }],
				}),
			}),
			{
				engine: {
					model: fauxAbort.getModel("m")!,
					streamFn: (m, ctx, opts) => {
						assert.equal(hasActiveAdmittedWrites(), false);
						const stream = fauxAbort.stream(m, ctx, opts);
						queueMicrotask(() => abortController.abort());
						return stream;
					},
				},
			},
		);
		assert.equal(refineAbortRes.status, 499);

		// Case 2: committed right as planner resolves -> must return 409 commit_conflict, not 200.
		const { topicSplitCommitPath } = await import("../src/server/topic-split-drafts.ts");
		const fauxCommit = createFauxCore({ provider: "faux-commit", models: [{ id: "m" }] });
		fauxCommit.setResponses([
			fauxAssistantMessage([
				{
					type: "toolCall",
					id: "s1",
					name: SUBMIT_TOPIC_PLAN_TOOL,
					arguments: {
						subject: "S",
						topics: [{ id: "t1", title: "After Commit", goal: "G", material: [{ kind: "whole", sourceId: srcId }] }],
					},
				},
			]),
		]);
		const refineCommitRes = await handleTopicSplitRefine(
			new Request("http://localhost/api/topic-split/refine", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					draftId,
					subject: "S",
					instruction: "rename",
					topics: [{ id: "t1", title: "Before", goal: "G", material: [{ kind: "whole", sourceId: srcId }] }],
				}),
			}),
			{
				engine: {
					model: fauxCommit.getModel("m")!,
					streamFn: (m, ctx, opts) => {
						const stream = fauxCommit.stream(m, ctx, opts);
						fs.mkdirSync(path.dirname(topicSplitCommitPath(draftId)), { recursive: true });
						fs.writeFileSync(topicSplitCommitPath(draftId), JSON.stringify({ version: 1, draftId, chatIds: [] }));
						return stream;
					},
				},
			},
		);
		assert.equal(refineCommitRes.status, 409);
		assert.equal(((await refineCommitRes.json()) as { code?: string }).code, "commit_conflict");
	});

	it("aborts in-flight leases and defers directory removal until lease release", async () => {
		const staged = await createTopicSplitDraft([new File(["body"], "doc.md", { type: "text/markdown" })]);
		assert.ok(staged.ok);
		if (!staged.ok) return;
		const draftId = staged.draft.draftId;

		let leaseAborted = false;
		let releaseLease!: () => void;
		const started = new Promise<void>((resolve) => {
			void withDraftLease(draftId, undefined, async (_draft, signal) => {
				resolve();
				await new Promise<void>((done) => {
					releaseLease = done;
					signal.addEventListener("abort", () => {
						leaseAborted = true;
					}, { once: true });
				});
			});
		});

		await started;
		const cancelRes = await handleTopicSplitCancel(draftId);
		assert.equal(cancelRes.status, 200);
		const cancelBody = await cancelRes.json() as { ok: boolean; cancelled: boolean; deferred: boolean };
		assert.deepEqual(cancelBody, { ok: true, cancelled: true, deferred: true });
		assert.equal(leaseAborted, true);
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), draftId)), true);

		releaseLease();
		await new Promise((r) => setTimeout(r, 20));
		assert.equal(fs.existsSync(path.join(topicSplitDraftsRoot(), draftId)), false);

		const cancelAgain = cancelTopicSplitDraft(draftId);
		assert.deepEqual(cancelAgain, { ok: true, cancelled: false, deferred: false });
	});

	it("maps nested Gemini 429 RESOURCE_EXHAUSTED and malformed provider errors to concise English without leaking raw bodies", async () => {
		const nestedGeminiError = JSON.stringify({
			error: {
				code: 429,
				message: JSON.stringify({
					error: {
						code: 429,
						message: "You exceeded your current quota, please check your plan and billing details.",
						status: "RESOURCE_EXHAUSTED",
						details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure" }],
					},
				}),
				status: "RESOURCE_EXHAUSTED",
			},
		});

		const failingEngine = (message: string): PiEngine => {
			const faux = createFauxCore({ provider: "faux-routes", models: [{ id: "route-model" }] });
			const model = faux.getModel("route-model")!;
			return {
				model,
				streamFn: () => {
					throw new Error(message);
				},
			};
		};

		const origConsoleError = console.error;
		const logged: unknown[][] = [];
		console.error = (...args: unknown[]) => { logged.push(args); };
		try {
			// /plan with nested Gemini 429
			const planRes = await handleTopicSplitPlan(
				planRequest([new File(["# Topic\n\nBody"], "doc.md", { type: "text/markdown" })]),
				{ engine: failingEngine(nestedGeminiError) },
			);
			assert.equal(planRes.status, 429);
			const planBody = await planRes.json() as { error: string; code?: string };
			assert.equal(planBody.code, "quota_exceeded");
			assert.match(planBody.error, /quota|rate limit/i);
			assert.match(planBody.error, /retry/i);
			assert.match(planBody.error, /switch/i);
			assert.doesNotMatch(planBody.error, /[{}[\]]|RESOURCE_EXHAUSTED|googleapis/i);

			// /plan with malformed HTML/non-JSON provider error
			const htmlRes = await handleTopicSplitPlan(
				planRequest([new File(["# Topic\n\nBody"], "doc.md", { type: "text/markdown" })]),
				{ engine: failingEngine("<html><body>502 Bad Gateway</body></html>") },
			);
			assert.equal(htmlRes.status, 503);
			const htmlBody = await htmlRes.json() as { error: string };
			assert.doesNotMatch(htmlBody.error, /<html>|<body>/i);
			assert.match(htmlBody.error, /reach|retry/i);

			// /refine with nested Gemini 429
			const staged = await createTopicSplitDraft([new File(["# Topic\n\nBody"], "doc.md", { type: "text/markdown" })]);
			assert.ok(staged.ok);
			if (!staged.ok) return;
			const sourceId = staged.draft.documents[0]!.sourceId;
			const refineRes = await handleTopicSplitRefine(
				new Request("http://localhost/api/topic-split/refine", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						draftId: staged.draft.draftId,
						subject: "Math",
						instruction: "Split into two",
						topics: [{ id: "t1", title: "One", goal: "Learn", material: [{ kind: "whole", sourceId }] }],
					}),
				}),
				{ engine: failingEngine(nestedGeminiError) },
			);
			assert.equal(refineRes.status, 429);
			const refineBody = await refineRes.json() as { error: string; code?: string };
			assert.equal(refineBody.code, "quota_exceeded");
			assert.doesNotMatch(refineBody.error, /[{}[\]]|RESOURCE_EXHAUSTED|googleapis/i);

			// Server-side technical logs captured
			assert.ok(logged.length >= 3, "technical error details must be logged server-side");

			// Normal user input validation preserved unchanged
			const noFileRes = await handleTopicSplitPlan(planRequest([]), { engine: makeFauxEngine([]) });
			assert.equal(noFileRes.status, 400);
			assert.deepEqual(await noFileRes.json(), { error: "Attach at least one document." });
		} finally {
			console.error = origConsoleError;
		}
	});

	it("never logs raw provider JSON/HTML bodies, secrets, or learner text when sanitizeDiagnostic returns undefined", async () => {
		const secretCanary = "SYNTH_SECRET_CANARY_9f8e7d6c5b4a";
		const learnerCanary = "LEARNER_ESSAY_CANARY_private_notes_42";

		const nestedJsonSecret = JSON.stringify({
			error: {
				code: 429,
				status: "RESOURCE_EXHAUSTED",
				message: JSON.stringify({
					error: {
						code: 429,
						status: "RESOURCE_EXHAUSTED",
						message: `Quota hit while processing ${learnerCanary} key=${secretCanary}`,
						details: [{ token: secretCanary, echoed: learnerCanary }],
					},
				}),
			},
		});

		const rawHtmlSecret = `<!doctype html><html><body><h1>502 Bad Gateway</h1><p>${learnerCanary} ${secretCanary}</p></body></html>`;
		const statusThenJsonSecret = `429 {"error":{"code":"rate_limit_exceeded","message":"${learnerCanary} ${secretCanary}"}}`;
		const prefixThenHtmlSecret = `502 Bad Gateway <html><body>${learnerCanary} ${secretCanary}</body></html>`;

		const failingEngine = (message: string): PiEngine => {
			const faux = createFauxCore({ provider: "faux-routes", models: [{ id: "route-model" }] });
			const model = faux.getModel("route-model")!;
			return {
				model,
				streamFn: () => {
					throw new Error(message);
				},
			};
		};

		const origConsoleError = console.error;
		const logged: unknown[][] = [];
		console.error = (...args: unknown[]) => { logged.push(args); };
		try {
			for (const [raw, expectedStatus, expectedCode, expectNoDetail] of [
				[nestedJsonSecret, 429, "quota_exceeded", true],
				[rawHtmlSecret, 503, "provider_unreachable", true],
				[statusThenJsonSecret, 429, "rate_limited", true],
				[prefixThenHtmlSecret, 503, "provider_unreachable", false],
			] as const) {
				logged.length = 0;
				const res = await handleTopicSplitPlan(
					planRequest([new File([learnerCanary], "doc.md", { type: "text/markdown" })]),
					{ engine: failingEngine(raw) },
				);
				assert.equal(res.status, expectedStatus);
				const body = await res.json() as { error: string; code?: string };
				assert.equal(body.code, expectedCode);
				const bodyText = JSON.stringify(body);
				const logText = JSON.stringify(logged);
				assert.equal(bodyText.includes(secretCanary), false, "UI response must not leak secret");
				assert.equal(bodyText.includes(learnerCanary), false, "UI response must not leak learner text");
				assert.equal(logText.includes(secretCanary), false, "server log must not leak secret");
				assert.equal(logText.includes(learnerCanary), false, "server log must not leak learner text");
				assert.equal(logged.length, 1);
				const logMeta = logged[0]![1] as Record<string, unknown>;
				assert.equal(logMeta.status, expectedStatus);
				assert.equal(logMeta.code, expectedCode);
				if (expectNoDetail) {
					assert.equal("detail" in logMeta, false, "detail must be omitted when sanitizeDiagnostic returns undefined");
				} else {
					assert.equal(logMeta.detail, "502 Bad Gateway");
				}
			}

			// Also verify /refine with nested JSON secret omits raw detail
			const staged = await createTopicSplitDraft([new File([learnerCanary], "doc.md", { type: "text/markdown" })]);
			assert.ok(staged.ok);
			if (!staged.ok) return;
			logged.length = 0;
			const refineRes = await handleTopicSplitRefine(
				new Request("http://localhost/api/topic-split/refine", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						draftId: staged.draft.draftId,
						subject: "Math",
						instruction: "Split",
						topics: [{ id: "t1", title: "One", goal: "Learn", material: [{ kind: "whole", sourceId: staged.draft.documents[0]!.sourceId }] }],
					}),
				}),
				{ engine: failingEngine(nestedJsonSecret) },
			);
			assert.equal(refineRes.status, 429);
			const refineBody = await refineRes.json() as { error: string; code?: string };
			assert.equal(refineBody.code, "quota_exceeded");
			assert.equal(JSON.stringify(refineBody).includes(secretCanary), false);
			assert.equal(JSON.stringify(refineBody).includes(learnerCanary), false);
			assert.equal(JSON.stringify(logged).includes(secretCanary), false);
			assert.equal(JSON.stringify(logged).includes(learnerCanary), false);
			const refineLogMeta = logged[0]![1] as Record<string, unknown>;
			assert.equal(refineLogMeta.upstreamStatus, 429);
			assert.equal("detail" in refineLogMeta, false);
		} finally {
			console.error = origConsoleError;
		}
	});

	it("returns 503 model_unavailable through the real route seam when configured strong model cannot be built", async () => {
		const prevKey = process.env.OPENAI_API_KEY;
		const prevIgnore = process.env.LH_IGNORE_ENV_KEYS;
		delete process.env.LH_IGNORE_ENV_KEYS;
		process.env.OPENAI_API_KEY = "sk-synthetic-test-key-000000000000";
		try {
			stores.settingsStore.writeSettings({
				version: CURRENT_SETTINGS_VERSION,
				models: {
					strong: { model: { provider: "openai", id: "nonexistent-topic-split-model-xyz" } },
				},
			});

			const planRes = await handleTopicSplitPlan(
				planRequest([new File(["# Notes\n\nBody"], "notes.md", { type: "text/markdown" })]),
			);
			assert.equal(planRes.status, 503);
			const planBody = await planRes.json() as { error: string; code?: string };
			assert.equal(planBody.code, "model_unavailable");
			assert.match(planBody.error, /unavailable/i);

			const staged = await createTopicSplitDraft([new File(["# Notes\n\nBody"], "notes.md", { type: "text/markdown" })]);
			assert.ok(staged.ok);
			if (!staged.ok) return;
			const refineRes = await handleTopicSplitRefine(
				new Request("http://localhost/api/topic-split/refine", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						draftId: staged.draft.draftId,
						subject: "Notes",
						instruction: "Split",
						topics: [{ id: "t1", title: "One", goal: "Learn", material: [{ kind: "whole", sourceId: staged.draft.documents[0]!.sourceId }] }],
					}),
				}),
			);
			assert.equal(refineRes.status, 503);
			const refineBody = await refineRes.json() as { error: string; code?: string };
			assert.equal(refineBody.code, "model_unavailable");
			assert.match(refineBody.error, /unavailable/i);
		} finally {
			if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
			else process.env.OPENAI_API_KEY = prevKey;
			if (prevIgnore === undefined) delete process.env.LH_IGNORE_ENV_KEYS;
			else process.env.LH_IGNORE_ENV_KEYS = prevIgnore;
		}
	});
});

function courseRequest(body: object | FormData): Request {
	return new Request("http://localhost/api/courses", {
		method: "POST",
		...(body instanceof FormData ? { body } : {
			headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
		}),
	});
}

it("creates a course with materials only after validating the upload and keeps retries idempotent", async () => {
	const creation = { action: "create", requestId: "33333333-3333-4333-8333-333333333333", name: "Study skills", instructor: "Ada" };
	const id = `course_${creation.requestId}`;
	const stored = () => stores.organizationV2Store.read().folders.filter((folder) => folder.id === id);
	function upload(syllabusName: string) {
		const form = new FormData();
		form.set("creation", JSON.stringify(creation));
		form.append("files", new File(["# Taking notes"], "notes.md"));
		form.append("files", new File(["# Study skills syllabus"], syllabusName));
		return courseRequest(form);
	}

	const invalid = await handleCourseAction(upload("syllabus.csv"));
	assert.equal(invalid.status, 400);
	assert.deepEqual(stored(), []);

	const [first, duplicate] = await Promise.all([
		handleCourseAction(upload("syllabus.md")),
		handleCourseAction(upload("syllabus.md")),
	]);
	assert.equal(first.status, 200);
	assert.equal(duplicate.status, 200);
	assert.deepEqual(await first.json(), { id });
	assert.deepEqual(await duplicate.json(), { id });
	const folders = stored();
	assert.equal(folders.length, 1);
	const course = folders[0]?.course;
	assert.equal(course?.instructor, "Ada");
	assert.deepEqual(course?.sources.map(({ name }) => name), ["notes.md", "syllabus.md"]);

	const pdfs = new FormData();
	pdfs.set("courseId", id);
	const page = { runs: [{ text: "Course materials", x: 72, y: 700 }] };
	const firstPdf = new File([tinyPdf([page])], "readings.pdf");
	const secondPdf = new File([tinyPdf([page, { runs: [] }])], "readings.pdf");
	const extracted = await readNotesFile(firstPdf);
	assert.equal(extracted.kind, "notes");
	const legacySourceId = `course_src_${createHash("sha256").update(firstPdf.name).update("\0").update(extracted.text).digest("hex")}`;
	const organization = stores.organizationV2Store.read();
	const savedCourse = organization.folders.find((folder) => folder.id === id)?.course;
	assert.ok(savedCourse);
	savedCourse.sources.push({ sourceId: legacySourceId, name: firstPdf.name });
	fs.writeFileSync(materialPathFor(legacySourceId), extracted.text);
	stores.organizationV2Store.write(organization);
	pdfs.append("files", firstPdf);
	pdfs.append("files", secondPdf);
	assert.equal((await handleCourseAction(courseRequest(pdfs))).status, 200);
	const after = stored()[0]?.course;
	const readings = after?.sources.filter((source) => source.name === firstPdf.name);
	assert.deepEqual(readings?.map((source) => source.physicalPages), [1, 2]);
	assert.equal(readings?.[0]?.sourceId, legacySourceId);
	assert.notEqual(readings?.[1]?.sourceId, legacySourceId);
});

it("creates empty courses, moves existing chats, and restores course state with its contents", async () => {
	const create = { action: "create", requestId: "11111111-1111-4111-8111-111111111111", name: "Analysis", icon: "emoji:1f9ed", academicYear: "2026–2027", instructor: "Ada", description: "Limits and derivatives", examFormat: "Written and oral" };
	const response = await handleCourseAction(courseRequest(create));
	assert.equal(response.status, 200);
	const { id } = await response.json() as { id: string };
	assert.equal((await handleCourseAction(courseRequest(create))).status, 200);
	assert.equal(stores.organizationV2Store.read().folders.length, 1);
	const saved = () => stores.organizationV2Store.read().folders.find((folder) => folder.id === id);
	assert.deepEqual(saved()?.course?.lessons, []);
	assert.equal(saved()?.course?.icon, "emoji:1f9ed");
	assert.equal(saved()?.course?.academicYear, "2026–2027");
	assert.equal(saved()?.course?.instructor, "Ada");
	assert.equal(saved()?.course?.description, "Limits and derivatives");

	const manual = await handleCourseAction(courseRequest({
		action: "add-lesson", courseId: id, requestId: "22222222-2222-4222-8222-222222222222",
		title: "Product rule", goal: "Differentiate a product",
	}));
	assert.equal(manual.status, 200);
	const { chatId } = await manual.json() as { chatId: string };
	const chat = stores.chatStore.createChat("Review derivatives");
	const messages = [{ id: "course-history-message", role: "user" as const, content: "Review derivatives", timestamp: 10 }];
	stores.chatStore.saveMessages(chat.id, messages);
	assert.equal((await handleCourseAction(courseRequest({ action: "move-chat", courseId: id, chatId: chat.id }))).status, 200);
	renameSession(chat.id, "Review product derivatives");
	assert.equal(getChatBoot(chat.id)?.title, "Review product derivatives");
	assert.equal(getChat(chat.id)?.title, "Review product derivatives");
	assert.equal(listChats().find((summary) => summary.id === chat.id)?.title, "Review product derivatives");
	assert.equal((await handleCourseAction(courseRequest({ action: "instructions", courseId: id, instructions: "Use short examples.", icon: "lucide:Microscope", instructor: "" }))).status, 200);
	const upload = new FormData();
	upload.set("courseId", id);
	upload.append("files", new File(["# Derivatives"], "notes.md"));
	assert.equal((await handleCourseAction(courseRequest(upload))).status, 200);
	assert.equal(saved()?.course?.sources.length, 1);

	directoryService.change({ action: "archive", kind: "folder", id });
	assert.deepEqual(directoryService.readArchived().items.map((item) => item.id).sort(), [chatId, chat.id].sort());
	directoryService.change({ action: "restore", kind: "folder", id });
	assert.deepEqual(saved()?.course?.lessons.map((lesson) => lesson.chatId), [chatId, chat.id]);
	assert.equal(saved()?.course?.instructions, "Use short examples.");
	assert.equal(saved()?.course?.icon, "lucide:Microscope");
	assert.equal(saved()?.course?.instructor, undefined);
	assert.equal(saved()?.course?.academicYear, "2026–2027");
	assert.equal(saved()?.course?.sources.length, 1);
	assert.equal(saved()?.course?.examFormat, "Written and oral");
	const source = saved()?.course?.sources[0];
	assert.ok(source);
	const organization = stores.organizationV2Store.read();
	const legacyCourse = organization.folders.find((folder) => folder.id === id)?.course;
	assert.ok(legacyCourse);
	legacyCourse.syllabusSourceId = source.sourceId;
	legacyCourse.lessons[0]!.materialEdited = true;
	stores.organizationV2Store.write(organization);
	assert.equal((await handleCourseAction(courseRequest({
		action: "remove-source", courseId: id, sourceId: source.sourceId, affectedChatIds: [],
	}))).status, 200);
	assert.deepEqual(saved()?.course?.sources, []);

	assert.equal((await handleCourseAction(courseRequest({ action: "remove-chat", courseId: id, chatId: chat.id }))).status, 200);
	assert.equal(getChatBoot(chat.id)?.title, "Review product derivatives");
	assert.deepEqual(stores.chatStore.getChat(chat.id)?.messages, messages);
	assert.equal(stores.organizationV2Store.read().placements[chatKey(chat.id)]?.folderId, null);
	assert.deepEqual(saved()?.course?.lessons.map((lesson) => lesson.chatId), [chatId]);
});

it("reads legacy groups without converting them into courses", async () => {
	const stamp = "2026-01-01T00:00:00.000Z";
	const group = { id: "folder_grp_existing", name: "Analysis", parentId: "folder_parent", createdAt: stamp, order: 4 };
	const mixed = { ...group, id: "folder_grp_mixed" };
	for (const [id, groupId] of [["chat_a", group.id], ["chat_b", group.id], ["chat_c", mixed.id]]) {
		stores.chatStore.createChatRecord({ id: id!, title: id!, createdAt: stamp, updatedAt: stamp, messages: [], studyGroup: { groupId: groupId! } });
	}
	const ordinary = stores.chatStore.createChat("An ordinary chat");
	const placements = {
		[chatKey("chat_a")]: { folderId: group.id, order: 2 },
		[chatKey("chat_b")]: { folderId: group.id, order: 1 },
		[chatKey("chat_c")]: { folderId: mixed.id },
		[chatKey(ordinary.id)]: { folderId: mixed.id },
	};
	stores.organizationV2Store.write({
		version: 2, folders: [{ ...group, id: "folder_parent", parentId: null }, group, mixed], placements,
	});
	const original = stores.organizationV2Store.read();
	assert.deepEqual(directoryService.read().organization, original);
	assert.deepEqual(stores.organizationV2Store.read(), original);
});

it("uses the outline curator to propose edits and applies them only on confirmation", async () => {
	const created = await handleCourseAction(courseRequest({
		action: "create", requestId: "33333333-3333-4333-8333-333333333333", name: "Analysis",
	}));
	assert.equal(created.status, 200);
	const { id } = await created.json() as { id: string };
	const lesson = stores.chatStore.createChat("Limits");
	await handleCourseAction(courseRequest({ action: "move-chat", courseId: id, chatId: lesson.id }));
	const messages = [{ id: "started-limits", role: "user" as const, content: "Explain limits.", timestamp: 10 }];
	stores.chatStore.saveMessages(lesson.id, messages);
	const send = (instruction: string, args: ToolCall["arguments"]) => handleCourseAction(courseRequest({
		action: "revise-outline", courseId: id, instruction, conversation: { history: [], selectedTopicIds: [] },
	}), { engine: makeFauxEngine([fauxAssistantMessage([
		{ type: "toolCall", id: "outline", name: SUBMIT_PLAN_CHAT_REPLY_TOOL, arguments: args },
	])]) });
	const stale = await handleCourseAction(courseRequest({
		action: "revise-outline", courseId: id, instruction: "Explain the outline",
		conversation: { history: [], selectedTopicIds: [] },
	}), {
		engine: makeFauxEngine([fauxAssistantMessage([
			{ type: "toolCall", id: "outline", name: SUBMIT_PLAN_CHAT_REPLY_TOOL, arguments: { reply: "Limits establish continuity." } },
		])], () => {
			assert.equal(hasActiveAdmittedWrites(), false);
			bumpDatasetGeneration();
		}),
	});
	assert.equal(stale.status, 409);
	const question = await send("Why start with limits?", { reply: "Limits establish continuity." });
	assert.equal(question.status, 200);
	assert.equal((await question.json()).topics, undefined);
	const proposedTopics = [
		{ id: lesson.id, title: "One-sided limits", goal: "", material: [] },
		...Array.from({ length: 20 }, (_, index) => ({ id: `new-${index}`, title: `Lesson ${index + 2}`, goal: "", material: [] })),
	];
	const proposal = await send("Rename the first lesson and add 20 lessons", {
		reply: "The draft now starts with One-sided limits and has 20 additional lessons.",
		plan: { subject: "Analysis", topics: proposedTopics },
		editScope: { subject: false, structure: true, topics: [{ id: lesson.id, fields: ["title"] }] },
	});
	assert.equal(proposal.status, 200);
	const draft = await proposal.json() as { topics: unknown[]; base: string };
	assert.deepEqual(draft.topics, proposedTopics);
	assert.match(fs.readFileSync(path.join(PATHS.data, "topic-planner-usage.jsonl"), "utf8"), /"operation":"course-outline"/);
	const removalWithoutConfirmation = await handleCourseAction(courseRequest({
		action: "apply-outline", courseId: id, requestId: randomUUID(), base: draft.base,
		topics: proposedTopics.slice(1), removed: [],
	}));
	assert.equal(removalWithoutConfirmation.status, 400);
	assert.deepEqual(stores.chatStore.getChat(lesson.id)?.messages, messages);
	const title = () => directoryService.read().items.find((item) => item.id === lesson.id)?.title;
	assert.equal(title(), "Limits");
	const confirmation = await handleCourseAction(courseRequest({
		action: "apply-outline", courseId: id, requestId: "44444444-4444-4444-8444-444444444444",
		base: draft.base, topics: draft.topics, removed: [],
	}));
	assert.equal(confirmation.status, 200);
	assert.equal(title(), "One-sided limits");
	assert.equal(getChatBoot(lesson.id)?.title, "One-sided limits");
	directoryService.change({ action: "move", kind: "chat", id: lesson.id, parentId: null });
	assert.equal(getChat(lesson.id)?.title, "One-sided limits");
});
