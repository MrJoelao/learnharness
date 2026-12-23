import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Chat } from "../components/chat.tsx";
import { clearOpeningPrompt, stashOpeningPrompt } from "../components/opening-prompt.ts";
import { newAnswerResult, newUserMessage, type LhMessage, type SessionReference } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

// The browser's Back mounts the chat with the page data of its first visit.
// These tests mount an old seed and answer the record read separately.
const model = { provider: "fixture", id: "fixture-model", name: "Fixture", input: ["text"], reasoning: false, supportedLevels: ["off"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 };
const saved = (value: string): SessionReference => ({ id: `ref_${value}`, kind: "url", value: `https://${value}.example/`, addedAt: "2026-01-01T00:00:00.000Z" });
const user = (id: string, text: string): LhMessage => ({ ...newUserMessage(text, undefined), id });
const assistant = (id: string, text: string): LhMessage => ({ ...fauxAssistantMessage(text), id });
/** An answered question: the teacher owes the next message. */
const owed: LhMessage[] = [
	user("u1", "Teach me"),
	{ ...fauxAssistantMessage(fauxToolCall("ask", { question: "Ready?" }, { id: "call_1" }), { stopReason: "toolUse" }), id: "a1" },
	{ ...newAnswerResult("call_1", "ask", { answer: "Yes" }), id: "r1" },
];

type Reply = { messages: LhMessage[]; title?: string; references?: SessionReference[]; turnInFlight?: boolean; compacting?: boolean; isArchived?: boolean } | "fail";

async function openChat(props: Partial<React.ComponentProps<typeof Chat>>, stash?: string, { keyPresent = true, post, intercept, organize }: { keyPresent?: boolean; post?: () => Response | Promise<Response>; intercept?: () => Promise<void>; organize?: () => Response } = {}) {
	const store = new Map<string, string>();
	const globals: Record<string, unknown> = {
		React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
		sessionStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); }, removeItem: (key: string) => store.delete(key) },
	};
	const descriptors = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	if (stash) stashOpeningPrompt("one", stash);
	const posts: unknown[] = [], puts: SessionReference[][] = [];
	let streams = 0;
	const events = new Map<string, (data: string) => void>();
	const reads: Array<(response: Response) => void> = [];
	const mounted = await mountPluginChrome({ activate(ctx) { if (intercept) ctx.registerSubmissionInterceptor({ id: "slow", intercept }); } }, <Chat chatId="one" title="Old title" initialMessages={[]} initialConfigured {...props} />, {
		pathname: "/chat/one",
		connect: () => ({ close() {}, onOpen() {}, onEvent: (name, callback) => { events.set(name, callback); } }),
		prepareDom(dom) {
			const local = new Map<string, string>();
			Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => local.get(key) ?? null, setItem: (key: string, value: string) => { local.set(key, value); }, removeItem: (key: string) => local.delete(key) } });
			Object.defineProperty(dom.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
			Object.defineProperty(dom.window.HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
		},
		fetch: async (input, init) => {
			const url = String(input);
			if (url === "/api/models") return Response.json({ providers: [{ id: "fixture", keyPresent }], models: [model], slots: Object.fromEntries(["strong", "cheap", "vision"].map(slot => [slot, { model: { provider: model.provider, id: model.id } }])) });
			if (url === "/api/chats/one" && !init?.method) return new Promise<Response>(resolve => { reads.push(resolve); });
			if (url === "/api/chats/one/references") {
				const { references } = JSON.parse(String(init?.body)) as { references: SessionReference[] };
				puts.push(references);
				return Response.json({ references });
			}
			if (url === "/api/chats/one" && init?.method === "PUT") return Response.json({ title: "Mine" });
			if (url === "/api/chats/organization") return organize ? organize() : Response.json({});
			if (url === "/api/chats/one/stream") { streams++; return new Response(new ReadableStream<Uint8Array>({ start() {} })); }
			if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
			if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
			if (url === "/api/chat" && init?.method === "POST") { posts.push((JSON.parse(String(init.body)) as { input: unknown }).input); return post ? post() : new Promise<Response>(() => {}); }
			if (url === "/api/settings") return Response.json({});
			return new Response(null, { status: 404 });
		},
	});
	const body = mounted.document.body as unknown as HTMLElement;
	const find = (testId: string) => body.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
	const click = async (testId: string) => { const el = find(testId); assert.ok(el, `${testId} is missing`); await mounted.click(el); };
	const field = () => body.querySelector<HTMLElement>('[data-testid="composer"] [data-file-path-input]')!;
	return {
		posts, puts, find, click,
		type: (value: string) => act(async () => { field().textContent = value; field().dispatchEvent(new window.Event("input", { bubbles: true })); }),
		submit: () => act(async () => { field().closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); }),
		emit: (name: string, payload: unknown) => act(async () => { events.get(name)!(JSON.stringify(payload)); }),
		streams: () => streams,
		text: () => body.textContent ?? "",
		title: () => body.querySelector("[data-chat-title]")?.textContent,
		composer: () => body.querySelector('[data-testid="composer"] [data-file-path-input]')?.textContent,
		/** Answer every record read issued so far. The coverage reader reads the same address. */
		answer: (reply: Reply) => act(async () => {
			for (const resolve of reads.splice(0)) resolve(reply === "fail" ? new Response("offline", { status: 500 }) : Response.json({ id: "one", turnInFlight: false, ...reply }));
			await new Promise(resolve => setTimeout(resolve, 5));
		}),
		rename: (title: string) => act(async () => { window.dispatchEvent(new CustomEvent("lh:chat-renamed", { detail: { id: "one", title } })); }),
		close: async () => {
			await mounted.close();
			clearOpeningPrompt("one");
			for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		},
	};
}

