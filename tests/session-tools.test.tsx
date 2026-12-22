import React, { act, useRef } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import test from "node:test";
import { Conversation, ConversationContent } from "../components/ai-elements/conversation.tsx";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import { usePageSurfaceLayer } from "../components/page-surface-frame.tsx";
import { findSurfaceBoundary } from "../components/plugin-surface-targets.ts";
import { SurfaceRegion, usePageSurfaceBoundary } from "../components/plugin-surfaces.tsx";
import { PluginWidgets } from "../components/plugins.tsx";
import { RightPanelRegion } from "../components/right-panel.tsx";
import { _resetSessionToolsLayoutForTest } from "../components/settings/session-tools-settings.ts";
import { NATIVE_PLAN_IDENTITY } from "../components/session-plan-opening.ts";
import { capsuleHidden, SessionTools, type SessionToolsProps } from "../components/session-tools.tsx";
import type { ReferencesSync } from "../components/sources-panel.tsx";
import { createPluginSessionActionContext } from "../src/core/plugin-view-context.ts";
import type { PluginFrontendContext, PluginTopBarMountContext, PluginSurfaceTarget, ToolLayout } from "../src/core/index.ts";
import { mountPluginChrome, pluginInfo } from "./helpers/plugin-chrome.tsx";

type Options = Partial<Pick<SessionToolsProps, "kind" | "phase" | "dormant" | "isArchived" | "planSteps">> & {
	cover?: boolean;
	sync?: ReferencesSync;
	coverage?: { coveredTokens: number; uncoveredTokens: number } | null;
	graph?: boolean;
	/** What GET /api/settings reports beside the graph switch; a promise holds every read. */
	layout?: ToolLayout;
	hold?: Promise<void>;
};

interface Log {
	plan: (Element | null)[];
	mounts: number;
	releases: number;
	runs: string[];
	focusAtRun: (Element | null)[];
	admitted: boolean;
	context?: PluginTopBarMountContext;
}

const READY: ReferencesSync = { status: "ready", references: [] };

/** The plugin an existing author wrote: an icon-only action, a refusable one and a custom control. */
function activate(ctx: PluginFrontendContext, log: Log, state: { refuse: boolean; popoverClosed: number }) {
	ctx.registerAction({ id: "draw", name: "Draw", run() { log.runs.push("draw"); log.focusAtRun.push(document.activeElement); } });
	ctx.placeAction({ id: "draw", actionId: "draw", location: "top-bar", sessions: ["teaching", "practice"], iconOnly: true });
	ctx.registerAction({
		id: "dialog", name: "Dictionary",
		run() {
			log.focusAtRun.push(document.activeElement);
			const content = document.createElement("div");
			content.append(document.createElement("input"));
			ctx.ui.openDialog({ title: "Lookup", content }, { signal: ctx.signal });
		},
	});
	ctx.placeAction({ id: "dialog", actionId: "dialog", location: "top-bar", sessions: ["teaching", "practice"] });
	ctx.registerAction({ id: "busy", name: "Refused", disabled: () => state.refuse, run() { log.runs.push("busy"); } });
	ctx.placeAction({ id: "busy", actionId: "busy", location: "top-bar", sessions: ["teaching"] });
	ctx.registerTopBarItem({
		id: "calc", label: "Calculator", width: 120, sessions: ["teaching", "practice"],
		mount(slot, context) {
			log.context = context;
			log.mounts++;
			const control = slot.ownerDocument.createElement("button");
			control.textContent = "Calculate";
			control.dataset.control = "";
			control.addEventListener("click", () => {
				const content = slot.ownerDocument.createElement("div");
				const first = slot.ownerDocument.createElement("button"), second = slot.ownerDocument.createElement("button");
				first.textContent = "First"; second.textContent = "Second";
				content.append(first, second);
				ctx.ui.openPopover(control, { title: "Keypad", content, onClose: () => { state.popoverClosed++; } }, { signal: context.signal });
			});
			slot.append(control);
			return () => { log.releases++; control.remove(); };
		},
	});
}

