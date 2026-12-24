import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Chat } from "../components/chat.tsx";
import { chatDraftKey } from "../components/chat-draft.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { newUserMessage, type LhMessage } from "../src/core/index.ts";

const model = { provider: "fixture", id: "fixture-model", name: "Fixture", input: ["text"], reasoning: false, supportedLevels: ["off"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 };

async function openChat(values: Map<string, string>, messages: LhMessage[], post: () => Promise<Response>) {
	const descriptors = new Map(["React", "ResizeObserver"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	const stream = new ReadableStream<Uint8Array>({ start() {} });
	const mounted = await mountPluginChrome({ activate() {} }, <Chat chatId="one" title="Draft fixture" initialMessages={messages} initialConfigured />, {
		pathname: "/chat/one",
		prepareDom(dom) {
			const prototype = dom.window.HTMLElement.prototype;
			const changes = [[dom.window, "location"], [dom.window, "localStorage"], [prototype, "getAnimations"], [prototype, "offsetWidth"]].map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key as string) }));
			Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
			Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
			Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			return () => { for (const { object, key, descriptor } of changes) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
		},
		fetch: async (input, init) => {
			const url = String(input);
			if (url === "/api/models") return Response.json({ providers: [{ id: "fixture", keyPresent: true }], models: [model], slots: Object.fromEntries(["strong", "cheap", "vision"].map(slot => [slot, { model: { provider: model.provider, id: model.id } }])) });
			if (url === "/api/settings") return Response.json({});
			if (url === "/api/chats/one") return Response.json({ id: "one", messages, turnInFlight: false });
			if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
			if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
			if (url === "/api/chats/one/stream") return new Response(stream);
			if (url === "/api/chat" && init?.method === "POST") return post();
			assert.fail(`Unexpected fixture request: ${url}`);
		},
	});
	const host = mounted.document.body as unknown as HTMLElement;
	return {
		field: () => host.querySelector<HTMLElement>('[data-testid="composer"] [data-file-path-input]')!,
		submit: () => act(async () => host.querySelector<HTMLElement>('[data-testid="composer"]')!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }))),
		close: async () => {
			await mounted.close();
			for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		},
	};
}

test("a chat restores its unsent draft on reopen, keeps it on a refused send and clears it once a send is accepted", async () => {
	const messages: LhMessage[] = [{ ...fauxAssistantMessage("A synthetic lesson"), id: "lesson" }];
	const values = new Map([[chatDraftKey("one"), "unsent thought"]]);
	let reply = () => new Response("Refused. Your input has been kept.", { status: 400 });

	const first = await openChat(values, messages, async () => reply());
	try {
		assert.equal(first.field().textContent, "unsent thought", "draft is restored on mount");
		await first.submit();
		assert.equal(first.field().textContent, "unsent thought", "refused send keeps the draft in the composer");
		assert.equal(values.get(chatDraftKey("one")), "unsent thought", "refused send keeps the stored draft");
	} finally { await first.close(); }

	const reopened = await openChat(values, messages, async () => reply());
	try {
		assert.equal(reopened.field().textContent, "unsent thought", "draft survives reopening the chat");
		reply = () => { messages.push(newUserMessage("unsent thought", undefined)); return Response.json({ ok: true }); };
		await reopened.submit();
		assert.equal(reopened.field().textContent, "", "accepted send empties the composer");
		assert.equal(values.has(chatDraftKey("one")), false, "accepted send clears the stored draft");
	} finally { await reopened.close(); }
});