test("an old seed adopts the saved messages, title and sources, and the delivered ?prompt= is not sent again", async () => {
	const chat = await openChat({ initialPrompt: "Teach me" });
	try {
		assert.deepEqual(chat.posts, [], "nothing is sent before the record is read");
		assert.ok(!chat.text().includes("New session"), "the chat is not shown as empty before the record is read");
		await chat.answer({ messages: [user("u1", "Teach me"), assistant("a1", "First lesson")], title: "New title", references: [saved("x")] });
		assert.ok(chat.text().includes("First lesson"));
		assert.equal(chat.title(), "New title");
		await chat.click("session-tools-all");
		assert.match(chat.find("session-tool-tile-sources")?.textContent ?? "", /1 source$/);
		assert.deepEqual(chat.posts, []);
	} finally { await chat.close(); }
});

test("a new chat sends its opening message once, after the read", async () => {
	const chat = await openChat({}, "Opening question");
	try {
		assert.deepEqual(chat.posts, []);
		await chat.answer({ messages: [] });
		assert.deepEqual(chat.posts, [{ type: "text", text: "Opening question" }]);
		await chat.answer({ messages: [] });
		assert.equal(chat.posts.length, 1);
	} finally { await chat.close(); }
});

test("an owed continuation is decided on the read record, not on the seed", async () => {
	const stale = await openChat({ initialMessages: owed });
	try {
		await stale.answer({ messages: [...owed, assistant("a2", "Already continued")] });
		assert.deepEqual(stale.posts, []);
	} finally { await stale.close(); }
	const due = await openChat({ initialMessages: owed });
	try {
		await due.answer({ messages: owed });
		assert.deepEqual(due.posts, [{ type: "continue" }]);
	} finally { await due.close(); }
});