async function setup(options: Options = {}, { plugin = "session-notes", keymap }: { plugin?: string; keymap?: Record<string, string> } = {}) {
	const log: Log = { plan: [], mounts: 0, releases: 0, runs: [], focusAtRun: [], admitted: false };
	const state = { refuse: false, popoverClosed: 0, title: "First title" };
	_resetSessionToolsLayoutForTest();
	let target: PluginSurfaceTarget | undefined;
	let current: Options = { ...options };
	const resized: (() => void)[] = [];
	const reflowed: (() => void)[] = [];
	const frontend = {
		activate(ctx: PluginFrontendContext) {
			if (plugin === "session-notes") {
				ctx.registerAction({ id: "open-notes", name: "Open Notes", run() { log.runs.push("notes"); log.focusAtRun.push(document.activeElement); } });
				ctx.placeAction({ id: "open-notes", actionId: "open-notes", location: "top-bar", sessions: ["teaching", "practice"], iconOnly: true });
			}
			activate(ctx, log, state);
		},
	};
	function Cover() {
		const root = useRef<HTMLDivElement>(null);
		usePageSurfaceLayer({ enabled: true, rootRef: root, onClose: () => "closed" });
		return <div ref={root}><button data-testid="plan-popup-close">Close plan</button></div>;
	}
	function Harness() {
		const body = useRef<HTMLDivElement>(null), frame = useRef<HTMLDivElement>(null), panel = useRef<HTMLElement>(null);
		const refreshRef = useRef<(() => void) | null>(null);
		target = usePageSurfaceBoundary({ active: true, viewKey: "one", bodyRef: body, frameRef: frame, panelRef: panel });
		const kind = current.kind ?? "teach";
		const read = () => target && createPluginSessionActionContext({ placement: "top-bar", surface: "session", sessionId: "one", kind: kind === "teach" ? "teaching" : "practice", surfaceTarget: target }, () => ({
			sessionId: "one", kind: kind === "teach" ? "teaching" : "practice", title: state.title, messages: [], transcript: [], status: "ready", reconciliation: "ready", busy: false, compacting: false, phase: "teach", contextTokens: null, queuedSteers: [],
			composer: { text: "" }, input: { type: "text", sessionId: "one", sessionKind: "teaching", surfaceTarget: target!, channels: ["content"] },
		}));
		return <>
			<KeyboardShortcuts />
			<PluginWidgets />
			<div ref={frame} data-page-frame="">
				<div ref={body} data-page-main-body="">
					<input data-testid="composer" />
					<Conversation>
						<ConversationContent>{null}</ConversationContent>
						<SessionTools chatId="one" kind={kind} surfaceTarget={target} phase={current.phase ?? "plan"} dormant={current.dormant ?? false}
							isArchived={current.isArchived ?? false} coverageTick={0} planSteps={current.planSteps ?? 4}
							openPlan={() => { log.plan.push(document.activeElement); if (current.cover) void rerender({}); }}
							sourceDocuments={[{ sourceId: "doc", name: "a.pdf", path: "/a" }]} initialReferences={[]} referencesSync={current.sync ?? READY}
							readContext={read} captureContext={read} refreshRef={refreshRef} />
					</Conversation>
					<SurfaceRegion target={target}>{log.plan.length > 0 && current.cover && <Cover />}</SurfaceRegion>
				</div>
				<RightPanelRegion regionRef={panel} />
			</div>
		</>;
	}
	const fixture = await mountPluginChrome(frontend, <Harness />, {
		pathname: "/chat/one",
		catalogFetch: async () => Response.json({ plugins: [pluginInfo(plugin)], directory: "/in-memory-plugins" }),
		fetch: async input => {
			const url = String(input);
			if (url === "/api/settings") {
				await current.hold;
				return Response.json({ readable: true, settings: { graph: { enabled: current.graph ?? true, chunkTokens: 1000 }, ...(current.layout ? { sessionTools: current.layout } : {}) } });
			}
			if (url === "/api/chats/one") {
				return current.coverage === null ? new Response(null, { status: 404 }) : Response.json({ coverage: {
					coveredCount: 1, uncoveredCount: 1, totalMessages: 2, running: false, ...(current.coverage ?? { coveredTokens: 12, uncoveredTokens: 88 }),
				} });
			}
			return Response.json({});
		},
		prepareDom(dom) {
			const values = new Map(keymap ? [["lh:keymap", JSON.stringify(keymap)]] : []);
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: {
				getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key),
			} });
			const saved = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
			const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
			Object.assign(globalThis, { ResizeObserver: class {
				constructor(private readonly callback: () => void) {}
				observe(target: Element) {
					if (target.hasAttribute("data-session-tools-slot")) resized.push(this.callback);
					else if (target.parentElement?.getAttribute("role") === "log") reflowed.push(this.callback);
				}
				unobserve() {}
				disconnect() {}
			} });
			Object.defineProperty(globalThis, "localStorage", { configurable: true, value: dom.window.localStorage });
			return () => {
				for (const [key, descriptor] of [["ResizeObserver", saved], ["localStorage", storage]] as const) {
					if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
				}
			};
		},
	});
	const rerender = async (next: Options) => { current = { ...current, ...next }; await fixture.render(<Harness />); };
	const doc = fixture.document;
	const find = (selector: string) => doc.querySelector<HTMLElement>(selector);
	const get = (selector: string) => { const element = find(selector); assert.ok(element, selector); return element; };
	const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
	await settle();
	const panel = () => find('[data-testid="session-tools-panel"]');
	const allTools = () => get('[data-testid="session-tools-all"]');
	const key = async (element: Element, name: string, fields: Record<string, unknown> = {}) => {
		const event = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: name, code: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, ...fields });
		await act(async () => { element.dispatchEvent(event); });
		await settle();
		return event;
	};
	const click = async (element: HTMLElement, detail = 1) => {
		await act(async () => {
			element.focus();
			element.dispatchEvent(Object.assign(new window.Event("click", { bubbles: true }), { detail }));
		});
		await settle();
	};
	const pointerDown = async (element: HTMLElement) => {
		await act(async () => { element.dispatchEvent(new window.Event("pointerdown", { bubbles: true })); });
		await settle();
	};
	return {
		fixture, doc, log, state, find, get, panel, allTools, key, click, pointerDown, settle, rerender, reflowed,
		target: () => target!,
		async narrow(width: number) {
			await fixture.resize(width);
			await act(async () => { for (const notify of resized) notify(); });
		},
		open: () => click(allTools()),
		tile: (id: string) => get(`[data-session-tile="${id}"] > button`),
		tiles: () => [...doc.querySelectorAll<HTMLElement>("[data-session-tile], [data-session-control]")].map(element => element.getAttribute("data-session-tile") ?? "control"),
		capsule: () => [...get('[data-testid="session-tools"]').querySelectorAll("button")].map(button => button.getAttribute("aria-label")),
		focused: () => document.activeElement,
	};
}

