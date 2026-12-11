import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import { PluginsContext } from "../components/plugins.tsx";
import { PluginsPage, type PluginsView } from "../components/settings/plugins/plugins-page.tsx";
import type { FrontendPlugin, PluginSnapshot } from "../components/plugin-manager.ts";

(globalThis as Record<string, unknown>).React = React;

function plugin(id: string, name: string, origin: "core" | "community", extra: { author?: string; description?: string; repository?: string } = {}): FrontendPlugin {
	const { repository, ...manifest } = extra;
	return {
		info: { id, origin, enabled: true, status: "active", revision: "1", ...(repository ? { repository } : {}), manifest: { id, name, version: "1.0.0", ...manifest } },
		phase: "active", views: [], actions: [], placements: [], actionBusy: [],
	} as unknown as FrontendPlugin;
}

const offer = (id: string, name: string) => ({ listing: { id, name, author: "Fixture", description: `${name} listing`, repository: `fixture/${id}`, releases: [] }, release: null, action: null, uninstallable: false });
const PLUGINS = [
	plugin("zeta", "Zeta Core", "core", { description: "A core plugin" }),
	plugin("beta", "Beta Community", "community", { author: "Ann", description: "Community beta", repository: "fixture/beta" }),
	plugin("alpha", "Alpha Core", "core", { author: "Bob" }),
];

let root: Root;
let restore: () => void;
let catalogReads: number;
const defaultCatalog = async () => Response.json({ offers: [offer("beta", "Beta Community"), offer("gamma", "Gamma Available")] });
const defaultStore = async () => Response.json({ repositories: [], plugins: [] });
let catalogHandler = defaultCatalog;
let storeHandler = defaultStore;
const saved = new Map<string, PropertyDescriptor | undefined>();

beforeEach(async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.assign(dom.document, { oninput: null });
	catalogReads = 0;
	catalogHandler = defaultCatalog;
	storeHandler = defaultStore;
	for (const [key, value] of Object.entries({
		window: dom.window, self: dom.window, document: dom.document, Element: dom.window.Element, Node: dom.window.Node, HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement, Event: dom.window.Event, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string) => {
			if (url === "/api/plugin-catalog") { catalogReads++; return catalogHandler(); }
			if (url === "/api/plugins/store") return storeHandler();
			return Response.json({ readme: null });
		},
	})) {
		saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	restore = () => { for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } };
	// React detects native input support when react-dom/client first loads, so it must load after the DOM exists.
	const { createRoot } = await import("react-dom/client");
	const proto = dom.window.HTMLElement.prototype as unknown as { focus: (this: HTMLElement) => void };
	let active: Element | null = null;
	proto.focus = function focus(this: HTMLElement) { active = this; };
	Object.defineProperty(dom.document, "activeElement", { configurable: true, get: () => active });
	root = createRoot(document.getElementById("root")!);
});

afterEach(async () => { await act(async () => root.unmount()); restore(); });

async function show(communityEnabled: boolean, calls: boolean[] = [], target: PluginsView = { view: "list" }, extra: Record<string, unknown> = {}) {
	const snapshot = { plugins: PLUGINS, codeBlocks: [], toolRenderers: [], directory: "", conflicts: [], loading: false, refreshing: false, communityEnabled, ...extra } as unknown as PluginSnapshot;
	const manager = { setEnabled: async () => {}, setCommunityEnabled: async (enabled: boolean) => { calls.push(enabled); }, refresh: async () => {} };
	await act(async () => root.render(<PluginsContext.Provider value={{ manager, snapshot, uiStore: null } as never}><PluginsPage target={target} /></PluginsContext.Provider>));
}
const q = (selector: string) => document.querySelector<HTMLElement>(selector);
const click = async (selector: string) => { const element = q(selector); assert.ok(element, selector); await act(async () => { element.click(); }); };
const rows = () => [...document.querySelectorAll('[data-testid="plugins-installed-list"] > div > [data-testid^="plugin-"]')].map(node => node.getAttribute("data-testid"));
const filter = (value: string) => `[data-testid="plugins-filter"] [data-option-value="${value}"]`;

it("Installed is the default and lists core and community plugins alphabetically", async () => {
	await show(true);
	assert.equal(q(`${filter("installed")}`)?.getAttribute("aria-checked"), "true");
	assert.deepEqual(rows(), ["plugin-alpha", "plugin-beta", "plugin-zeta"]);
	assert.ok(q('[data-testid="plugin-alpha"]')!.textContent!.includes("v1.0.0 · Bob"));
	assert.equal(q('[data-testid="plugin-alpha"]')!.textContent!.includes("Community"), false);
	assert.equal(q('[data-testid="plugin-zeta"]')!.textContent!.includes("Community"), false);
	assert.ok(q('[data-testid="plugin-beta"]')!.textContent!.includes("Community"));
	assert.equal(q('[data-testid="plugins-restricted-banner"]'), null);
	assert.equal(catalogReads, 0);
});

