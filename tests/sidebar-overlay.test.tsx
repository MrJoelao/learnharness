import React, { act, useRef } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { SIDEBAR_AUTOCLOSE, SidebarOverlayLayer, SidebarProvider, useSidebar } from "../components/sidebar.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";

const STORAGE_KEY = "lh:sidebar-open";
let dom: ReturnType<typeof parseHTML>;
let root: Root;
let store: Map<string, string>;
let restore: () => void;
let sidebar!: ReturnType<typeof useSidebar>;

function Probe() {
	sidebar = useSidebar();
	const ref = useRef<HTMLElement>(null);
	return (
		<>
			<button data-testid="toggle" onClick={sidebar.toggle}>toggle</button>
			<aside ref={ref} data-testid="aside"><button data-testid="inside">inside</button></aside>
			<main data-testid="main"><button>page</button></main>
			{sidebar.narrow && sidebar.open && <SidebarOverlayLayer rootRef={ref} close={sidebar.close} />}
		</>
	);
}

const resizeTo = async (width: number) => {
	await act(async () => {
		Object.assign(dom.window, { innerWidth: width });
		dom.window.dispatchEvent(new dom.window.Event("resize"));
	});
};
const mount = async (width: number, saved?: "0" | "1") => {
	if (saved) store.set(STORAGE_KEY, saved);
	Object.assign(dom.window, { innerWidth: width });
	await act(async () => {
		root.render(<InteractionLayersProvider><SidebarProvider><Probe /></SidebarProvider></InteractionLayersProvider>);
	});
};

beforeEach(() => {
	dom = parseHTML('<html><body><div id="root"></div></body></html>');
	store = new Map();
	const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
	const style = () => ({ display: "block", visibility: "visible", position: "static", overflow: "visible", paddingLeft: "0px", paddingRight: "0px", marginLeft: "0px", marginRight: "0px", borderLeftWidth: "0px", borderRightWidth: "0px" });
	const globals = {
		React, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element,
		Node: dom.window.Node, MutationObserver: dom.window.MutationObserver, CustomEvent: dom.window.CustomEvent,
		localStorage, getComputedStyle: style, IS_REACT_ACT_ENVIRONMENT: true,
	};
	Object.assign(dom.window, { localStorage, getComputedStyle: style });
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	restore = () => {
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	let active: Element | null = dom.document.body;
	Object.defineProperty(dom.document, "activeElement", { configurable: true, get: () => active });
	dom.window.HTMLElement.prototype.focus = function () { active = this; };
	root = createRoot(dom.document.querySelector("#root")!);
});
afterEach(async () => {
	await act(async () => root.unmount());
	restore();
});

describe("narrow sidebar overlay", () => {
	it("is closed by default below the breakpoint even with a saved open preference", async () => {
		await mount(SIDEBAR_AUTOCLOSE - 1, "1");
		assert.equal(sidebar.narrow, true);
		assert.equal(sidebar.open, false);
	});

	it("toggles in memory only and never rewrites the saved desktop preference", async () => {
		await mount(390, "1");
		await act(async () => sidebar.toggle());
		assert.equal(sidebar.open, true);
		await act(async () => sidebar.toggle());
		assert.equal(sidebar.open, false);
		assert.equal(store.get(STORAGE_KEY), "1");
	});

	it("restores the saved preference at exactly the breakpoint", async () => {
		await mount(390, "1");
		await resizeTo(SIDEBAR_AUTOCLOSE);
		assert.equal(sidebar.narrow, false);
		assert.equal(sidebar.open, true);
		await resizeTo(SIDEBAR_AUTOCLOSE - 1);
		assert.equal(sidebar.open, false);
	});

	it("honours a saved closed preference at desktop width", async () => {
		await mount(1440, "0");
		assert.equal(sidebar.open, false);
		await act(async () => sidebar.toggle());
		assert.equal(sidebar.open, true);
		assert.equal(store.get(STORAGE_KEY), "1");
	});

	it("closes on backdrop tap", async () => {
		await mount(390);
		await act(async () => sidebar.toggle());
		const backdrop = dom.document.querySelector('[data-testid="sidebar-backdrop"]') as HTMLElement | null;
		assert.ok(backdrop);
		assert.match(backdrop.className, /lh-scrim/);
		await act(async () => backdrop.click());
		assert.equal(sidebar.open, false);
		assert.equal(dom.document.querySelector('[data-testid="sidebar-backdrop"]'), null);
	});

	it("closes on Escape while it owns the top layer", async () => {
		await mount(390);
		await act(async () => sidebar.toggle());
		await act(async () => {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key: "Escape" });
			dom.document.dispatchEvent(event);
		});
		assert.equal(sidebar.open, false);
	});

	it("moves focus inside, makes the page behind inert, and restores focus to the toggle on close", async () => {
		await mount(390);
		const toggle = dom.document.querySelector<HTMLElement>('[data-testid="toggle"]')!;
		toggle.focus();
		await act(async () => toggle.click());
		const main = dom.document.querySelector('[data-testid="main"]')!;
		assert.equal(dom.document.activeElement, dom.document.querySelector('[data-testid="inside"]'));
		assert.equal(main.hasAttribute("inert"), true);
		assert.equal(dom.document.querySelector('[data-testid="sidebar-backdrop"]')?.hasAttribute("inert"), false);
		await act(async () => {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key: "Escape" });
			dom.document.dispatchEvent(event);
		});
		assert.equal(main.hasAttribute("inert"), false);
		assert.equal(dom.document.activeElement, toggle);
	});

	it("does not reopen a previously open overlay after resizing wide and back to narrow", async () => {
		await mount(390);
		await act(async () => sidebar.toggle());
		assert.equal(sidebar.open, true);
		await resizeTo(1440);
		await resizeTo(390);
		assert.equal(sidebar.narrow, true);
		assert.equal(sidebar.open, false);
	});
});