test("capsuleHidden hides only after a downward scroll, away from the end and unpinned", () => {
	for (const direction of ["up", "down"] as const) for (const isAtBottom of [false, true]) for (const pinned of [false, true]) {
		assert.equal(capsuleHidden({ direction, isAtBottom, pinned }), direction === "down" && !isAtBottom && !pinned, `${direction} ${isAtBottom} ${pinned}`);
	}
});

test("the tool list follows teaching, practice, archive, dormancy and Session Notes", async () => {
	const f = await setup();
	try {
		assert.deepEqual(f.capsule(), ["Plan", "Sources", "Open Notes", "All tools"]);
		assert.equal(f.panel(), null);
		await f.narrow(120);
		assert.deepEqual(f.capsule(), ["Plan", "Sources", "All tools"], "icons leave from the last");
		await f.narrow(40);
		assert.deepEqual(f.capsule(), ["All tools"]);
		await f.narrow(900);
		await f.open();
		assert.deepEqual(f.tiles(), ["core:plan", "core:sources", "action:session-notes/open-notes", "action:session-notes/draw", "action:session-notes/dialog", "action:session-notes/busy", "control"]);
		assert.match(f.tile("core:plan").textContent!, /Plan4 steps/);
		assert.match(f.tile("core:sources").textContent!, /Sources1 source/);
		assert.equal(f.tile("action:session-notes/draw").textContent, "Draw", "an icon-only placement keeps its name in the panel");
		assert.equal(f.get('[data-testid="session-tools-phase"]').textContent, "Planning");

		await f.rerender({ kind: "practice" });
		assert.equal(f.find('[data-session-tile="core:plan"]'), null);
		assert.deepEqual(f.capsule(), ["Sources", "Open Notes", "All tools"]);
		assert.equal(f.get('[data-testid="session-tools-phase"]').textContent, "Practice");
		assert.equal(f.find('[data-testid="session-tools-mapped"]'), null);

		await f.rerender({ kind: "teach", isArchived: true, planSteps: 0 });
		assert.ok(f.tile("core:sources").hasAttribute("disabled"));
		assert.ok(f.tile("core:plan").hasAttribute("disabled"));
		assert.match(f.tile("core:plan").textContent!, /No plan yet/);

		await f.rerender({ isArchived: false, dormant: true });
		assert.equal(f.find('[data-testid="session-tools-phase"]'), null);
		assert.equal(f.find('[data-testid="session-tools-mapped"]'), null);
	} finally { await f.fixture.close(); }

	const off = await setup({}, { plugin: "fixture" });
	try {
		assert.deepEqual(off.capsule(), ["Plan", "Sources", "All tools"]);
		await off.open();
		assert.equal(off.find('[data-session-tile="action:fixture/open-notes"]'), null);
	} finally { await off.fixture.close(); }
});