test("a failed read sends nothing, keeps the opening text and turns source edits off until Retry works", async () => {
	const chat = await openChat({ initialReferences: [saved("old")] }, "Opening question");
	try {
		await chat.click("session-tool-sources");
		assert.ok(chat.find("references-add-file")?.hasAttribute("disabled"), "edits wait for the read");
		assert.equal(chat.find("references-sync-failed"), null);
		await chat.answer("fail");
		assert.deepEqual(chat.posts, []);
		assert.equal(chat.composer(), "Opening question");
		assert.ok(chat.find("references-sync-failed"));
		assert.ok(chat.find("references-add-file")?.hasAttribute("disabled"));
		assert.ok(chat.find("references-remove-ref_old")?.hasAttribute("disabled"));
		await chat.click("references-remove-ref_old");
		assert.equal(chat.puts.length, 0, "an edit on the old list is never written");

		await chat.click("references-retry");
		await chat.answer({ messages: [], references: [saved("old"), saved("x")] });
		assert.equal(chat.find("references-sync-failed"), null);
		assert.ok(chat.find("references-remove-ref_x"), "the saved list replaces the old one");
		await chat.click("references-remove-ref_old");
		assert.deepEqual(chat.puts, [[saved("x")]], "an edit rewrites the saved list");
		assert.deepEqual(chat.posts, [], "Retry does not send the opening message");
	} finally { await chat.close(); }
});

test("a failed read does not continue an owed lesson", async () => {
	const chat = await openChat({ initialMessages: owed });
	try {
		await chat.answer("fail");
		assert.deepEqual(chat.posts, []);
	} finally { await chat.close(); }
});

test("a rename made while the record is read wins over the title it returns", async () => {
	const chat = await openChat({});
	try {
		await chat.rename("Mine");
		await chat.answer({ messages: [], title: "Old title" });
		assert.equal(chat.title(), "Mine");
	} finally { await chat.close(); }
});

test("a reply that started after the seed is attached to, on top of the read history", async () => {
	const history = [user("u1", "Teach me"), assistant("a1", "First lesson"), user("u2", "Go on")];
	for (const props of [{}, { initialMessages: [user("u1", "Teach me")], initiallyInFlight: true }]) {
		const chat = await openChat(props);
		try {
			const before = chat.streams();
			await chat.answer({ messages: history, turnInFlight: true });
			await chat.answer({ messages: history, turnInFlight: true });
			assert.equal(chat.streams(), before + 1);
			assert.ok(chat.text().includes("First lesson") && chat.text().includes("Go on"));
			assert.deepEqual(chat.posts, []);
		} finally { await chat.close(); }
	}
});

test("a mount that is already attached to the running reply keeps its stream", async () => {
	const seed = [user("u1", "Teach me")];
	const chat = await openChat({ initialMessages: seed, initiallyInFlight: true });
	try {
		await chat.answer({ messages: seed, turnInFlight: true });
		assert.equal(chat.streams(), 1);
	} finally { await chat.close(); }
});

test("a compaction that ended while the chat was away stops blocking the composer", async () => {
	const chat = await openChat({ initiallyCompacting: true });
	try {
		await chat.answer({ messages: [assistant("a1", "First lesson")], compacting: false });
		assert.doesNotMatch(chat.text(), /compacting context/i);
		await chat.type("Go on");
		await chat.submit();
		assert.deepEqual(chat.posts, [{ type: "text", text: "Go on" }]);
	} finally { await chat.close(); }
});

test("a compaction announced during the read wins over the read", async () => {
	const chat = await openChat({});
	try {
		await chat.emit("compaction-changed", { chatId: "one", running: true });
		await chat.answer({ messages: [assistant("a1", "First lesson")], compacting: false });
		assert.match(chat.text(), /compacting context/i);
		await chat.type("Go on");
		await chat.submit();
		assert.deepEqual(chat.posts, []);
	} finally { await chat.close(); }
});

test("a turn error from the old page data is dropped when the read has none, and the owed lesson continues", async () => {
	const chat = await openChat({ initialMessages: owed, initialError: "Old turn failure" });
	try {
		await chat.answer({ messages: owed });
		assert.ok(!chat.text().includes("Old turn failure"));
		assert.deepEqual(chat.posts, [{ type: "continue" }]);
	} finally { await chat.close(); }
});

