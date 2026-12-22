import React, { act, useRef } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import test from "node:test";
import { ChatHeading, FloatingTitleField } from "../components/chat-heading.tsx";
import { useInteractionLayers } from "../components/interaction-layers.tsx";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import type { StudyGroupView } from "../components/study-group.ts";
import { useChatTitle } from "../components/use-chat-title.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

async function setup({ group = null, ok = true }: { group?: StudyGroupView | null; ok?: boolean } = {}) {
	const puts: string[] = [];
	const scrolled: string[] = [];
	const focused: (FocusOptions | undefined)[] = [];
	const selected: Element[] = [];
	function Page() {
		const scope = useRef<HTMLDivElement>(null);
		const titleState = useChatTitle({ chatId: "one", title: "Derivatives", controller: useInteractionLayers(), sessionFindScopeRef: scope });
		return <>
			<KeyboardShortcuts />
			<div ref={scope}>
				<ChatHeading titleState={titleState} group={group} className="" />
				<textarea data-testid="composer" />
				<FloatingTitleField titleState={titleState} />
			</div>
		</>;
	}
	const fixture = await mountPluginChrome({ activate() {} }, <Page />, {
		pathname: "/chat/one",
		prepareDom(dom) {
			const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
			const localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: localStorage });
			Object.defineProperty(globalThis, "localStorage", { configurable: true, value: localStorage });
			const prototype = dom.window.HTMLElement.prototype;
			Object.assign(prototype, { scrollIntoView() { scrolled.push("scrollIntoView"); }, scrollTo() { scrolled.push("scrollTo"); }, select(this: Element) { selected.push(this); } });
			const focus = prototype.focus;
			prototype.focus = function (options?: FocusOptions) { focused.push(options); focus.call(this, options); };
			return () => {
				prototype.focus = focus;
				if (saved) Object.defineProperty(globalThis, "localStorage", saved); else Reflect.deleteProperty(globalThis, "localStorage");
			};
		},
		fetch: async (input, init) => {
			assert.equal(String(input), "/api/chats/one");
			assert.equal(init?.method, "PUT");
			puts.push((JSON.parse(String(init?.body)) as { title: string }).title);
			return Response.json({}, { status: ok ? 200 : 500 });
		},
	});
	const doc = fixture.document;
	const get = (selector: string) => { const element = doc.querySelector<HTMLElement>(selector); assert.ok(element, selector); return element; };
	const fields = () => [...doc.querySelectorAll<HTMLInputElement>('[aria-label="Session title"]')];
	const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
	const key = async (element: Element, name: string) => {
		const event = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: name, code: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false });
		await act(async () => { element.dispatchEvent(event); });
		await settle();
		return event;
	};
	return {
		doc, puts, scrolled, focused, selected, get, fields, key, settle,
		heading: () => get("h1#chat-title"),
		button: () => get("[data-chat-title]"),
		composer: () => get('[data-testid="composer"]'),
		focus: (element: HTMLElement) => act(async () => { element.focus(); }),
		open: async () => { await fixture.click(get("[data-chat-title]")); return fields()[0]!; },
		type: (value: string) => act(async () => {
			// Linkedom inputs have no native value tracking for React to observe.
			const field = fields()[0]!;
			const props = Object.entries(field).find(([key]) => key.startsWith("__reactProps"))![1] as React.ComponentProps<"input">;
			props.onChange!({ target: { value } } as React.ChangeEvent<HTMLInputElement>);
		}),
		blur: async () => { await act(async () => { fields()[0]!.dispatchEvent(new window.Event("focusout", { bubbles: true })); }); await settle(); },
		close: () => fixture.close(),
	};
}