test("the mapped percentage appears only with the graph on and measured tokens, and expands in place", async () => {
	const f = await setup();
	try {
		await f.open();
		const mapped = f.get('[data-testid="session-tools-mapped"]');
		assert.equal(mapped.textContent, "12% mapped");
		await f.click(mapped);
		assert.equal(mapped.getAttribute("aria-expanded"), "true");
		assert.match(f.get('[data-testid="session-tools-coverage"]').textContent!, /Uncovered88 tokens/);
		assert.ok(f.panel()!.contains(f.get('[data-testid="session-tools-coverage"]')));
	} finally { await f.fixture.close(); }

	for (const options of [{ coverage: { coveredTokens: 0, uncoveredTokens: 0 } }, { graph: false }, { coverage: null }]) {
		const none = await setup(options);
		try {
			await none.open();
			assert.equal(none.find('[data-testid="session-tools-mapped"]'), null, JSON.stringify(options));
		} finally { await none.fixture.close(); }
	}
});

test("Esc, Close and toggle-tools return to All tools; an outside click keeps its focus", async () => {
	const f = await setup();
	try {
		await f.open();
		assert.equal(f.focused(), f.tile("core:plan"), "the first enabled tile takes focus");
		await f.key(f.focused()!, "Escape");
		assert.equal(f.panel(), null);
		assert.equal(f.focused(), f.allTools());

		await f.open();
		await f.click(f.get('[aria-label="Close"]'));
		assert.equal(f.panel(), null);
		assert.equal(f.focused(), f.allTools());

		const composer = f.get('[data-testid="composer"]');
		await act(async () => { composer.focus(); });
		const opening = await f.key(composer, ".", { ctrlKey: true });
		assert.ok(f.panel(), "mod+. opens");
		assert.ok(opening.defaultPrevented);
		await f.key(f.focused()!, ".", { ctrlKey: true });
		assert.equal(f.panel(), null, "mod+. closes");
		assert.equal(f.focused(), f.allTools());

		await f.open();
		await act(async () => { composer.focus(); });
		await f.pointerDown(composer);
		assert.equal(f.panel(), null);
		assert.equal(f.focused(), composer);
	} finally { await f.fixture.close(); }
});

test("toggle-tools yields its default to a saved assignment and follows its own", async () => {
	const taken = await setup({}, { keymap: { "toggle-sidebar": "mod+." } });
	try {
		await taken.key(taken.get('[data-testid="composer"]'), ".", { ctrlKey: true });
		assert.equal(taken.panel(), null);
	} finally { await taken.fixture.close(); }
	const moved = await setup({}, { keymap: { "toggle-tools": "mod+y" } });
	try {
		await moved.key(moved.get('[data-testid="composer"]'), "y", { ctrlKey: true });
		assert.ok(moved.panel());
	} finally { await moved.fixture.close(); }
});