it("search filters the active view by name, author, description and id", async () => {
	await show(true);
	const search = async (value: string) => {
		const input = q('input[aria-label="Search plugins"]') as HTMLInputElement;
		await act(async () => {
			// Bypass React's programmatic-value tracker, like a native edit.
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
	};
	await search("ANN");
	assert.deepEqual(rows(), ["plugin-beta"]);
	await search("core plugin");
	assert.deepEqual(rows(), ["plugin-zeta"]);
	await search("alpha");
	assert.deepEqual(rows(), ["plugin-alpha"]);
	await search("nothing");
	assert.match(q('[data-testid="section-plugins"]')!.textContent!, /No plugins match\./);
});

it("a row opens the detail with a breadcrumb, while the toggle does not", async () => {
	await show(true);
	await click('[data-testid="plugin-alpha"] [role="switch"]');
	assert.equal(q('[data-testid="plugins-breadcrumb"]'), null);
	assert.equal(q('[data-testid="plugin-alpha"] button [role="switch"]'), null, "the toggle is not nested in a button");
	await click('[data-testid="plugin-alpha"] button');
	assert.equal(q('[data-testid="plugins-breadcrumb"]')?.textContent, "Plugins/Alpha Core");
	await click('[data-testid="plugins-breadcrumb-root"]');
	assert.ok(q('[data-testid="plugins-installed-list"]'));
});

it("restricted mode shows a banner, dims community rows and disables their toggle", async () => {
	const calls: boolean[] = [];
	await show(false, calls);
	const banner = q('[data-testid="plugins-restricted-banner"]')!;
	assert.ok(banner.textContent!.includes("Restricted mode is on. Community plugins are turned off."));
	assert.ok(banner.textContent!.includes("Exiting restricted mode resumes any plugins you previously enabled."));
	assert.ok(q('[data-testid="plugin-beta"]')!.className.includes("opacity-60"));
	assert.equal(q('[data-testid="plugin-beta"] [role="switch"]')!.hasAttribute("disabled"), true);
	assert.equal(q('[data-testid="plugin-alpha"]')!.className.includes("opacity-60"), false);
	assert.equal(q('[data-testid="plugin-alpha"] [role="switch"]')!.hasAttribute("disabled"), false);
	await click(filter("available"));
	assert.ok(q('[data-testid="plugins-restricted-banner"]'));
	assert.equal(q('[data-testid="plugins-available-list"]'), null);
	assert.equal(catalogReads, 0, "the catalog is not fetched in restricted mode");
	await act(async () => { [...document.querySelectorAll("button")].find(button => button.textContent === "Exit restricted mode")!.click(); });
	assert.deepEqual(calls, [true]);
});

it("Available lists only entries that are not installed and opens the catalog detail", async () => {
	await show(true);
	await click(filter("available"));
	await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
	assert.equal(catalogReads, 1);
	assert.equal(q('[data-testid="plugin-available-beta"]'), null, "installed community plugins are not offered");
	assert.ok(q('[data-testid="community-plugin-credit"]'));
	assert.equal(q('[data-testid="plugin-available-gamma"] [role="switch"]'), null);
	await click('[data-testid="plugin-available-gamma"] button');
	assert.equal(q('[data-testid="plugins-breadcrumb"]')?.textContent, "Plugins/Gamma Available");
	assert.ok(q('[data-testid="plugin-catalog-detail"]'));
	await click('[data-testid="plugins-breadcrumb-root"]');
	assert.ok(q('[data-testid="section-plugins"]'));
});

it("Advanced opens from the list with its four blocks in order, and the breadcrumb root returns to the list", async () => {
	await show(true);
	const advancedButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Advanced");
	assert.ok(advancedButton, "Advanced button on the list");
	await act(async () => { advancedButton.click(); });
	assert.equal(q('[data-testid="plugins-breadcrumb"]')?.textContent, "Plugins/Advanced");
	const advanced = q('[data-testid="section-plugins-advanced"]')!;
	assert.ok(advanced, "Advanced section renders");
	const text = advanced.textContent!;
	const order = ["Restricted mode", "Plugin repositories", "Build a plugin", "Manual installation"].map(label => text.indexOf(label));
	assert.ok(order.every(index => index >= 0), "all four blocks render");
	assert.deepEqual(order, [...order].sort((a, b) => a - b), "blocks render in order");
	assert.ok(q('[data-testid="plugin-repositories"]'));
	assert.ok(q('[data-testid="plugin-authoring-help"] [data-testid="download-plugin-authoring"]'));
	assert.ok(q('[data-testid="plugin-install-help"]'));
	assert.equal(q('[data-testid="section-plugins"]'), null, "the list is not rendered under Advanced");
	await click('[data-testid="plugins-breadcrumb-root"]');
	assert.equal(q('[data-testid="plugins-breadcrumb"]'), null);
	assert.ok(q('[data-testid="plugins-installed-list"]'), "root returns to the list");
});

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const deferred = () => { let resolve!: (response: Response) => void; const promise = new Promise<Response>(done => { resolve = done; }); return { promise, resolve }; };
const GAMMA = '[data-testid="plugin-catalog-detail"]';

it("a catalog entry does not bounce to the list while its own source is still loading", async () => {
	const website = deferred();
	catalogHandler = () => website.promise;
	await show(true, [], { view: "catalog", key: "catalog:gamma" });
	await settle();
	assert.equal(q('[data-testid="section-plugins"]'), null, "the repositories store answering first does not leave the catalog view");
	assert.match(q('[data-testid="plugins-page"]')!.textContent!, /Loading community plugins…/);
	await act(async () => { website.resolve(await defaultCatalog()); });
	await settle();
	assert.ok(q(GAMMA), "the entry shows once the website catalog answers");
});

it("a repository entry waits for the repositories store, not the website catalog", async () => {
	const store = deferred();
	storeHandler = () => store.promise;
	await show(true, [], { view: "catalog", key: "repository:default:repo" });
	await settle();
	assert.equal(q('[data-testid="section-plugins"]'), null, "the website catalog answering first does not leave the catalog view");
	await act(async () => { store.resolve(Response.json({ repositories: [], plugins: [] })); });
	await settle();
	assert.ok(q('[data-testid="section-plugins"]'), "a settled source without the entry returns to the list");
});

it("a failing source shows its error and Refresh inside the catalog view", async () => {
	let fail = true;
	catalogHandler = async () => fail ? Response.json({ error: "Catalog unavailable" }, { status: 503 }) : defaultCatalog();
	await show(true, [], { view: "catalog", key: "catalog:gamma" });
	await settle();
	assert.equal(q('[data-testid="section-plugins"]'), null);
	assert.match(q('[data-testid="plugins-page"] [role="alert"]')!.textContent!, /Catalog unavailable/);
	fail = false;
	await click('[data-testid="plugins-page"] [role="alert"] button');
	await settle();
	assert.ok(q(GAMMA), "Refresh retries and shows the entry");
});

it("the catalog is fetched once across Available, an entry and back", async () => {
	await show(true);
	await click(filter("available"));
	await settle();
	await click('[data-testid="plugin-available-gamma"] button');
	await click('[data-testid="plugins-breadcrumb-root"]');
	await settle();
	assert.equal(q(filter("available"))?.getAttribute("aria-checked"), "true");
	assert.ok(q('[data-testid="plugin-available-gamma"] button'));
	assert.equal(document.activeElement, q('[data-row-key="catalog:gamma"]'));
	assert.equal(catalogReads, 1);
});

it("Available shows a loading line under a partial list and the empty copy when nothing is offered", async () => {
	const store = deferred();
	storeHandler = () => store.promise;
	await show(true);
	await click(filter("available"));
	await settle();
	const available = q('[data-testid="plugins-available-list"]')!;
	assert.ok(available.querySelector('[data-testid="plugin-available-gamma"]'));
	assert.match(available.textContent!, /Loading community plugins…/);
	assert.doesNotMatch(available.textContent!, /No plugins available\./);
	await act(async () => { store.resolve(Response.json({ repositories: [], plugins: [] })); });
	await settle();
	assert.doesNotMatch(q('[data-testid="plugins-available-list"]')!.textContent!, /Loading community plugins…/);
});

it("Available says no plugins are available when the sources are empty", async () => {
	catalogHandler = async () => Response.json({ offers: [] });
	await show(true);
	await click(filter("available"));
	await settle();
	assert.match(q('[data-testid="plugins-available-list"]')!.textContent!, /No plugins available\./);
});

it("Available shows the loading status while community mode is changing", async () => {
	await show(true, [], { view: "list" }, { communityChanging: true });
	await click(filter("available"));
	assert.equal(q('[data-testid="plugins-available-list"]'), null);
	assert.match(q('[data-testid="section-plugins"]')!.textContent!, /Loading community plugins…/);
	assert.equal(catalogReads, 0);
});

const disabled = (selector: string) => q(selector)!.hasAttribute("disabled");
const uninstallButton = () => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="section-plugin-beta"] button')].find(button => button.textContent === "Uninstall")!;

it("a community plugin's detail in restricted mode disables its toggle and Uninstall and says why", async () => {
	await show(false, [], { view: "detail", id: "beta" }, { catalogRemovableIds: ["beta"] });
	assert.equal(disabled('[data-testid="section-plugin-beta"] [role="switch"]'), true);
	assert.equal(uninstallButton().hasAttribute("disabled"), true);
	assert.match(q('[data-testid="section-plugin-beta"]')!.textContent!, /Exit restricted mode to change or uninstall this plugin\./);
});

it("the detail page hides Uninstall when the server cannot remove the plugin", async () => {
	await show(true, [], { view: "detail", id: "beta" }, { catalogRemovableIds: [] });
	assert.equal(uninstallButton(), undefined);
	await show(true, [], { view: "detail", id: "beta" }, { catalogRemovableIds: ["beta"] });
	assert.ok(uninstallButton());
});

it("a community plugin's detail is editable outside restricted mode, and a core plugin's detail is never restricted", async () => {
	await show(true, [], { view: "detail", id: "beta" });
	assert.equal(disabled('[data-testid="section-plugin-beta"] [role="switch"]'), false);
	assert.doesNotMatch(q('[data-testid="section-plugin-beta"]')!.textContent!, /Exit restricted mode/);
	await show(false, [], { view: "detail", id: "alpha" });
	assert.equal(disabled('[data-testid="section-plugin-alpha"] [role="switch"]'), false);
	assert.doesNotMatch(q('[data-testid="section-plugin-alpha"]')!.textContent!, /Exit restricted mode/);
});

it("the detail page shows the snapshot error and this plugin's catalog operation error", async () => {
	await show(true, [], { view: "detail", id: "beta" }, { error: "Plugin discovery failed", catalogOperation: { id: "beta", phase: "error", message: "Could not uninstall Beta Community: it is still stopping." } });
	const alerts = [...document.querySelectorAll('[data-testid="section-plugin-beta"] [role="alert"]')].map(node => node.textContent);
	assert.ok(alerts.includes("Plugin discovery failed"));
	assert.ok(alerts.includes("Could not uninstall Beta Community: it is still stopping."));
	await show(true, [], { view: "detail", id: "beta" }, { catalogOperation: { id: "other", phase: "error", message: "Could not uninstall Other." } });
	assert.doesNotMatch(q('[data-testid="section-plugin-beta"]')!.textContent!, /Could not uninstall Other/);
});

it("no restricted banner shows while the first response is loading", async () => {
	await show(undefined as unknown as boolean, [], { view: "list" }, { loading: true });
	assert.equal(q('[data-testid="plugins-restricted-banner"]'), null);
	await show(false);
	assert.ok(q('[data-testid="plugins-restricted-banner"]'));
});

it("moving to a view focuses its heading, and the breadcrumb returns focus to the originating row", async () => {
	await show(true);
	await click('[data-testid="plugin-beta"] button');
	assert.equal(document.activeElement, q("h2"));
	assert.equal(q("h2")!.getAttribute("tabindex"), "-1");
	await click('[data-testid="plugins-breadcrumb-root"]');
	assert.equal(document.activeElement, q('[data-testid="plugin-beta"] button'));
});

it("a plugin that vanishes while its detail is open returns to the list with focus on search", async () => {
	await show(true);
	await click('[data-testid="plugins-installed-list"] [data-testid="plugin-beta"] button');
	await show(true, [], { view: "detail", id: "beta" }, { plugins: PLUGINS.filter(entry => entry.info.id !== "beta") });
	await settle();
	assert.equal(document.activeElement, q('input[aria-label="Search plugins"]'));
});

it("the search query survives a round trip through a catalog entry", async () => {
	await show(true);
	await click(filter("available"));
	await settle();
	const input = q('input[type="search"]') as HTMLInputElement;
	await act(async () => { Object.defineProperty(input, "value", { configurable: true, writable: true, value: "gamma" }); input.dispatchEvent(new window.Event("input", { bubbles: true })); });
	await click('[data-testid="plugin-available-gamma"] button');
	await click('[data-testid="plugins-breadcrumb-root"]');
	await settle();
	assert.equal((q('input[type="search"]') as HTMLInputElement).value, "gamma");
});

it("a target with the available filter lands on Available, and a fresh target resets to Installed", async () => {
	await show(true, [], { view: "list", filter: "available" });
	await settle();
	assert.equal(q(filter("available"))?.getAttribute("aria-checked"), "true");
	await show(true, [], { view: "list" });
	assert.equal(q(filter("installed"))?.getAttribute("aria-checked"), "true");
});

it("the Available filter shows a loading line while plugins load", async () => {
	await show(undefined as unknown as boolean, [], { view: "list", filter: "available" }, { loading: true });
	assert.match(q('[data-testid="section-plugins"]')!.textContent!, /Loading plugins…/);
});

it("row buttons have a short accessible name and a description", async () => {
	await show(true);
	const button = q('[data-testid="plugin-alpha"] button')!;
	assert.equal(button.getAttribute("aria-label"), "Alpha Core");
	assert.ok(button.getAttribute("aria-describedby"));
});