test("an error raised in this view stays after a later read", async () => {
	const chat = await openChat({ initialError: "Old turn failure" }, undefined, { post: () => new Response("Refused here", { status: 400 }) });
	try {
		await chat.answer("fail");
		await chat.type("Go on");
		await chat.submit();
		await chat.click("session-tool-sources");
		await chat.click("references-retry");
		await chat.answer({ messages: [] });
		assert.ok(chat.text().includes("Refused here"));
	} finally { await chat.close(); }
});

for (const [name, options, posted] of [
	["a key guard", { keyPresent: false }, 0],
	["a POST error", { post: () => new Response("Refused", { status: 400 }) }, 1],
] as const) {
	test(`an opening message refused by ${name} returns to the composer with the typed text`, async () => {
		const chat = await openChat({}, "Opening question", options);
		try {
			await chat.type("Typed meanwhile");
			await chat.answer({ messages: [] });
			await chat.answer({ messages: [] });
			assert.equal(chat.posts.length, posted);
			assert.equal(chat.composer(), "Opening question\n\nTyped meanwhile");
		} finally { await chat.close(); }
	});
}

test("a message sent while the read runs waits, so the opening message is not discarded", async () => {
	const chat = await openChat({}, "Opening question");
	try {
		await chat.type("Typed meanwhile");
		await chat.submit();
		assert.deepEqual(chat.posts, []);
		assert.equal(chat.composer(), "Typed meanwhile");
		await chat.answer({ messages: [] });
		assert.deepEqual(chat.posts, [{ type: "text", text: "Opening question" }]);
		assert.equal(chat.composer(), "Typed meanwhile");
	} finally { await chat.close(); }
});

test("sends work again when the read fails", async () => {
	const chat = await openChat({}, "Opening question");
	try {
		await chat.type("Typed meanwhile");
		await chat.submit();
		assert.deepEqual(chat.posts, []);
		await chat.answer("fail");
		await chat.submit();
		assert.deepEqual(chat.posts, [{ type: "text", text: "Opening question\n\nTyped meanwhile" }]);
	} finally { await chat.close(); }
});

test("a chat archived since its page data is read-only and sends nothing on its own", async () => {
	for (const [props, stash] of [[{}, "Opening question"], [{ initialMessages: owed }, undefined]] as const) {
		const chat = await openChat(props, stash);
		try {
			await chat.click("session-tool-sources");
			await chat.answer({ messages: "initialMessages" in props ? owed : [], references: [saved("x")], isArchived: true });
			assert.ok(chat.find("archived-chat-banner"));
			assert.ok(chat.find("session-tool-sources")?.hasAttribute("disabled"));
			assert.ok(chat.find("references-add-file")?.hasAttribute("disabled"), "an already open panel");
			assert.ok(chat.find("references-remove-ref_x")?.hasAttribute("disabled"));
			await chat.emit("record-changed", { chatId: "one" });
			await chat.answer({ messages: owed, isArchived: true });
			await chat.type("Go on");
			await chat.submit();
			assert.deepEqual(chat.posts, [], "neither an automatic nor a typed send");
		} finally { await chat.close(); }
	}
});

test("a chat restored since its page data is editable again and continues", async () => {
	const chat = await openChat({ initialMessages: owed, isArchived: true });
	try {
		await chat.answer({ messages: owed, isArchived: false });
		assert.equal(chat.find("archived-chat-banner"), null);
		assert.deepEqual(chat.posts, [{ type: "continue" }]);
	} finally { await chat.close(); }
});