test("a click opens the field inside the heading; Enter saves, Esc discards and both return to the title", async () => {
	const f = await setup();
	try {
		const heading = f.heading();
		let field = await f.open();
		assert.equal(f.heading() === heading && heading.contains(field), true, "the heading and its id stay mounted");
		assert.equal(field.value, "Derivatives");
		assert.equal(f.doc.activeElement === field && f.selected.at(-1) === field, true, "typing replaces the whole title");
		await f.type("Limits");
		assert.equal((await f.key(field, "Enter")).defaultPrevented, true);
		assert.deepEqual(f.puts, ["Limits"]);
		assert.equal(heading.textContent, "Limits");
		assert.equal(f.doc.activeElement === f.button(), true);

		field = await f.open();
		await f.type("Discarded");
		assert.equal((await f.key(field, "Escape")).defaultPrevented, true);
		assert.deepEqual(f.puts, ["Limits"]);
		assert.equal(heading.textContent, "Limits");
		assert.equal(f.doc.activeElement === f.button(), true);
	} finally { await f.close(); }
});

test("blur saves and leaves focus where the learner clicked; an empty or failed rename keeps the title", async () => {
	const f = await setup();
	try {
		await f.open();
		await f.type("Limits");
		await f.focus(f.composer());
		await f.blur();
		assert.deepEqual(f.puts, ["Limits"]);
		assert.equal(f.doc.activeElement === f.composer(), true);
		await f.open();
		await f.type("  ");
		await f.blur();
		assert.deepEqual(f.puts, ["Limits"]);
		assert.equal(f.heading().textContent, "Limits");
	} finally { await f.close(); }
	const refused = await setup({ ok: false });
	const { error } = console;
	console.error = () => {};
	try {
		const field = await refused.open();
		await refused.type("Limits");
		await refused.key(field, "Enter");
		assert.equal(refused.heading().textContent, "Derivatives");
	} finally { console.error = error; await refused.close(); }
});

test("F2 from the composer opens one floating field without scrolling, and Enter or Esc returns to the composer", async () => {
	const f = await setup();
	try {
		for (const [name, puts] of [["Escape", []], ["Enter", ["Limits"]]] as const) {
			await f.focus(f.composer());
			f.focused.length = 0;
			await f.key(f.composer(), "F2");
			const [field] = f.fields();
			assert.equal(f.get('[data-testid="floating-title"]').contains(field!), true);
			assert.equal(f.heading().textContent, "Derivatives", "the heading keeps its title");
			assert.equal(f.doc.activeElement === field, true);
			await f.type("Limits");
			await f.key(field!, "F2");
			assert.equal(f.fields().length, 1, "F2 while renaming does nothing");
			assert.equal(f.fields()[0] === field && field!.value === "Limits", true);
			await f.key(field!, name);
			assert.deepEqual(f.puts, puts);
			assert.equal(f.fields().length, 0);
			assert.equal(f.doc.activeElement === f.composer(), true);
			assert.deepEqual(f.focused, [{ preventScroll: true }, { preventScroll: true }]);
		}
		assert.deepEqual(f.scrolled, []);
	} finally { await f.close(); }
});

test("F2 does not open a second field beside the inline one", async () => {
	const f = await setup();
	try {
		const field = await f.open();
		await f.key(field, "F2");
		assert.equal(f.fields().length, 1);
		assert.equal(f.doc.querySelector('[data-testid="floating-title"]') === null, true);
	} finally { await f.close(); }
});

test("a rename made in the sidebar reaches the heading, only for this chat", async () => {
	const f = await setup();
	try {
		const renamed = (id: string, title: string) => act(async () => { window.dispatchEvent(new CustomEvent("lh:chat-renamed", { detail: { id, title } })); });
		await renamed("two", "Other");
		assert.equal(f.heading().textContent, "Derivatives");
		await renamed("one", "From the sidebar");
		assert.equal(f.heading().textContent, "From the sidebar");
		assert.equal((await f.open()).value, "From the sidebar");
	} finally { await f.close(); }
});

test("a topic chat shows one Topics row under its title, with the missing neighbour turned off", async () => {
	const f = await setup({ group: { name: "Calculus exam", index: 2, total: 2, prevId: "limits" } });
	try {
		assert.equal(f.doc.querySelectorAll('nav[aria-label="Topics"]').length, 1);
		assert.equal(f.get('nav[aria-label="Topics"]').textContent, "Calculus exam · Topic 2 of 2");
		assert.equal(f.get('[aria-label="Previous topic"]').getAttribute("href"), "/chat/limits");
		assert.equal(f.get('[aria-label="Next topic"]').getAttribute("aria-disabled"), "true");
	} finally { await f.close(); }
});
