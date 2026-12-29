import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { Agent, AgentEvent } from "@earendil-works/pi-agent-core";

const data = fs.mkdtempSync(path.join(tmpdir(), "lh-store-stream-cache-"));
process.env.LH_DATA_DIR = data;

const { chatStore } = await import("../src/store/chats.ts");
const { graphStore } = await import("../src/store/graph.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { organizationV2Store } = await import("../src/store/chat-organization.ts");
const { createWorkspaceStore } = await import("../src/store/workspaces.ts");
const { readSettingsSnapshot, writeSettings } = await import("../src/store/settings.ts");
const { parseWorkspaceId } = await import("../src/core/workspaces.ts");
const { LEDGER_FILES, POSITIONS_FILE, SOURCES_FILE, CHAT_ORGANIZATION_FILE, SETTINGS_FILE } = await import("../config.ts");
const { listChats: serverListChats } = await import("../src/server/chats.ts");
const { graphCosts } = await import("../src/server/graph.ts");
const { graphSnapshot } = await import("../src/core/graph.ts");
const { runPiTurn } = await import("../src/server/pi/ui-stream.ts");

test.after(() => fs.rmSync(data, { recursive: true, force: true }));

test("chatStore.listChats caches summaries by mtime/size, clones on return, and invalidates on write/delete", (t) => {
	const chat = chatStore.createChat("Cache test");
	const first = chatStore.listChats();
	assert.equal(first.length, 1);
	assert.equal(first[0]!.title, "Cache test");

	// Mutating the returned summary must not corrupt the cached entry.
	first[0]!.title = "Mutated in caller";

	const readSpy = t.mock.method(fs, "readFileSync");
	const second = chatStore.listChats();
	assert.equal(second.length, 1);
	assert.equal(second[0]!.title, "Cache test");
	assert.equal(readSpy.mock.callCount(), 0, "cache hit avoids fs.readFileSync");

	readSpy.mock.restore();

	// Updating the chat invalidates the cache entry.
	chatStore.renameChat(chat.id, "Renamed cache test");
	const third = chatStore.listChats();
	assert.equal(third[0]!.title, "Renamed cache test");

	// Deleting the chat removes it from the list and prunes the cache.
	assert.equal(chatStore.deleteChat(chat.id), true);
	assert.deepEqual(chatStore.listChats(), []);
});

test("graphStore.readNodes caches by mtime/size, invalidates on append/rewrite, and handles ENOENT", (t) => {
	const node1 = {
		id: "n1",
		name: "Node 1",
		statement: "First node",
		aliases: [],
		createdAt: new Date().toISOString(),
		provenance: [{ chatId: "c1", messageId: "m1" }],
	};
	graphStore.appendNode(node1);
	const first = graphStore.readNodes();
	assert.equal(first.length, 1);
	// Mutating returned array must not corrupt cache.
	first.pop();

	const readSpy = t.mock.method(fs, "readFileSync");
	const second = graphStore.readNodes();
	assert.equal(second.length, 1);
	assert.equal(second[0]!.id, "n1");
	assert.equal(
		readSpy.mock.calls.filter((call) => call.arguments[0] === LEDGER_FILES.nodes).length,
		0,
		"cache hit avoids fs.readFileSync on nodes.jsonl",
	);

	readSpy.mock.restore();

	// Appending invalidates the cache.
	const node2 = { ...node1, id: "n2", name: "Node 2" };
	graphStore.appendNode(node2);
	assert.equal(graphStore.readNodes().length, 2);

	// Rewriting ledgers invalidates the cache.
	graphStore.rewriteLedgers({ nodes: [node1] });
	assert.deepEqual(graphStore.readNodes().map((n) => n.id), ["n1"]);

	// Removing the file on disk clears cache on ENOENT.
	fs.unlinkSync(LEDGER_FILES.nodes);
	assert.deepEqual(graphStore.readNodes(), []);
});

test("runPiTurn flushes the first message_update on the leading edge without waiting for updateFlushMs", async () => {
	let listener: ((event: AgentEvent) => void) | undefined;
	let releaseContinue!: () => void;
	const continueDone = new Promise<void>((resolve) => {
		releaseContinue = resolve;
	});

	const fakeAgent = {
		state: { messages: [] },
		subscribe(fn: (event: AgentEvent) => void) {
			listener = fn;
			return () => {};
		},
		async continue() {
			await continueDone;
		},
		abort() {},
	} as unknown as Agent;

	const handle = runPiTurn({
		agent: fakeAgent,
		onFinish: () => {},
		updateFlushMs: 500,
	});

	const reader = handle.subscribe().getReader();
	const decoder = new TextDecoder();

	const msg = (text: string) => ({
		role: "assistant" as const,
		content: [{ type: "text" as const, text }],
		api: "openai-completions" as const,
		provider: "openrouter",
		model: "test",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "stop" as const,
		timestamp: Date.now(),
	});

	const t0 = Date.now();
	listener!({ type: "message_update", message: msg("hello"), assistantMessageEvent: {} as never });

	const firstChunk = await Promise.race([
		reader.read(),
		new Promise<never>((_, reject) => setTimeout(() => reject(new Error("leading-edge update timed out")), 150)),
	]);
	const elapsed = Date.now() - t0;
	assert.ok(elapsed < 150, `expected immediate leading-edge flush, took ${elapsed}ms`);
	const firstText = decoder.decode(firstChunk.value);
	assert.ok(firstText.includes('"hello"'));

	// Rapid subsequent updates coalesce within the 500ms window and flush before message_end.
	listener!({ type: "message_update", message: msg("hello world 1"), assistantMessageEvent: {} as never });
	listener!({ type: "message_update", message: msg("hello world 2"), assistantMessageEvent: {} as never });
	listener!({ type: "message_end", message: msg("hello world 2") });
	listener!({ type: "agent_end", messages: [] });
	releaseContinue();

	let rest = "";
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		rest += decoder.decode(value, { stream: true });
	}
	assert.ok(!rest.includes("hello world 1"), "intermediate update was coalesced away");
	assert.ok(rest.includes("hello world 2"), "latest coalesced update and message_end arrived");
	assert.ok(rest.endsWith("data: [DONE]\n\n"));
});

