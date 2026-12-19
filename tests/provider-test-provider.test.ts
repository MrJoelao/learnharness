/**
 * The opt-in scripted test provider (docs/test-provider.md), exercised through
 * the REAL chat pipeline: handleChatRequest with no agent factory, so the
 * engine resolves from settings slots → piModels() → the lh-test provider.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const testData = mkdtempSync(join(tmpdir(), "lh-test-provider-data-"));
process.env.LH_DATA_DIR = testData;
process.env.LH_ENABLE_TEST_PROVIDER = "1";
after(() => rmSync(testData, { recursive: true, force: true }));

const { writeSettings } = await import("../src/store/settings.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { abortTurn, runningTurn } = await import("../src/server/turn-runs.ts");
const { isTurnRunning } = await import("../src/server/turn-liveness.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { piModels } = await import("../src/agent/models.ts");
const { modelCatalog, validateModelsSettings } = await import("../src/server/model-catalog.ts");
const { providerKeyPresent } = await import("../src/server/keys.ts");
const { slotsConfigured } = await import("../src/core/settings.ts");

const SLOT = { model: { provider: "lh-test", id: "scripted" } };
const MODELS = { strong: SLOT, cheap: SLOT, vision: SLOT };
writeSettings({ version: 1, models: MODELS });

let scriptCount = 0;
function useScript(steps: unknown[]): void {
	const file = join(testData, `script-${scriptCount++}.json`);
	writeFileSync(file, JSON.stringify({ steps }));
	process.env.LH_TEST_PROVIDER_SCRIPT = file;
}

async function startTurn(chatId: string, text: string): Promise<Response> {
	const ack = await handleChatRequest(new Request("http://test/api/chat", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ chatId, input: { type: "text", text } }),
	}));
	assert.equal(ack.status, 200, await ack.clone().text());
	return ack;
}

// Wire events are verbatim pi AgentEvents; tests read them structurally.
type WireEvent = { type: string; message?: { content: Array<{ text?: string }>; stopReason?: string } };

function eventsOf(body: string): WireEvent[] {
	return body.split("\n").filter((l) => l.startsWith("data: ") && l !== "data: [DONE]").map((l) => JSON.parse(l.slice(6)));
}

async function waitIdle(chatId: string): Promise<void> {
	const deadline = Date.now() + 8000;
	while (isTurnRunning(chatId)) {
		assert.ok(Date.now() < deadline, "turn did not settle");
		await new Promise((r) => setTimeout(r, 10));
	}
}

/** Runs one turn and returns the wire events seen by a subscriber attached right after the ack. */
async function runTurn(chatId: string, text: string): Promise<WireEvent[]> {
	await startTurn(chatId, text);
	const handle = runningTurn(chatId);
	const wire = handle ? await new Response(handle.subscribe()).text() : "";
	await waitIdle(chatId);
	return eventsOf(wire);
}

const assistantTexts = (chatId: string): string[] =>
	(chatStore.getChat(chatId)?.messages ?? []).filter((m) => m.role === "assistant")
		.map((m) => (m as { content: Array<{ type: string; text?: string }> }).content.filter((b) => b.type === "text").map((b) => b.text).join(""));

test("catalog, slot validation and key gate accept lh-test without any credential", () => {
	assert.ok(piModels().getProviders().some((p) => p.id === "lh-test"));
	const { models, providers } = modelCatalog();
	assert.deepEqual(providers.find((p) => p.id === "lh-test"), { id: "lh-test", envVar: "", keyPresent: true });
	assert.ok(models.some((m) => m.provider === "lh-test" && m.id === "scripted"));
	assert.deepEqual(validateModelsSettings(MODELS), { ok: true });
	assert.equal(providerKeyPresent("lh-test"), true);
	assert.equal(slotsConfigured(MODELS), true);
});

test("a text step streams progressively and is persisted", async () => {
	const text = "The scripted reply streams in small pieces so a view can render it progressively.";
	useScript([{ kind: "text", content: text, pacing: { tokensPerSecond: 50, chunkSize: 2 } }]);
	const chat = chatStore.createChat("progressive");
	const events = await runTurn(chat.id, "hello");
	const lengths = events
		.filter((e) => e.type === "message_update")
		.map((e) => (e.message?.content[0]?.text ?? "").length);
	assert.ok(lengths.length >= 3, `expected several text deltas, got ${lengths.length}`);
	assert.deepEqual(lengths, [...lengths].sort((a, b) => a - b));
	assert.ok((lengths.at(-1) ?? 0) <= text.length);
	assert.deepEqual(assistantTexts(chat.id), [text]);
});

test("an error step surfaces as an error, then the script recovers", async () => {
	useScript([{ kind: "error", code: "rate_limit", message: "slow down" }, { kind: "text", content: "back" }]);
	const chat = chatStore.createChat("error");
	const events = await runTurn(chat.id, "first");
	assert.match(JSON.stringify(events), /rate_limit: slow down/);
	assert.ok(events.some((e) => e.type === "message_end" && e.message?.stopReason === "error"));
	await runTurn(chat.id, "again");
	assert.equal(assistantTexts(chat.id).at(-1), "back");
});