test("restoring a chat that owes a reply continues it once, and a failed restore sends nothing", async () => {
	for (const [status, posted] of [[200, [{ type: "continue" }]], [500, []]] as const) {
		const chat = await openChat({ initialMessages: owed, isArchived: true }, undefined, { organize: () => Response.json({}, { status }) });
		try {
			await chat.answer({ messages: owed, isArchived: true });
			await chat.click("restore-chat-banner-button");
			await chat.answer({ messages: owed, isArchived: false });
			await chat.answer({ messages: owed, isArchived: false });
			assert.deepEqual(chat.posts, posted);
		} finally { await chat.close(); }
	}
});

test("a restore made during the read wins over the archived flag it returns", async () => {
	const chat = await openChat({ isArchived: true });
	try {
		await chat.click("restore-chat-banner-button");
		await chat.answer({ messages: [], isArchived: true });
		assert.equal(chat.find("archived-chat-banner"), null);
	} finally { await chat.close(); }
});

test("an archive made during the read wins over the flag it returns", async () => {
	const chat = await openChat({}, "Opening question");
	try {
		await chat.emit("chat-organization-changed", {});
		await chat.answer({ messages: [], isArchived: false });
		assert.deepEqual(chat.posts, []);
		await chat.answer({ messages: [], isArchived: true });
		assert.ok(chat.find("archived-chat-banner"));
		assert.deepEqual(chat.posts, []);
	} finally { await chat.close(); }
});

const refusal = () => new Response("Refused", { status: 400 });

test("an opening message that only appears inside the typed text is still restored", async () => {
	const chat = await openChat({}, "Algebra", { post: refusal });
	try {
		await chat.type("I know some Algebra basics");
		await chat.answer({ messages: [] });
		await chat.answer({ messages: [] });
		assert.equal(chat.composer(), "Algebra\n\nI know some Algebra basics");
	} finally { await chat.close(); }
});

test("an opening message edited while its send is prepared is not restored beside the edit", async () => {
	let prepared!: () => void;
	const chat = await openChat({}, "Opening question", { post: refusal, intercept: () => new Promise<void>(resolve => { prepared = resolve; }) });
	try {
		await chat.answer({ messages: [] });
		assert.deepEqual(chat.posts, [], "the send is still being prepared");
		await chat.type("Opening, edited question");
		await act(async () => { prepared(); await new Promise(resolve => setTimeout(resolve, 5)); });
		await chat.answer({ messages: [] });
		assert.equal(chat.posts.length, 1);
		assert.equal(chat.composer(), "Opening, edited question");
	} finally { await chat.close(); }
});

test("a retyped opening message is not doubled when the read fails", async () => {
	const chat = await openChat({}, "Opening question");
	try {
		await chat.type("Opening question");
		await chat.answer("fail");
		assert.equal(chat.composer(), "Opening question");
	} finally { await chat.close(); }
});

for (const status of [400, 503]) {
	test(`a retyped opening message is not doubled when its send is refused with ${status}`, async () => {
		const chat = await openChat({}, "Opening question", { post: () => status === 503 ? Response.json({ error: "models_not_configured", missing: ["strong"] }, { status }) : new Response("Refused", { status }) });
		try {
			await chat.type("Opening question");
			await chat.answer({ messages: [] });
			await chat.answer({ messages: [] });
			assert.equal(chat.posts.length, 1);
			assert.equal(chat.composer(), "Opening question");
		} finally { await chat.close(); }
	});
}

test("a restored opening message leaves the draft once the conversation confirms it", async () => {
	const chat = await openChat({}, "Opening question", { post: () => new Response("Lost", { status: 500 }) });
	try {
		await chat.type("Typed meanwhile");
		await chat.answer({ messages: [] });
		await chat.answer({ messages: [] });
		assert.equal(chat.composer(), "Opening question\n\nTyped meanwhile");
		await chat.emit("record-changed", { chatId: "one" });
		await chat.answer({ messages: [user("u1", "Opening question"), assistant("a1", "First lesson")] });
		assert.equal(chat.composer(), "Typed meanwhile");
	} finally { await chat.close(); }
});