test("server listChats() hits summaryCache when no live native pose failures exist", (t) => {
	const chat = chatStore.createChat("Server list cache test");
	const first = serverListChats();
	assert.ok(first.some((c) => c.id === chat.id));

	const readSpy = t.mock.method(fs, "readFileSync");
	const second = serverListChats();
	assert.ok(second.some((c) => c.id === chat.id));
	assert.equal(readSpy.mock.callCount(), 0, "server listChats() must hit summaryCache without reading disk");

	readSpy.mock.restore();
	chatStore.deleteChat(chat.id);
});

test("graphCosts() caches per-chat extraction metadata by mtime/size", (t) => {
	const chat = chatStore.createChat("Cost cache test");
	const first = graphCosts();
	assert.ok(first);

	const readSpy = t.mock.method(fs, "readFileSync");
	const second = graphCosts();
	assert.ok(second);
	assert.equal(readSpy.mock.callCount(), 0, "graphCosts() cache hit avoids fs.readFileSync");

	readSpy.mock.restore();
	chatStore.deleteChat(chat.id);
});

test("graphSnapshot() resolves chat titles from cached summaries without full getChat reads", (t) => {
	const chat = chatStore.createChat("Graph snapshot title test");
	// Warm summaryCache
	chatStore.listChats();
	graphStore.appendNode({
		id: "n_snap_cache",
		name: "Snap Node",
		statement: "Cached title lookup",
		aliases: [],
		createdAt: new Date().toISOString(),
		provenance: [{ chatId: chat.id, messageId: "m1" }],
	});
	// Warm ledgerCache
	graphStore.readNodes();
	graphStore.readChains();

	const getChatSpy = t.mock.method(chatStore, "getChat");
	const snap = graphSnapshot({ chatStore, graphStore });
	assert.equal(snap.sessions[chat.id], "Graph snapshot title test");
	assert.equal(getChatSpy.mock.callCount(), 0, "graphSnapshot() must not call chatStore.getChat()");

	getChatSpy.mock.restore();
	graphStore.rewriteLedgers({ nodes: [], chains: [] });
	chatStore.deleteChat(chat.id);
});

test("jobStore, graphStore positions/sources, organizationV2Store, workspaceStore, and settingsStore cache by mtime/size", (t) => {
	const job = jobStore.createJob({ kind: "research", chatId: "chat_job_cache", toolCallId: "tc_1" });
	assert.equal(jobStore.listJobs("chat_job_cache").length, 1);

	graphStore.writePositions({ n1: { x: 10, y: 20 } });
	assert.deepEqual(graphStore.readPositions(), { n1: { x: 10, y: 20 } });
	graphStore.upsertSource({ id: "src_1", filePath: "/notes/a.md", importedAt: new Date().toISOString() });
	assert.equal(graphStore.readSources().length, 1);

	organizationV2Store.write({ version: 2, folders: [], placements: {} });
	assert.equal(organizationV2Store.read().version, 2);

	const wsDir = path.join(data, "ws-cache-test");
	const wsStore = createWorkspaceStore(wsDir);
	wsStore.create({
		version: 1,
		id: parseWorkspaceId("workspace_00000000-0000-4000-8000-000000000001"),
		pluginId: "demo-plugin",
		modeId: "default",
		title: "Workspace Cache",
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
	});
	assert.equal(wsStore.list().workspaces.length, 1);

	writeSettings({ version: 2 });
	assert.equal(readSettingsSnapshot().readable, true);

	const readSpy = t.mock.method(fs, "readFileSync");
	assert.equal(jobStore.listJobs("chat_job_cache").length, 1);
	assert.equal(jobStore.getJob(job.id)?.id, job.id);
	assert.deepEqual(graphStore.readPositions(), { n1: { x: 10, y: 20 } });
	assert.equal(graphStore.readSources().length, 1);
	assert.equal(organizationV2Store.read().version, 2);
	assert.equal(wsStore.list().workspaces.length, 1);
	assert.equal(readSettingsSnapshot().readable, true);

	const diskReads = readSpy.mock.calls.filter((c) => {
		const target = String(c.arguments[0]);
		return (
			target === POSITIONS_FILE ||
			target === SOURCES_FILE ||
			target === CHAT_ORGANIZATION_FILE ||
			target === SETTINGS_FILE ||
			target.startsWith(wsDir) ||
			target.includes(`${job.id}.json`)
		);
	});
	assert.equal(diskReads.length, 0, "warm reads across all cached stores must avoid fs.readFileSync");

	readSpy.mock.restore();
	jobStore.deleteJobsForChat("chat_job_cache");
});
