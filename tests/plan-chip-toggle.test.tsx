import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import test from "node:test";
import { Chat } from "../components/chat.tsx";
import type { PlanTree } from "../src/core/contracts.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { planBlocksFor } from "../src/core/plan-blocks.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const TREE: PlanTree = {
	nodes: [
		{ id: "a", title: "Alpha node" },
		{ id: "b", title: "Beta node" },
	],
	edges: [{ from: "a", to: "b" }],
	version: 1,
};

function createPlanMessages(): LhMessage[] {
	const turn: LhMessage[] = [
		{
			id: "m_plan",
			role: "assistant",
			api: "openai-completions",
			provider: "fixture",
			model: "fixture",
			timestamp: 1,
			stopReason: "toolUse",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			content: [
				{ type: "text", text: "Here is the session plan." },
				{ type: "toolCall", id: "call_plan", name: "plan_init", arguments: { tree: TREE } as never },
			],
		},
		{
			id: "r_plan",
			role: "toolResult",
			toolCallId: "call_plan",
			toolName: "plan_init",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true, tree: TREE } as never,
			isError: false,
			timestamp: 2,
		},
	];
	return [...turn, ...planBlocksFor([], turn, TREE, turn)];
}

test("the Plan tool opens the plan popup; Close and Escape close it, the canvas never does", async () => {
	const messages = createPlanMessages();
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, {
		ResizeObserver: class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	});
	let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		fixture = await mountPluginChrome(
			{ activate() {} },
			<Chat chatId="one" title="Plan popup" initialMessages={messages} />,
			{
				strictMode: true,
				pathname: "/chat/one",
				prepareDom(dom) {
					const prototype = dom.window.HTMLElement.prototype;
					const saved = [
						[dom.window, "location"],
						[dom.window, "localStorage"],
						[prototype, "getAnimations"],
						[prototype, "offsetWidth"],
					].map(([object, key]) => ({
						object: object as object,
						key: key as string,
						descriptor: Object.getOwnPropertyDescriptor(object, key as string),
					}));
					const values = new Map<string, string>();
					Object.defineProperty(dom.window, "location", {
						configurable: true,
						value: new URL("http://fixture/chat/one"),
					});
					Object.defineProperty(dom.window, "localStorage", {
						configurable: true,
						value: {
							getItem: (key: string) => values.get(key) ?? null,
							setItem: (key: string, value: string) => values.set(key, value),
							removeItem: (key: string) => values.delete(key),
						},
					});
					Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
					Object.defineProperty(prototype, "offsetWidth", {
						configurable: true,
						get() {
							return this.clientWidth;
						},
					});
					return () => {
						for (const { object, key, descriptor } of saved) {
							if (descriptor) Object.defineProperty(object, key, descriptor);
							else Reflect.deleteProperty(object, key);
						}
					};
				},
				fetch: async (input) => {
					const url = String(input);
					if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
					if (url === "/api/settings") return Response.json({});
					if (url === "/api/chats/one") return Response.json({ id: "one", messages });
					if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
					if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
					assert.fail(`Unexpected fixture request: ${url}`);
				},
			},
		);

		const doc = fixture.document;
		const tool = () => doc.querySelector<HTMLButtonElement>('[data-testid="session-tool-plan"]')!;
		const allTools = () => doc.querySelector<HTMLButtonElement>('[data-testid="session-tools-all"]')!;
		const popup = () => doc.querySelector<HTMLElement>('[data-testid="plan-popup"]');
		const closeBtn = () => doc.querySelector<HTMLButtonElement>('[data-testid="plan-popup-close"]');
		const planBlock = () => doc.querySelector<HTMLButtonElement>('[data-testid="plan-block-full"]');
		const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });

		// 1. The capsule offers Plan inside the transcript a cover makes inert.
		assert.ok(tool(), "the Plan tool should render when a plan exists");
		assert.equal(tool().disabled, false);
		assert.equal(popup(), null, "plan-popup should be absent initially");

		// 2. The tool opens the plan over its own button; Close returns to All tools.
		await fixture.click(tool());
		assert.ok(popup(), "clicking Plan should mount plan-popup");
		assert.ok(tool().closest("[inert]"), "the capsule is covered while Plan is open");
		assert.ok(closeBtn(), "plan-popup-close button should be present");
		await fixture.click(closeBtn()!);
		await settle();
		assert.equal(popup(), null, "clicking plan-popup-close should close plan-popup");
		assert.equal(doc.activeElement === allTools(), true, "closing returns to All tools");

		// 3. The panel's Plan tile opens it too, and the panel closes.
		await fixture.click(allTools());
		await fixture.click(doc.querySelector<HTMLButtonElement>('[data-testid="session-tool-tile-plan"]')!);
		assert.ok(popup());
		assert.equal(doc.querySelector('[data-testid="session-tools-panel"]'), null);
		await fixture.click(closeBtn()!);
		await settle();

		// The full canvas and its overlays never act as a backdrop dismiss target.
		await fixture.click(planBlock()!);
		assert.ok(popup(), "PlanBlock should reopen plan-popup");
		const canvas = popup()!.querySelector<HTMLElement>('[data-plan-viewport]')!;
		assert.ok(canvas);
		await fixture.click(canvas);
		assert.ok(popup(), "blank canvas click should not close Plan");
		await fixture.click(popup()!.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')!);
		assert.ok(popup(), "zooming should not close Plan");
		await fixture.click(popup()!);
		assert.ok(popup(), "even a click on the frame itself does not dismiss Plan");

		// Escape closes popup.
		const escapeEvent = new window.Event("keydown", { bubbles: true, cancelable: true });
		Object.defineProperty(escapeEvent, "key", { value: "Escape" });
		await act(async () => {
			doc.body.dispatchEvent(escapeEvent);
		});
		assert.equal(popup(), null, "Escape should close plan-popup");
	} finally {
		await fixture?.close();
		if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver);
		else Reflect.deleteProperty(globalThis, "ResizeObserver");
	}
});
