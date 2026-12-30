/**
 * Topic split v3 (T-3b): durable accepted dormant start, resilient resume across
 * interruptions before the first turn, concurrency race proof, mode/style handling,
 * v2 mode-less assessed compatibility, transcript cut seed preservation, and
 * startup/restore recovery wiring.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import {
	createAssistantMessageEventStream,
	createFauxCore,
	fauxAssistantMessage,
	fauxToolCall,
	type AssistantMessage,
	type ToolCall,
} from "@earendil-works/pi-ai";
import type { ProbeAssessment } from "../src/core/contracts/probe.ts";
import type { ChatRecord } from "../src/core/contracts.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

assert.equal(process.env.NODE_ENV, "test", "Run with NODE_ENV=test; these tests must not invoke real providers.");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-topic-split-t3b-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error("CLOSED: unexpected network request"); };

const { PATHS } = await import("../config.ts");
const { createProberAgent, createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
import type { AgentBuildOptions, TeachingAgent } from "../src/agent/teacher-agent.ts";
const { branchCut, ChatCutError, rewindCut } = await import("../src/core/chat-cut.ts");
const { nativeInputCause, newHandoffMessage, newUserMessage, topicSeedMarker } = await import("../src/core/native-messages.ts");
const { setRestoreBlocked } = await import("../src/core/restore-gate.ts");
const { FROM_ZERO_ASSESSMENT, pendingSeedTurn, SEED_PROBE_DONE_MODEL } = await import("../src/core/topic-split.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { listJobs } = await import("../src/server/jobs.ts");
const { topicSeedMessages, recoverTopicSplits } = await import("../src/server/topic-split.ts");
const { commitTopicSplit, readTopicSplitCommit, recoverTopicSplitCommits } = await import("../src/server/topic-split-commit.ts");
const { archivedTopicSplitCommitPath, createTopicSplitDraft, topicSplitCommitPath } = await import("../src/server/topic-split-drafts.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { settingsStore } = await import("../src/store/settings.ts");
const { SessionModel } = await import("../components/session-core.ts");
const { SyncEngine } = await import("../src/server/sync/engine.ts");
const { writeFileAtomicSync } = await import("../src/store/atomic-write.ts");

after(() => {
	setRestoreBlocked(false);
	globalThis.fetch = originalFetch;
	fs.rmSync(scratch, { recursive: true, force: true });
});

settingsStore.writeSettings({
	version: 1,
	models: { strong: { model: { provider: "openai", id: "gpt-4o" }, thinkingLevel: "low" } },
	graph: { enabled: true },
});
process.env.OPENAI_API_KEY = "sk-test-offline";

let seq = 0;
const nextId = (prefix: string) => `${prefix}_${++seq}`;
const v2Assessment: ProbeAssessment = {
	strands: [{ strand: "Algebra", assessment: "Solid on linear equations, shaky on quadratics." }],
	summary: "Ready for limits.",
};

function makeDoc(name = "limits.pdf") {
	const file = path.join(PATHS.materials, `${nextId("mat")}.md`);
	fs.mkdirSync(PATHS.materials, { recursive: true });
	fs.writeFileSync(file, "--- Page 1 ---\nLimits intro\n\n--- Page 2 ---\nEpsilon-delta");
	return { sourceId: nextId("src"), name, path: file };
}

function dormantChat(opts?: { assessment?: ProbeAssessment; styleId?: string; withDoc?: boolean }): ChatRecord {
	const id = nextId("chat_dormant");
	const doc = opts?.withDoc !== false ? makeDoc() : undefined;
	const { record } = chatStore.createChatRecord({
		id,
		title: "Limits",
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
		messages: [],
		...(doc ? { sourceDocuments: [doc] } : {}),
		...(opts?.styleId ? { teachingStyle: { id: opts.styleId, name: opts.styleId } } : {}),
		pendingStart: {
			topicTitle: "Limits",
			goal: "Understand epsilon-delta.",
			...(opts?.assessment ? { assessment: opts.assessment } : {}),
		},
	});
	return record;
}

function post(chatId: string, input: unknown): Request {
	return new Request("http://test/api/chat", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ chatId, input }),
	});
}

function scripted(responses: Array<() => AssistantMessage>) {
	const faux = createFauxCore({});
	faux.setResponses(responses);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

async function runStart(
	chatId: string,
	input: unknown,
	events: Array<{ teaching: boolean; opts: AgentBuildOptions }>,
	responses: Array<() => AssistantMessage>,
): Promise<Response> {
	const engine = scripted(responses);
	const res = await handleChatRequest(post(chatId, input), (opts: AgentBuildOptions & { teaching: boolean }): TeachingAgent => {
		events.push({ teaching: opts.teaching, opts });
		return opts.teaching
			? createTeacherAgent(undefined, { ...opts, engine })
			: createProberAgent({ chatId, chatStore, jobStore, spawn: () => {}, deliver: () => {} }, { ...opts, engine });
	});
	if (res.status === 200) {
		const handle = runningTurn(chatId);
		if (handle) await new Response(handle.subscribe()).text();
	}
	return res;
}

describe("start-lesson modes and styles", () => {
	it("mode probe seeds a single neutral topic-seed marker and launches the Prober", async () => {
		const chat = dormantChat();
		const events: Array<{ teaching: boolean; opts: AgentBuildOptions }> = [];
		const res = await runStart(chat.id, { type: "start-lesson", mode: "probe" }, events, [
			() => fauxAssistantMessage("Let us check what you know about limits."),
		]);
		assert.equal(res.status, 200);
		assert.equal(events.length, 1);
		assert.equal(events[0]!.teaching, false);
		assert.equal(events[0]!.opts.sourceDocuments?.length, 1);
		const saved = chatStore.getChat(chat.id)!;
		assert.equal(saved.pendingStart, undefined);
		assert.equal(saved.messages[0]!.role, "custom");
		assert.equal((saved.messages[0] as { customType?: string }).customType, "topic-seed");
		assert.equal(nativeInputCause(saved.messages[0]!, []), "neutral");
		assert.equal(saved.messages.length, 2, "one seed message plus the prober reply");
	});

	it("v3 mode-less unassessed chat defaults to probe", async () => {
		const chat = dormantChat();
		const events: Array<{ teaching: boolean; opts: AgentBuildOptions }> = [];
		const res = await runStart(chat.id, { type: "start-lesson" }, events, [
			() => fauxAssistantMessage("Probe starting."),
		]);
		assert.equal(res.status, 200);
		assert.equal(events[0]!.teaching, false);
		assert.equal(chatStore.getChat(chat.id)!.messages.length, 2);
	});

	it("mode from-zero uses fixed Foundations strand and starts Teacher, even on v2 assessed chats", async () => {
		const chat = dormantChat({ assessment: v2Assessment });
		const events: Array<{ teaching: boolean; opts: AgentBuildOptions }> = [];
		const res = await runStart(chat.id, { type: "start-lesson", mode: "from-zero" }, events, [
			() => fauxAssistantMessage("Starting from the very basics."),
		]);
		assert.equal(res.status, 200);
		assert.equal(events.length, 1);
		assert.equal(events[0]!.teaching, true);
		const saved = chatStore.getChat(chat.id)!;
		assert.deepEqual(saved.messages.map((m) => m.role === "custom" ? m.customType : m.role), [
			"topic-seed", "assistant", "toolResult", "probe-handoff", "assistant",
		]);
		const probeCall = (saved.messages[1] as AssistantMessage).content[0] as ToolCall;
		assert.equal(probeCall.name, "probe_done");
		assert.deepEqual(probeCall.arguments, { assessment: FROM_ZERO_ASSESSMENT });
	});

	it("v2 mode-less assessed chat preserves historical assessment and starts Teacher", async () => {
		const chat = dormantChat({ assessment: v2Assessment });
		const events: Array<{ teaching: boolean; opts: AgentBuildOptions }> = [];
		const res = await runStart(chat.id, { type: "start-lesson" }, events, [
			() => fauxAssistantMessage("Picking up from your Algebra foundation."),
		]);
		assert.equal(res.status, 200);
		assert.equal(events[0]!.teaching, true);
		const probeCall = (chatStore.getChat(chat.id)!.messages[1] as AssistantMessage).content[0] as ToolCall;
		assert.deepEqual(probeCall.arguments, { assessment: v2Assessment });
	});

	it("validates styleId before mutating the record and persists valid styleId with seed", async () => {
		const chat = dormantChat();
		const bad = await handleChatRequest(post(chat.id, { type: "start-lesson", mode: "probe", styleId: "does-not-exist" }));
		assert.equal(bad.status, 400);
		assert.deepEqual(chatStore.getChat(chat.id)!.messages, []);
		assert.ok(chatStore.getChat(chat.id)!.pendingStart);

		const events: Array<{ teaching: boolean; opts: AgentBuildOptions }> = [];
		const ok = await runStart(chat.id, { type: "start-lesson", mode: "from-zero", styleId: "productive-failure" }, events, [
			() => fauxAssistantMessage("Productive failure problem coming up."),
		]);
		assert.equal(ok.status, 200);
		assert.equal(chatStore.getChat(chat.id)!.teachingStyle?.id, "productive-failure");
		assert.equal(settingsStore.readSettings()?.teaching?.lastStyleId, "productive-failure");
	});
});

describe("durable resume across interruptions before first turn", () => {
	it("resumes an interrupted probe start without duplicating the seed or auto-waking", async () => {
		const chat = dormantChat({ styleId: "guided-lesson" });
		chatStore.seedPendingChat(chat.id, [topicSeedMarker(chat.id, chat.pendingStart!)], {
			teachingStyle: { id: "guided-lesson", name: "Guided lesson" },
		});
		assert.equal(pendingSeedTurn(chat.id, chatStore.getChat(chat.id)!.messages), "probe");

		// Neutral marker never auto-wakes from listJobs.
		listJobs(chat.id);
		assert.equal(runningTurn(chat.id), undefined);

		// Mode mismatch on resume refuses cleanly without altering the seed.
		const mismatch = await handleChatRequest(post(chat.id, { type: "start-lesson", mode: "from-zero" }));
		assert.equal(mismatch.status, 409);
		assert.equal(((await mismatch.json()) as { code: string }).code, "already-started");
		assert.equal(chatStore.getChat(chat.id)!.messages.length, 1);

		const events: Array<{ teaching: boolean; opts: AgentBuildOptions }> = [];
		const resumed = await runStart(chat.id, { type: "start-lesson", mode: "probe" }, events, [
			() => fauxAssistantMessage("Resumed probe."),
		]);
		assert.equal(resumed.status, 200);
		assert.equal(events[0]!.teaching, false);
		const saved = chatStore.getChat(chat.id)!;
		assert.equal(saved.teachingStyle?.id, "guided-lesson");
		assert.equal(saved.messages.length, 2, "seed was not duplicated");
	});

	it("resumes an interrupted teacher start before write-ahead with exactly one probe-handoff", async () => {
		const chat = dormantChat();
		chatStore.seedPendingChat(chat.id, topicSeedMessages(chat.id, { ...chat.pendingStart!, assessment: FROM_ZERO_ASSESSMENT }));
		assert.equal(pendingSeedTurn(chat.id, chatStore.getChat(chat.id)!.messages), "teacher");

		const events: Array<{ teaching: boolean; opts: AgentBuildOptions }> = [];
		const resumed = await runStart(chat.id, { type: "start-lesson" }, events, [
			() => fauxAssistantMessage("Resumed teacher."),
		]);
		assert.equal(resumed.status, 200);
		assert.equal(events[0]!.teaching, true);
		assert.deepEqual(chatStore.getChat(chat.id)!.messages.map((m) => m.role === "custom" ? m.customType : m.role), [
			"topic-seed", "assistant", "toolResult", "probe-handoff", "assistant",
		]);
	});

	it("resumes an interrupted teacher start after write-ahead without duplicating probe-handoff", async () => {
		const chat = dormantChat();
		const seed = topicSeedMessages(chat.id, { ...chat.pendingStart!, assessment: FROM_ZERO_ASSESSMENT });
		chatStore.seedPendingChat(chat.id, [...seed, newHandoffMessage(chat.id)]);
		assert.equal(pendingSeedTurn(chat.id, chatStore.getChat(chat.id)!.messages), "teacher");

		const mismatch = await handleChatRequest(post(chat.id, { type: "start-lesson", mode: "probe" }));
		assert.equal(mismatch.status, 409);

		const events: Array<{ teaching: boolean; opts: AgentBuildOptions }> = [];
		const resumed = await runStart(chat.id, { type: "start-lesson" }, events, [
			() => fauxAssistantMessage("Resumed after handoff."),
		]);
		assert.equal(resumed.status, 200);
		assert.equal(events[0]!.teaching, true);
		assert.deepEqual(chatStore.getChat(chat.id)!.messages.map((m) => m.role === "custom" ? m.customType : m.role), [
			"topic-seed", "assistant", "toolResult", "probe-handoff", "assistant",
		]);
	});
});

describe("concurrency race proof", () => {
	it("two simultaneous start-lesson requests produce one seed and one turn", async () => {
		const chat = dormantChat();
		let builds = 0;
		let releaseFirst: () => void = () => {};
		const firstStarted = new Promise<void>((resolve) => { releaseFirst = resolve; });
		let unblockStream: () => void = () => {};
		const holdStream = new Promise<void>((resolve) => { unblockStream = resolve; });

		const makeAgent = (opts: AgentBuildOptions & { teaching: boolean }): TeachingAgent => {
			builds++;
			releaseFirst();
			const engine = scripted([
				() => {
					return fauxAssistantMessage("Winner reply.");
				},
			]);
			const originalStream = engine.streamFn;
			return createProberAgent(
				{ chatId: chat.id, chatStore, jobStore, spawn: () => {}, deliver: () => {} },
				{
					...opts,
					engine: {
						...engine,
						streamFn: (...args) => {
							const out = createAssistantMessageEventStream();
							void holdStream.then(async () => {
								const inner = originalStream(...args);
								for await (const event of inner) out.push(event);
								out.end();
							});
							return out;
						},
					},
				},
			);
		};

		const [r1, r2] = await Promise.all([
			handleChatRequest(post(chat.id, { type: "start-lesson", mode: "probe" }), makeAgent),
			handleChatRequest(post(chat.id, { type: "start-lesson", mode: "probe" }), makeAgent),
		]);
		await firstStarted;
		const statuses = [r1.status, r2.status].sort();
		assert.deepEqual(statuses, [200, 409]);
		const loser = r1.status === 409 ? r1 : r2;
		assert.equal(((await loser.json()) as { code: string }).code, "already-started");
		assert.equal(builds, 1);

		unblockStream();
		const handle = runningTurn(chat.id);
		if (handle) await new Response(handle.subscribe()).text();
		assert.equal(chatStore.getChat(chat.id)!.messages.filter((m) => m.role === "custom" && m.customType === "topic-seed").length, 1);
		assert.equal(chatStore.getChat(chat.id)!.messages.filter((m) => m.role === "assistant").length, 1);
	});

	it("two simultaneous resume requests on an interrupted probe seed produce one turn", async () => {
		const chat = dormantChat();
		chatStore.seedPendingChat(chat.id, [topicSeedMarker(chat.id, chat.pendingStart!)]);
		let builds = 0;
		let unblockStream: () => void = () => {};
		const holdStream = new Promise<void>((resolve) => { unblockStream = resolve; });

		const makeAgent = (opts: AgentBuildOptions & { teaching: boolean }): TeachingAgent => {
			builds++;
			const engine = scripted([() => fauxAssistantMessage("Resumed winner.")]);
			const originalStream = engine.streamFn;
			return createProberAgent(
				{ chatId: chat.id, chatStore, jobStore, spawn: () => {}, deliver: () => {} },
				{
					...opts,
					engine: {
						...engine,
						streamFn: (...args) => {
							const out = createAssistantMessageEventStream();
							void holdStream.then(async () => {
								const inner = originalStream(...args);
								for await (const event of inner) out.push(event);
								out.end();
							});
							return out;
						},
					},
				},
			);
		};

		const [r1, r2] = await Promise.all([
			handleChatRequest(post(chat.id, { type: "start-lesson", mode: "probe" }), makeAgent),
			handleChatRequest(post(chat.id, { type: "start-lesson", mode: "probe" }), makeAgent),
		]);
		assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
		assert.equal(builds, 1);

		unblockStream();
		const handle = runningTurn(chat.id);
		if (handle) await new Response(handle.subscribe()).text();
		assert.equal(chatStore.getChat(chat.id)!.messages.filter((m) => m.role === "custom" && m.customType === "topic-seed").length, 1);
		assert.equal(chatStore.getChat(chat.id)!.messages.filter((m) => m.role === "assistant").length, 1);
	});

	it("unwraps 400 error envelopes for start-lesson in SessionModel", async () => {
		const model = new SessionModel({
			chatId: "c",
			initialMessages: [],
			fetch: async () => Response.json({ error: "Unknown teaching style." }, { status: 400 }),
		});
		assert.equal(await model.send({ type: "start-lesson", styleId: "missing" }), false);
		assert.equal(model.getState().error?.message, "Unknown teaching style.");
		assert.equal(model.getState().status, "error");
	});
});

describe("transcript cut seed preservation", () => {
	it("preserves the 1-message Prober seed across rewindCut and branchCut", () => {
		const seed = topicSeedMarker("c1", { topicTitle: "Limits", goal: "Understand limits." });
		const reply: LhMessage & AssistantMessage = {
			id: "a1", role: "assistant", content: [{ type: "text", text: "What do you know?" }],
			api: "faux", provider: "synthetic", model: "m", stopReason: "stop", timestamp: 2,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		};
		const user = newUserMessage("I know slopes.");
		const record = { messages: [seed, reply, user], sideChats: [] };
		assert.deepEqual(rewindCut(record, user.id).messages.map((m) => m.id), [seed.id, reply.id]);
		assert.deepEqual(branchCut(record, reply.id).messages.map((m) => m.id), [seed.id, reply.id]);
	});

	it("preserves the 3-message Teacher seed across rewindCut and branchCut and refuses branching synthetic probe_done", () => {
		const seed = topicSeedMessages("c2", { topicTitle: "Limits", goal: "Understand limits.", assessment: FROM_ZERO_ASSESSMENT });
		assert.equal((seed[1] as { model?: string }).model, SEED_PROBE_DONE_MODEL);
		const handoff = newHandoffMessage("c2");
		const reply: LhMessage & AssistantMessage = {
			id: "a_real", role: "assistant", content: [{ type: "text", text: "Welcome!" }],
			api: "faux", provider: "synthetic", model: "m", stopReason: "stop", timestamp: 2,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		};
		const user = newUserMessage("Ready!");
		const record = { messages: [...seed, handoff, reply, user], sideChats: [] };
		assert.throws(() => branchCut(record, seed[1]!.id), ChatCutError);
		assert.deepEqual(rewindCut(record, user.id).messages.slice(0, 3).map((m) => m.id), seed.map((m) => m.id));
		assert.deepEqual(branchCut(record, reply.id).messages.slice(0, 3).map((m) => m.id), seed.map((m) => m.id));
	});
});

describe("recovery wiring and restore-gate safety", () => {
	it("recoverTopicSplitCommits respects restore gate and resumes incomplete receipts once open", async () => {
		const created = await createTopicSplitDraft([new File(["# Intro\n\nSome content for topic recovery."], "notes.md", { type: "text/markdown" })]);
		assert.equal(created.ok, true);
		const draft = created.draft;
		const topic = {
			id: "t1",
			title: "Intro",
			goal: "Learn intro.",
			material: [{ kind: "whole" as const, sourceId: draft.documents[0]!.sourceId }],
		};
		const committed = await commitTopicSplit(
			{ draftId: draft.draftId, subject: "Recovery Subject", topics: [topic] },
			{ enqueueExtraction: () => Promise.resolve() },
		);
		assert.equal(committed.ok, true);

		// Simulate crash before completedAt was recorded.
		const receiptPath = topicSplitCommitPath(draft.draftId);
		const receipt = readTopicSplitCommit(draft.draftId);
		assert.ok(receipt?.completedAt);
		const { completedAt: _completed, ...interrupted } = receipt;
		fs.rmSync(archivedTopicSplitCommitPath(draft.draftId), { force: true });
		writeFileAtomicSync(receiptPath, JSON.stringify(interrupted, null, 2));

		setRestoreBlocked(true);
		try {
			await recoverTopicSplitCommits({ enqueueExtraction: () => Promise.resolve() });
			const stillOpen = JSON.parse(fs.readFileSync(receiptPath, "utf-8")) as { completedAt?: string };
			assert.equal(stillOpen.completedAt, undefined, "recovery skips while restore gate is closed");
		} finally {
			setRestoreBlocked(false);
		}

		await recoverTopicSplitCommits({ enqueueExtraction: () => Promise.resolve() });
		const finished = readTopicSplitCommit(draft.draftId);
		assert.ok(finished?.completedAt, "recovery finishes receipt after restore gate opens");
		assert.equal(fs.existsSync(receiptPath), false, "settled recovery leaves the active directory");
	});

	it("SyncEngine invokes recoverTopicSplits after a completed pull restore and respects restore gate", async () => {
		const { createHash } = await import("node:crypto");
		const syncDir = path.join(scratch, "sync-test");
		fs.mkdirSync(syncDir, { recursive: true });
		const remoteContent = JSON.stringify({ version: 1 });
		const md5 = createHash("md5").update(remoteContent).digest("hex");
		const manifest = {
			version: 1 as const,
			deviceId: "remote-dev",
			revision: 2,
			updatedAt: "2026-01-01T00:00:00.000Z",
			files: {
				"settings.json": { remoteId: "f1", md5, size: remoteContent.length, mtimeMs: 1 },
			},
		};
		let recovered = 0;
		const engine = new SyncEngine({
			dataDir: syncDir,
			authFile: path.join(scratch, "sync-auth.json"),
			readSettings: () => ({ version: 1, sync: { enabled: true, provider: "google-drive", autoSync: false } }),
			hasActiveWork: () => false,
			refreshAdmission: () => {},
			resetWakePipeline: () => {},
			reloadPlugins: async () => ({ restartRequired: false }),
			recoverTopicSplits: async () => { recovered++; },
			getProvider: () => ({
				id: "google-drive",
				getAuthStatus: async () => ({ provider: "google-drive", configured: true, connected: true, hasClientId: true, hasClientSecret: true, credentialSource: "file" }),
				saveClientCredentials: async () => {},
				startOAuthLogin: async () => ({ attemptId: "a", authorizeUrl: "http://localhost" }),
				cancelOAuthLogin: async () => {},
				disconnect: async () => {},
				ensureRoot: async () => ({ rootId: "r1" }),
				readManifest: async () => ({ manifest, manifestFileId: "m1" }),
				writeManifest: async () => "m1",
				listRemoteFiles: async () => [],
				uploadFile: async () => ({ remoteId: "u1", md5, size: 1, mtimeMs: 1 }),
				downloadFile: async (_id, dest) => { fs.writeFileSync(dest, remoteContent); },
				deleteFile: async () => {},
			}),
		});
		const pulled = await engine.syncNow({ direction: "pull" });
		assert.equal(pulled.ok, true);
		assert.equal(recovered, 1, "post-restore recovery hook ran once after pull");

		setRestoreBlocked(true);
		try {
			await recoverTopicSplits();
		} finally {
			setRestoreBlocked(false);
		}
	});
});