test("an admitted action focuses All tools before it runs and closes; a refused one keeps the panel", async () => {
	const f = await setup();
	try {
		await f.open();
		f.state.refuse = true;
		await f.click(f.tile("action:session-notes/busy"));
		assert.ok(f.panel(), "refused at click time: nothing was admitted");
		assert.deepEqual(f.log.runs, []);
		f.state.refuse = false;

		for (const [id, run] of [["action:session-notes/draw", "draw"], ["action:session-notes/open-notes", "notes"]] as const) {
			if (!f.panel()) await f.open();
			await f.click(f.tile(id));
			assert.equal(f.panel(), null, id);
			assert.equal(f.log.runs.at(-1), run);
			assert.equal(f.log.focusAtRun.at(-1), f.allTools(), "focus moved before run");
		}

		await f.open();
		await f.click(f.tile("action:session-notes/dialog"));
		assert.equal(f.panel(), null);
		assert.ok(f.find('[data-testid="plugin-dialog"], [role="dialog"]'), "the window stays open");
		await f.key(f.focused()!, "Escape");
		assert.equal(f.find('[role="dialog"]'), null);
		assert.equal(f.focused(), f.allTools());
	} finally { await f.fixture.close(); }
});

test("Sources replaces the panel, takes focus, and returns it only on Esc", async () => {
	const f = await setup();
	try {
		await f.open();
		await f.click(f.tile("core:sources"));
		assert.equal(f.panel(), null);
		const url = f.get('[data-testid="references-url-input"]');
		assert.equal(f.focused(), url);
		await f.key(url, "Escape");
		assert.equal(f.find('[data-testid="sources-panel"]'), null);
		assert.equal(f.focused(), f.allTools());

		await f.click(f.get('[data-testid="session-tool-sources"]'));
		assert.ok(f.find('[data-testid="sources-panel"]'));
		const composer = f.get('[data-testid="composer"]');
		await act(async () => { composer.focus(); });
		await f.pointerDown(composer);
		assert.equal(f.find('[data-testid="sources-panel"]'), null);
		assert.equal(f.focused(), composer);
	} finally { await f.fixture.close(); }
});

test("Tab wraps inside Sources, starting from the URL field", async () => {
	const f = await setup();
	try {
		await f.click(f.get('[data-testid="session-tool-sources"]'));
		const url = f.get('[data-testid="references-url-input"]');
		assert.equal(f.focused(), url);
		const tab = await f.key(url, "Tab", { shiftKey: true });
		assert.ok(tab.defaultPrevented);
		assert.equal(f.focused(), f.get('[data-testid="references-add-file"]'));
		await f.key(f.focused()!, "Tab", { shiftKey: true });
		assert.equal(f.focused(), url, "wraps: the disabled Add URL button is skipped both ways");
		await f.key(url, "Tab");
		assert.equal(f.focused(), f.get('[data-testid="references-add-file"]'));
	} finally { await f.fixture.close(); }
});

test("a custom control mounts once, Tab leaves it, and its popover nests one level above the panel", async () => {
	const f = await setup();
	try {
		assert.equal(f.log.mounts, 0, "controls mount only with the panel open");
		await f.open();
		await f.rerender({ phase: "teach" });
		assert.equal(f.log.mounts, 1);
		const title = (context: ReturnType<PluginTopBarMountContext["readContext"]>) => context?.surface === "session" ? context.view.title : undefined;
		const before = f.log.context!.readContext();
		f.state.title = "Second title";
		assert.equal(title(before), "First title", "a read snapshot does not change");
		assert.equal(title(f.log.context!.readContext()), "Second title");
		assert.equal(title(before), "First title");
		const control = f.get("[data-control]");
		await act(async () => { control.focus(); });
		await f.key(control, "ArrowLeft");
		assert.equal(f.focused(), control, "arrows stay with the control");
		await f.key(control, "Tab");
		assert.equal(f.focused(), f.get('[data-testid="session-tools-mapped"]'), "the last control wraps to the header");
		await f.key(f.focused()!, "Tab", { shiftKey: true });
		assert.equal(f.focused(), control);

		await f.click(control);
		const popover = f.get('[data-testid="plugin-popover"]');
		assert.ok(f.panel(), "a nested popover leaves the panel open");
		const [first, second] = [...popover.querySelectorAll("button")];
		assert.equal(f.focused(), first);
		await f.key(first!, "Tab");
		assert.equal(f.focused(), second);
		await f.key(second!, "Tab");
		assert.equal(f.focused(), first, "Tab stays in the popover");
		await f.pointerDown(second!);
		assert.ok(f.panel(), "a pointer down in the child is not outside");

		await f.key(first!, "Escape");
		assert.equal(f.find('[data-testid="plugin-popover"]'), null);
		assert.ok(f.panel(), "one level per Esc");
		assert.equal(f.focused(), control);
		await f.key(control, "Escape");
		assert.equal(f.panel(), null);
		assert.equal(f.focused(), f.allTools());
		assert.equal(f.log.releases, 1);
		assert.equal(f.log.mounts, 1);
	} finally { await f.fixture.close(); }
});