test("abort mid-stream ends the turn as aborted with the partial kept", async () => {
	useScript([{ kind: "text", content: "x".repeat(4000), pacing: { tokensPerSecond: 200, chunkSize: 4 } }]);
	const chat = chatStore.createChat("abort");
	await startTurn(chat.id, "go");
	const handle = runningTurn(chat.id);
	assert.ok(handle);
	const wire = new Response(handle.subscribe()).text();
	await new Promise((r) => setTimeout(r, 300));
	abortTurn(chat.id);
	const events = eventsOf(await wire);
	await waitIdle(chat.id);
	assert.ok(events.some((e) => e.type === "message_end" && e.message?.stopReason === "aborted"), "aborted message_end");
	const saved = assistantTexts(chat.id).at(-1) ?? "";
	assert.ok(saved.length > 0 && saved.length < 4000, `partial text kept (${saved.length})`);
});

test("a timeout step waits until the turn is aborted", async () => {
	useScript([{ kind: "timeout" }]);
	const chat = chatStore.createChat("timeout");
	await startTurn(chat.id, "wait");
	const handle = runningTurn(chat.id);
	assert.ok(handle);
	const wire = new Response(handle.subscribe()).text();
	await new Promise((r) => setTimeout(r, 200));
	assert.equal(isTurnRunning(chat.id), true, "still waiting");
	abortTurn(chat.id);
	await wire;
	await waitIdle(chat.id);
});

test("a toolCall step runs the real tool, then the next step replies", async () => {
	const dir = join(testData, "listed");
	mkdirSync(dir);
	writeFileSync(join(dir, "marker-file.txt"), "x");
	useScript([{ kind: "toolCall", name: "ls", arguments: { path: dir } }, { kind: "text", content: "listed it" }]);
	const chat = chatStore.createChat("tool");
	await runTurn(chat.id, "list please");
	const messages = chatStore.getChat(chat.id)?.messages ?? [];
	const result = messages.find((m) => m.role === "toolResult");
	assert.ok(result, "a real tool result was recorded");
	assert.match(JSON.stringify(result), /marker-file\.txt/);
	assert.equal(assistantTexts(chat.id).at(-1), "listed it");
});

test("progress is per conversation and an exhausted script answers deterministically", async () => {
	useScript([{ kind: "text", content: "one" }, { kind: "text", content: "two" }]);
	const a = chatStore.createChat("a");
	const b = chatStore.createChat("b");
	await runTurn(a.id, "q");
	await runTurn(b.id, "q");
	await runTurn(a.id, "q2");
	await runTurn(a.id, "q3");
	assert.deepEqual(assistantTexts(a.id), ["one", "two", "[lh-test] script exhausted"]);
	assert.deepEqual(assistantTexts(b.id), ["one"]);
});

test("a matching `when` step is taken ahead of the ordered steps", async () => {
	useScript([{ kind: "text", content: "ordered" }, { kind: "text", content: "triggered", when: { userIncludes: "magic" } }]);
	const chat = chatStore.createChat("when");
	await runTurn(chat.id, "say the magic word");
	await runTurn(chat.id, "plain");
	assert.deepEqual(assistantTexts(chat.id), ["triggered", "ordered"]);
});

test("an invalid script fails the turn with a parser message", async () => {
	useScript([{ kind: "bogus" }]);
	const chat = chatStore.createChat("invalid");
	const events = await runTurn(chat.id, "hi");
	assert.match(JSON.stringify(events), /Invalid test-provider script/);
});

test("the test provider and model are absent from the catalog unless the flag is 1", () => {
	try {
		for (const flag of [undefined, "0"]) {
			if (flag === undefined) delete process.env.LH_ENABLE_TEST_PROVIDER;
			else process.env.LH_ENABLE_TEST_PROVIDER = flag;
			assert.equal(piModels().getProviders().some((p) => p.id === "lh-test"), false);
			const { models, providers } = modelCatalog();
			assert.equal(providers.some((p) => p.id === "lh-test"), false);
			assert.equal(models.some((m) => m.provider === "lh-test"), false);
			const verdict = validateModelsSettings(MODELS);
			assert.equal(verdict.ok, false);
			if (!verdict.ok) assert.match(verdict.error, /Unknown provider "lh-test"/);
		}
	} finally {
		process.env.LH_ENABLE_TEST_PROVIDER = "1";
	}
});

test("production excludes the test provider even when the flag is 1", () => {
	const env: NodeJS.Dict<string> = process.env;
	const previous = env.NODE_ENV;
	env.NODE_ENV = "production";
	try {
		assert.equal(piModels().getProviders().some((p) => p.id === "lh-test"), false);
		const { models, providers } = modelCatalog();
		assert.equal(providers.some((p) => p.id === "lh-test"), false);
		assert.equal(models.some((p) => p.provider === "lh-test"), false);
	} finally {
		if (previous === undefined) delete env.NODE_ENV;
		else env.NODE_ENV = previous;
	}
});