test("arrows, Home and End move between enabled tiles", async () => {
	const f = await setup({ planSteps: 0 });
	try {
		await f.open();
		assert.equal(f.focused(), f.tile("core:sources"), "the disabled Plan is skipped");
		await f.key(f.focused()!, "ArrowRight");
		assert.equal(f.focused(), f.tile("action:session-notes/open-notes"));
		await f.key(f.focused()!, "ArrowDown");
		assert.equal(f.focused(), f.tile("action:session-notes/busy"));
		await f.key(f.focused()!, "ArrowUp");
		assert.equal(f.focused(), f.tile("action:session-notes/open-notes"));
		await f.key(f.focused()!, "End");
		assert.equal(f.focused(), f.tile("action:session-notes/busy"));
		await f.key(f.focused()!, "Home");
		assert.equal(f.focused(), f.tile("core:sources"));
		await f.key(f.focused()!, "ArrowLeft");
		assert.equal(f.focused(), f.tile("core:sources"), "no wrap past a disabled first tile");
	} finally { await f.fixture.close(); }
});

test("Plan opens with All tools focused, and keyboard activation moves on to its close button", async () => {
	for (const detail of [1, 0]) {
		const f = await setup({ cover: true });
		try {
			await f.open();
			await f.click(f.tile("core:plan"), detail);
			assert.equal(f.log.plan.length, 1);
			assert.equal(f.log.plan[0], f.allTools(), "Plan records All tools as its return point");
			assert.equal(f.panel(), null);
			if (detail === 0) assert.equal(f.focused(), f.get('[data-testid="plan-popup-close"]'));
		} finally { await f.fixture.close(); }
	}
});

test("a covering surface closes the panel and Sources, and toggle-tools stays off under it", async () => {
	for (const popup of ["session-tools-panel", "sources-panel"]) {
		const f = await setup({ cover: true });
		try {
			if (popup === "sources-panel") await f.click(f.get('[data-testid="session-tool-sources"]'));
			else await f.open();
			assert.ok(f.find(`[data-testid="${popup}"]`));
			f.log.plan.push(null);
			await f.rerender({});
			await f.settle();
			assert.equal(f.find(`[data-testid="${popup}"]`), null);
			await f.key(f.doc.body, ".", { ctrlKey: true });
			assert.equal(f.panel(), null);
		} finally { await f.fixture.close(); }
	}
});

test("a pinned Plan is selected in the right panel instead of opened again", async () => {
	const f = await setup();
	try {
		const panel = findSurfaceBoundary(f.target())!.rightPanel!;
		const root = f.doc.createElement("div");
		await act(async () => { panel.add({ id: "plan-entry", title: "Plan", root, opener: null, close() {}, identity: NATIVE_PLAN_IDENTITY }); panel.hide(); });
		await f.settle();
		await f.open();
		await f.click(f.tile("core:plan"));
		assert.equal(f.log.plan.length, 0);
		assert.equal(panel.getSnapshot().visible, true);
		assert.equal(panel.getSnapshot().active, "plan-entry");
		assert.equal(f.focused()?.id, `${panel.region.id}-tab-plan-entry`);
	} finally { await f.fixture.close(); }
});

test("scrolling down hides the capsule and takes its focus; scrolling up, focus, the panel and toggle-tools bring it back", async () => {
	const f = await setup();
	try {
		const scroller = f.get('[data-testid="session-tools"]').closest("[data-page-main-body]")!.querySelector<HTMLElement>('[role="log"] > div')!;
		const box = { scrollTop: 500, scrollHeight: 2000, clientHeight: 500 };
		for (const name of ["scrollTop", "scrollHeight", "clientHeight"] as const) {
			Object.defineProperty(scroller, name, { configurable: true, get: () => box[name], set: (value: number) => { box[name] = value; } });
		}
		const scroll = async (top: number, height = box.scrollHeight) => {
			Object.assign(box, { scrollTop: top, scrollHeight: height });
			await act(async () => { scroller.dispatchEvent(new window.Event("scroll")); });
			await f.settle();
		};
		/** A width change that moves nothing fires no scroll event, only the observer. */
		const reflow = async (height: number) => {
			box.scrollHeight = height;
			await act(async () => { for (const notify of f.reflowed) notify(); });
		};
		const hidden = () => f.get('[data-testid="session-tools"]').hasAttribute("data-hidden");
		await scroll(500);
		await scroll(600);
		await scroll(300, 2600);
		assert.equal(hidden(), false, "following the end, as on opening a chat, is not the learner scrolling");
		await scroll(300, 2000);
		await scroll(400, 2400);
		assert.equal(hidden(), false, "a growing reply is not the learner scrolling");
		await reflow(3000);
		await scroll(440, 2400);
		assert.equal(hidden(), false, "undoing a reflow is not the learner scrolling");
		// The DOM fixture moves focus on focus() only, so the call is what is observed.
		let blurred = 0;
		f.allTools().blur = () => { blurred++; };
		await act(async () => { f.allTools().focus(); });
		await scroll(450);
		assert.equal(hidden(), true);
		assert.equal(blurred, 1, "the retracted capsule gives up focus");
		await scroll(350);
		assert.equal(hidden(), false);
		await scroll(420);
		await act(async () => { f.allTools().focus(); });
		assert.equal(hidden(), false, "focus shows it");
		await scroll(480);
		assert.equal(hidden(), true);
		await f.key(f.doc.body, ".", { ctrlKey: true });
		assert.ok(f.panel());
		assert.equal(hidden(), false);
		await scroll(560);
		assert.equal(hidden(), false, "an open panel pins it");
	} finally { await f.fixture.close(); }
});

test("retrying the saved sources keeps the focus inside the Sources panel", async () => {
	let retries = 0;
	const f = await setup({ sync: { status: "failed", retry: () => { retries++; } } });
	try {
		await f.click(f.get('[data-testid="session-tool-sources"]'));
		await f.click(f.get('[data-testid="references-retry"]'), 0);
		await f.rerender({ sync: { status: "reading" } });
		assert.equal(retries, 1);
		assert.equal(f.find('[data-testid="references-retry"]'), null);
		assert.equal(f.focused(), f.get('[data-testid="references-url-input"]'));
	} finally { await f.fixture.close(); }
});

test("the capsule shows only All tools until the saved layout is read, and each opening reads it again", async () => {
	let release!: () => void;
	const f = await setup({ hold: new Promise<void>(resolve => { release = resolve; }), layout: { capsule: ["action:session-notes/draw", "core:plan"], panel: [], hidden: ["core:sources"] } });
	try {
		assert.deepEqual(f.capsule(), ["All tools"]);
		await act(async () => { release(); });
		await f.settle();
		assert.deepEqual(f.capsule(), ["Draw", "Plan", "All tools"]);
		await f.open();
		assert.deepEqual(f.tiles(), ["action:session-notes/draw", "core:plan", "action:session-notes/open-notes", "action:session-notes/dialog", "action:session-notes/busy", "control"]);
		await f.click(f.get('[aria-label="Close"]'));
		await f.rerender({ layout: { capsule: ["core:sources"], panel: [], hidden: [] } });
		assert.deepEqual(f.capsule(), ["Draw", "Plan", "All tools"], "nothing reads between openings");
		await f.open();
		assert.deepEqual(f.capsule(), ["Sources", "All tools"]);
	} finally { await f.fixture.close(); }
});
