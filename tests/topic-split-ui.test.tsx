/** Topic split, UI half: the dormant chat, its cards, the sibling view, the toast and the client's 404/409 handling. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatReplaced, splitToast } from "../components/chat-replaced.tsx";
import { Chat } from "../components/chat.tsx";
import { SessionModel } from "../components/session-core.ts";
import { SessionRow } from "../components/sidebar.tsx";
import { TopicStartDock } from "../components/topic-start.tsx";
import { TopicSplitOutline } from "../components/topic-split-outline.tsx";
import { applyRefineDraftResult, buildRefineRequestBody, measureMainPaneBounds, TopicSplitOverlay } from "../components/topic-split-overlay.tsx";
import { isEligibleSubjectFolder } from "../components/sidebar-context-menus.tsx";
import { formatTopicSplitToast } from "../components/topic-split-toast.tsx";
import { ChosenDocumentsSummary, formatMeasuredVolumeLabel, HomeDocumentsProvider, useHomeDocuments } from "../components/session-documents.tsx";
import { studyGroupLabel, studyGroupView, type StudyDirectory } from "../components/study-group.ts";
import { countPreparedTopics, materialRangeLabel, pagesLabel, PrepareTopicCard, SplitTopicsCard, TopicSeedCard } from "../components/topic-cards.tsx";
import { parseTeachingSettingsBody } from "../src/server/settings-body.ts";
import { topicSeedMarker, type ChatListItem, type LhViewMessage, type LhViewPart, type PendingStart } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import { dropdownMenu } from "./helpers/dropdown.ts";

const item = (id: string, order: number | undefined, extra: Partial<StudyDirectory["items"][number]> = {}) =>
	({ kind: "chat", id, title: `Titolo ${id}`, createdAt: `2026-01-0${id.at(-1)}`, folderId: "g", order, studyGroupId: "g", ...extra });
const directory: StudyDirectory = { folders: [{ id: "g", name: "Analisi" }], items: [item("c1", 2), item("c2", 0), item("c3", 1), item("c4", 0, { studyGroupId: "other" })] };

const assessment = { strands: [{ strand: "Limiti", assessment: "Conosce la definizione intuitiva." }] };
const prepareInput = (topicId: string, title: string) => ({ topicId, title, goal: "Capire", material: [{ kind: "pages", sourceId: "mat", fromPage: 12, toPage: 40 }], assessment });
const part = (type: string, state: string, input: unknown, output?: unknown) => ({ type, state, input, output }) as LhViewPart;

describe("study group view", () => {
	it("orders siblings by folder position and names the subject from the folder", () => {
		const view = studyGroupView(directory, "c3", "g");
		assert.deepEqual(view, { name: "Analisi", index: 2, total: 3, prevId: "c2", nextId: "c1" });
		assert.equal(studyGroupLabel(view), "Analisi · Topic 2 of 3");
	});
	it("puts a chat moved out of the folder after the others, and drops an unknown chat", () => {
		const moved = { ...directory, items: [item("c1", 0, { folderId: null }), item("c2", 5)] };
		assert.equal(studyGroupView(moved, "c1", "g")?.index, 2);
		assert.equal(studyGroupView(moved, "nope", "g"), null);
	});
});

describe("split toast", () => {
	it("speaks in the plural with the subject and in the singular with the title", () => {
		assert.equal(splitToast(directory, "c2"), "Created 3 topics in “Analisi”. Topics you haven't started cost nothing.");
		const one: StudyDirectory = { folders: [], items: [item("c1", 0, { studyGroupId: undefined })] };
		assert.equal(splitToast(one, "c1"), "Prepared the topic “Titolo c1”.");
		assert.equal(splitToast(one, "gone"), null);
	});
});

describe("topic cards", () => {
	const ready = part("tool-prepare_topic", "output-available", prepareInput("t1", "Limiti"), { ok: true });
	const refused = part("tool-prepare_topic", "output-available", prepareInput("t2", "Derivate"), { ok: false, error: "no" });

	it("shows a prepared topic with its pages, and a refusal only as a quiet retry", () => {
		const html = renderToStaticMarkup(<PrepareTopicCard part={ready} />);
		assert.match(html, /Topic ready: Limiti/);
		assert.match(html, /pp\. 12–40/);
		const quiet = renderToStaticMarkup(<PrepareTopicCard part={refused} />);
		assert.match(quiet, /Retrying/);
		assert.doesNotMatch(quiet, /Topic ready/);
		assert.equal(renderToStaticMarkup(<PrepareTopicCard part={part("tool-prepare_topic", "input-streaming", { topicId: "t" })} />), "");
	});

	it("counts distinct successful topics while the split runs, then reports it done", () => {
		const messages = [{ id: "a", role: "assistant", parts: [ready, ready, refused] }] as LhViewMessage[];
		assert.equal(countPreparedTopics(messages), 1);
		assert.match(renderToStaticMarkup(<SplitTopicsCard part={part("tool-split_into_topics", "input-available", { subject: "A" })} prepared={5} />), /Creating 5 topic chats…/);
		assert.match(renderToStaticMarkup(<SplitTopicsCard part={part("tool-split_into_topics", "output-available", {}, { ok: true })} prepared={5} />), /Topics created/);
		assert.doesNotMatch(renderToStaticMarkup(<SplitTopicsCard part={part("tool-split_into_topics", "output-available", {}, { ok: false, error: "x" })} prepared={5} />), /Topics created/);
	});

	it("renders the seed marker's title and goal, and nothing for a malformed one", () => {
		const html = renderToStaticMarkup(<TopicSeedCard data={{ topicTitle: "Limiti", goal: "Capire i limiti" }} />);
		assert.match(html, /Lesson topic/);
		assert.match(html, /Goal: Capire i limiti/);
		assert.equal(renderToStaticMarkup(<TopicSeedCard data={null} />), "");
	});
});

describe("dormant sources", () => {
	const origin = [{ kind: "pages" as const, sourceId: "s", fromPage: 14, toPage: 31 }];
	const shown = (extra: { originNames?: string[] }) => renderToStaticMarkup(<TopicStartDock sourceDocuments={[{ sourceId: "m", name: "Limiti", path: "/x.md", origin, ...extra }]} starting={false} disabled={false} onStart={() => {}} />)
		.match(/<li[^>]*>(.*?)<\/li>/)![1]!.replace(/<svg.*?<\/svg>|<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

	it("names the one origin document with its pages", () => assert.equal(shown({ originNames: ["calculus-notes.pdf"] }), "calculus-notes.pdf · pp. 14–31"));
	it("counts the other documents", () => assert.equal(shown({ originNames: ["calculus-notes.pdf", "b.pdf"] }), "calculus-notes.pdf + 1 more"));
	it("keeps the saved name on a chat made before the field", () => assert.equal(shown({}), "Limiti · pp. 14–31"));
});

it("a dormant session row reads Not started in place of its date", () => {
	const chat: ChatListItem = { id: "c1", title: "Limiti", kind: "teach", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z", messageCount: 0, phase: "probe", pendingQuestion: false, pendingProblem: false, dormant: true, busy: false, compacting: false };
	const html = renderToStaticMarkup(<SessionRow chat={chat} active={false} onOpen={() => {}} />);
	assert.match(html, /Not started/);
	assert.doesNotMatch(html, /2026-01-02/);
});

it("the teaching settings section accepts 2..20 and keeps the other fields", () => {
	assert.deepEqual(parseTeachingSettingsBody({ maxTopics: 5, lastStyleId: "a", hiddenBuiltinStyles: ["b"] }), { ok: true, settings: { maxTopics: 5, lastStyleId: "a", hiddenBuiltinStyles: ["b"] } });
	for (const maxTopics of [1, 21, 2.5, "8"]) assert.equal(parseTeachingSettingsBody({ maxTopics }).ok, false);
});

describe("session model", () => {
	it("reports a record that is gone", async () => {
		let missing = 0;
		const model = new SessionModel({ chatId: "c", initialMessages: [], onMissing: () => missing++, fetch: async () => Response.json({ error: "Not found" }, { status: 404 }) });
		await assert.rejects(model.readRecord());
		assert.equal(missing, 1);
	});

	it("does not retry a start the server says already happened", async () => {
		let posts = 0;
		const model = new SessionModel({ chatId: "c", initialMessages: [], fetch: async (url) => {
			if (String(url) === "/api/chat") { posts++; return Response.json({ code: "already-started" }, { status: 409 }); }
			if (String(url).endsWith("/stream")) return new Response("data: [DONE]\n\n");
			return Response.json({ messages: [], turnInFlight: false });
		} });
		assert.equal(await model.send({ type: "start-lesson" }), false);
		assert.equal(posts, 1);
		assert.equal(model.getState().lessonAlreadyStarted, true);
		assert.equal(model.getState().error, null);
	});

	it("prevents a second pending start and allows a retry after failure", async () => {
		let posts = 0;
		let release: (response: Response) => void = () => {};
		const pending = new Promise<Response>((resolve) => { release = resolve; });
		const model = new SessionModel({ chatId: "c", initialMessages: [], fetch: async (url) => {
			if (String(url) === "/api/chat") {
				posts++;
				return posts === 1 ? pending : Response.json({ ok: true });
			}
			if (String(url).endsWith("/stream")) return new Response("data: [DONE]\n\n");
			return Response.json({ messages: [], turnInFlight: false });
		} });
		const first = model.send({ type: "start-lesson" });
		assert.equal(await model.send({ type: "start-lesson" }), false);
		assert.equal(posts, 1);
		release(Response.json({ error: "Unavailable" }, { status: 500 }));
		assert.equal(await first, false);
		assert.equal(model.getState().status, "error");
		assert.equal(await model.send({ type: "start-lesson" }), true);
		assert.equal(posts, 2);
	});

	it("clears the already-started notice on the next accepted send", async () => {
		const model = new SessionModel({ chatId: "c", initialMessages: [], fetch: async (url, init) => {
			if (String(url) === "/api/chat") return String(init?.body).includes("start-lesson") ? Response.json({ code: "already-started" }, { status: 409 }) : Response.json({ ok: true });
			if (String(url).endsWith("/stream")) return new Response("data: [DONE]\n\n");
			return Response.json({ messages: [], turnInFlight: false });
		} });
		await model.send({ type: "start-lesson" });
		assert.equal(model.getState().lessonAlreadyStarted, true);
		await model.send({ type: "text", text: "ciao" });
		assert.equal(model.getState().lessonAlreadyStarted, false);
	});
});

test("a dormant chat cannot be typed in and only its button starts it", async () => {
	const posts: unknown[] = [];
	const pendingStart: PendingStart = { topicTitle: "Limiti", goal: "Capire i limiti", assessment };
	const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	const mounted = await mountPluginChrome({ activate() {} }, <Chat chatId="one" title="Limiti" initialMessages={[]} pendingStart={pendingStart} initialConfigured
		sourceDocuments={[{ sourceId: "mat_1", name: "Limiti", path: "/x.md", origin: [{ kind: "pages", sourceId: "s", fromPage: 1, toPage: 3 }] }]} />, {
		pathname: "/chat/one",
		prepareDom(dom) {
			const prototype = dom.window.HTMLElement.prototype;
			Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
			Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
			Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			return () => { Reflect.deleteProperty(prototype, "getAnimations"); Reflect.deleteProperty(prototype, "offsetWidth"); };
		},
		fetch: async (input, init) => {
			const url = String(input);
			if (url === "/api/chat" && init?.method === "POST") {
				posts.push(JSON.parse(String(init.body)));
				return Response.json({ code: "already-started" }, { status: 409 });
			}
			if (url === "/api/chats/one/stream") return new Response("data: [DONE]\n\n");
			if (url === "/api/chats/one") return Response.json({ id: "one", messages: [], turnInFlight: false });
			if (url === "/api/models") return Response.json({ providers: [], models: [] });
			return Response.json({ threads: [], jobs: [], turnInFlight: false });
		},
	});
	const host = mounted.document.body as unknown as HTMLElement;
	try {
		assert.equal(host.querySelector('[data-testid="composer"] [role="textbox"]'), null);
		assert.match(host.textContent, /pp\. 1–3/);
		assert.match(host.querySelector('[data-testid="chat-heading"]')!.textContent, /Not started/);
		assert.equal(posts.length, 0, "opening a dormant chat asks for nothing");
		assert.equal(host.querySelector('[data-testid="stats-summary"]') === null, true, "no empty counter before the lesson");
		assert.deepEqual([...host.querySelectorAll("h1")].map(h1 => h1.textContent), ["Limiti"], "one title");
		assert.equal(host.querySelector('[data-testid="topic-start"]')!.getAttribute("aria-labelledby"), host.querySelector("h1")!.id);
		await mounted.click(host.querySelector<HTMLElement>('[data-testid="session-tools-all"]')!);
		assert.equal(host.querySelector('[data-testid="session-tools-panel"]') !== null, true);
		assert.equal(host.querySelector('[data-testid="session-tools-phase"]') === null, true, "no phase before the lesson starts");
		await act(async () => host.querySelector<HTMLElement>('[data-testid="start-lesson"]')!.click());
		assert.deepEqual(posts, [{ chatId: "one", input: { type: "start-lesson" } }]);
		assert.match(host.textContent, /This lesson has already been started\./);
	} finally {
		await mounted.close();
		for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});


test("a missing pinned provider opens the model picker in a dormant chat", async () => {
	const posts: unknown[] = [];
	const pendingStart: PendingStart = { topicTitle: "Limiti", goal: "Capire i limiti", assessment };
	const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	const mounted = await mountPluginChrome({ activate() {} }, <Chat chatId="one" title="Limiti" initialMessages={[]} pendingStart={pendingStart} initialConfigured
		sourceDocuments={[{ sourceId: "mat_1", name: "Limiti", path: "/x.md", origin: [{ kind: "pages", sourceId: "s", fromPage: 1, toPage: 3 }] }]} />, {
		pathname: "/chat/one",
		prepareDom(dom) {
			const prototype = dom.window.HTMLElement.prototype;
			Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
			Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
			Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			return () => { Reflect.deleteProperty(prototype, "getAnimations"); Reflect.deleteProperty(prototype, "offsetWidth"); };
		},
		fetch: async (input, init) => {
			const url = String(input);
			if (url === "/api/chat" && init?.method === "POST") {
				posts.push(JSON.parse(String(init.body)));
				return Response.json({ code: "provider_key_missing", error: "No fixture key is set — add one in Settings → Providers" }, { status: 503 });
			}
			if (url === "/api/chats/one/stream") return new Response("data: [DONE]\n\n");
			if (url === "/api/chats/one") return Response.json({ id: "one", messages: [], turnInFlight: false });
			if (url === "/api/models") return Response.json({ providers: [{ id: "fixture", keyPresent: true }], models: [] });
			return Response.json({ threads: [], jobs: [], turnInFlight: false });
		},
	});
	const host = mounted.document.body as unknown as HTMLElement;
	try {
		assert.equal(host.querySelector('[data-testid="model-control"]'), null);
		await act(async () => host.querySelector<HTMLElement>('[data-testid="start-lesson"]')!.click());
		await tick();
		assert.equal(posts.length, 1);
		assert.equal(host.querySelector('[data-testid="stats-model"]')?.getAttribute("aria-expanded"), "true");
	} finally {
		await mounted.close();
		for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});

/** A source whose open and named frames the test fires by hand. */
function fakeEvents() {
	const opens: Array<() => void> = [];
	const listeners = new Map<string, (data: string) => void>();
	return {
		connect: () => ({ close() {}, onOpen: (cb: () => void) => void opens.push(cb), onEvent: (name: string, cb: (data: string) => void) => void listeners.set(name, cb) }),
		open: () => opens.forEach((cb) => cb()),
		emit: (name: string, payload: unknown) => listeners.get(name)!(JSON.stringify(payload)),
	};
}

/** Mount with the globals the chat page needs, over an in-memory server. */
async function mountWithEvents(children: React.ReactNode, { url, record, events, onRefresh, replaced, posts, stream, directoryItems = () => directory.items }: { directoryItems?: () => StudyDirectory["items"]; posts?: string[]; stream?: () => Response; url: string; record: () => Response; events: ReturnType<typeof fakeEvents>; onRefresh?: () => void; replaced?: string[] }) {
	const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	const location = new URL(url);
	const mounted = await mountPluginChrome({ activate() {} }, children, {
		pathname: location.pathname,
		connect: events.connect,
		onRefresh,
		prepareDom(dom) {
			const prototype = dom.window.HTMLElement.prototype;
			Object.defineProperty(dom.window, "location", { configurable: true, value: location });
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
			Object.defineProperty(dom.window, "history", { configurable: true, value: { state: null, replaceState: (_state: unknown, _title: string, next: string) => { replaced?.push(next); location.href = new URL(next, location).href; } } });
			Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
			Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			return () => { Reflect.deleteProperty(prototype, "getAnimations"); Reflect.deleteProperty(prototype, "offsetWidth"); };
		},
		fetch: async (input, init) => {
			const path = String(input);
			if (path === "/api/chat") {
				posts?.push(String(init?.body));
				return new Response("refused", { status: 500 });
			}
			if (path === "/api/chats/c2") return record();
			if (path === "/api/chats/c2/stream") return stream?.() ?? new Response("data: [DONE]\n\n");
			if (path === "/api/models") return Response.json({ providers: [], models: [] });
			if (path === "/api/chats") return Response.json({ chats: [] });
			return Response.json({ threads: [], jobs: [], turnInFlight: false, folders: directory.folders, items: directoryItems() });
		},
	});
	return {
		...mounted,
		host: mounted.document.body as unknown as HTMLElement,
		async close() {
			await mounted.close();
			for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		},
	};
}

test("loading a started topic restores the editable composer", async () => {
	const events = fakeEvents();
	let started = false;
	const pendingStart: PendingStart = { topicTitle: "Limiti", goal: "Capire i limiti", assessment };
	const view = await mountWithEvents(<Chat chatId="c2" title="Limiti" initialMessages={[]} pendingStart={pendingStart} initialConfigured />, {
		url: "http://fixture/chat/c2", events,
		record: () => Response.json({ id: "c2", messages: started ? [{ role: "user", content: [{ type: "text", text: "Start lesson" }], timestamp: 0 }] : [], turnInFlight: false }),
	});
	try {
		await tick();
		assert.notEqual(view.host.querySelector('[data-testid="start-lesson"]'), null);
		started = true;
		await act(async () => events.open());
		await tick();
		assert.equal(view.host.querySelector('[data-testid="start-lesson"]'), null);
		assert.equal(view.host.querySelector('[data-testid="composer"] [role="textbox"]')?.getAttribute("contenteditable"), "true");
	} finally { await view.close(); }
});

test("the topic row follows a reordering, and its arrows lead to the new neighbours", async () => {
	const events = fakeEvents();
	let items = directory.items;
	const view = await mountWithEvents(<Chat chatId="c2" title="Limiti" initialMessages={[]} initialConfigured studyGroupId="g" />, {
		url: "http://fixture/chat/c2", events, directoryItems: () => items,
		record: () => Response.json({ id: "c2", messages: [], turnInFlight: false }),
	});
	const row = () => view.host.querySelector('[data-testid="study-group-bar"]')!;
	const href = (label: string) => row().querySelector(`[aria-label="${label}"]`)!.getAttribute("href");
	try {
		await tick();
		assert.equal(row().textContent, "Analisi · Topic 1 of 3");
		assert.deepEqual([href("Previous topic"), href("Next topic")], [null, "/chat/c3"]);
		items = items.map((entry) => entry.id === "c2" ? { ...entry, order: 5 } : entry);
		await act(async () => events.emit("chat-organization-changed", {}));
		await tick();
		assert.equal(row().textContent, "Analisi · Topic 3 of 3");
		assert.deepEqual([href("Previous topic"), href("Next topic")], ["/chat/c1", null]);
	} finally { await view.close(); }
});

const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

test("a reconnect re-reads the open chat, so a deleted one is redirected", async () => {
	const events = fakeEvents();
	let gone = false, refreshes = 0;
	const view = await mountWithEvents(<Chat chatId="c2" title="Limiti" initialMessages={[]} initialConfigured />, {
		url: "http://fixture/chat/c2", events, onRefresh: () => refreshes++,
		record: () => gone ? Response.json({ error: "Not found" }, { status: 404 }) : Response.json({ id: "c2", messages: [], turnInFlight: false }),
	});
	try {
		await tick();
		assert.equal(refreshes, 0);
		gone = true;
		await act(async () => events.open());
		await tick();
		assert.equal(refreshes, 1);
	} finally { await view.close(); }
});

test("arriving with ?replaced=1 tells what happened once and strips the flag", async () => {
	const events = fakeEvents();
	const replaced: string[] = [];
	const view = await mountWithEvents(<ChatReplaced />, { url: "http://fixture/chat/c2?replaced=1", events, replaced, record: () => Response.json({}) });
	try {
		await tick();
		assert.match(view.host.textContent!, /Created 3 topics in “Analisi”/);
		assert.deepEqual(replaced, ["/chat/c2"]);
		await act(async () => view.host.querySelector<HTMLElement>('[aria-label="Chiudi"]')!.click());
		await act(async () => events.emit("chat-replaced", { from: "old", to: "c2" }));
		await tick();
		assert.doesNotMatch(view.host.textContent!, /Created 3 topics/, "the live event does not show it a second time");
	} finally { await view.close(); }
});

test("a reconnect while a turn runs attaches to it and continues nothing", async () => {
	const events = fakeEvents();
	const posts: string[] = [];
	const open: ReadableStreamDefaultController[] = [];
	let attached = 0;
	const answeredTail = [
		{ id: "a", role: "assistant", api: "faux", provider: "synthetic", model: "m", stopReason: "toolUse", timestamp: 0, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, content: [{ type: "toolCall", id: "q", name: "ask_user_question", arguments: { question: "Quale?", options: [{ label: "A" }] } }] },
		{ id: "r", role: "toolResult", toolCallId: "q", toolName: "ask_user_question", content: [{ type: "text", text: "A" }], isError: false, timestamp: 0, details: { kind: "ask", questionText: "Quale?", dontKnow: false, answeredAt: "2026-01-01", options: [], answers: [{ label: "A", value: "A", index: 1 }] } },
	];
	const view = await mountWithEvents(<Chat chatId="c2" title="Limiti" initialMessages={[]} initialConfigured />, {
		url: "http://fixture/chat/c2", events, posts,
		// The turn is still running: its stream stays open.
		stream: () => { attached++; return new Response(new ReadableStream({ start: (controller) => { open.push(controller); } })); },
		record: () => Response.json({ id: "c2", messages: answeredTail, turnInFlight: true }),
	});
	try {
		await tick();
		await act(async () => events.open());
		await tick();
		assert.deepEqual(posts, []);
		assert.equal(attached, 1);
	} finally { open.forEach((controller) => controller.close()); await view.close(); }
});

describe("topic-split v3 UI helpers and outline", () => {
	it("formats inclusive PDF page and MD/TXT line ranges", () => {
		assert.equal(pagesLabel([{ kind: "pages", sourceId: "s", fromPage: 1, toPage: 12 }]), "pp. 1–12");
		assert.equal(pagesLabel([{ kind: "lines", sourceId: "s", fromLine: 10, toLine: 45 }]), "Lines 10–45");
		assert.equal(
			materialRangeLabel(
				[{ kind: "whole", sourceId: "pdf1" }, { kind: "whole", sourceId: "md1" }, { kind: "lines", sourceId: "md2", fromLine: 5, toLine: 25 }],
				[{ sourceId: "pdf1", name: "a.pdf", pages: 120 }, { sourceId: "md1", name: "b.md", lines: 80, nonblankLines: 60 }, { sourceId: "md2", name: "c.md", lines: 100 }],
			),
			"120 pages, 80 lines, Lines 5–25",
		);
	});

	it("formats split summary toasts for create and add modes", () => {
		assert.equal(formatTopicSplitToast({ mode: "create", count: 3, subject: "Calculus" }), "Created 3 topics in “Calculus”.");
		assert.equal(formatTopicSplitToast({ mode: "create", count: 1, subject: "Calculus" }), "Created 1 topic in “Calculus”.");
		assert.equal(formatTopicSplitToast({ mode: "add", count: 2, subject: "Calculus" }), "Added 2 topics to “Calculus”.");
	});

	it("formats measured volume labels for PDF-only and equivalent-page sets", () => {
		assert.equal(formatMeasuredVolumeLabel([{ name: "a.pdf", pages: 300 }]), "300 pages");
		assert.equal(formatMeasuredVolumeLabel([{ name: "a.pdf", pages: 30 }, { name: "b.md", nonblankLines: 1200 }]), "60 eq. pp.");
	});

	it("renders compact attachment summary with latest name and +N counter", () => {
		const files = Array.from({ length: 6 }, (_, i) => new File(["x"], `Doc${i + 1}.pdf`, { type: "application/pdf" }));
		const html = renderToStaticMarkup(<ChosenDocumentsSummary documents={files} onRemove={() => {}} />);
		assert.match(html, /Doc6\.pdf/);
		assert.match(html, /\+5/);
		assert.doesNotMatch(html, /Doc1\.pdf/);
	});

	it("renders shared outline with destination button labels and reorder boundaries", () => {
		const topics = [
			{ id: "t1", title: "Limits", goal: "Understand limits", material: [{ kind: "pages" as const, sourceId: "d1", fromPage: 1, toPage: 20 }], selected: true },
			{ id: "t2", title: "Derivatives", goal: "Compute derivatives", material: [{ kind: "lines" as const, sourceId: "d2", fromLine: 1, toLine: 50 }], selected: false },
		];
		const docs = [{ sourceId: "d1", name: "a.pdf", pages: 20 }, { sourceId: "d2", name: "notes.md", lines: 50 }];
		const createHtml = renderToStaticMarkup(
			<TopicSplitOutline mode="create" subject="Calculus" topics={topics} documents={docs} onToggle={() => {}} onEdit={() => {}} onMove={() => {}} onSubmit={() => {}} />,
		);
		assert.match(createHtml, /Create 1 topic/);
		assert.match(createHtml, /1 of 2 selected/);
		assert.match(createHtml, /pp\. 1–20/);
		assert.match(createHtml, /Lines 1–50/);
		assert.match(createHtml, /data-testid="topic-split-move-up-t1"[^>]*disabled/);
		assert.match(createHtml, /data-testid="topic-split-move-down-t2"[^>]*disabled/);

		const addHtml = renderToStaticMarkup(
			<TopicSplitOutline mode="add" subject="Calculus" topics={topics.map((t) => ({ ...t, selected: true }))} documents={docs} onToggle={() => {}} onEdit={() => {}} onMove={() => {}} onSubmit={() => {}} />,
		);
		assert.match(addHtml, /Add 2 topics/);
	});
});

test("dormant v3 chat shows goal, chooses style, and sends probe or from-zero", async () => {
	const posts: unknown[] = [];
	const pendingStart: PendingStart = { topicTitle: "Limits", goal: "Master epsilon-delta limits" };
	const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	const mounted = await mountPluginChrome({ activate() {} }, <Chat chatId="v3" title="Limits" initialMessages={[]} pendingStart={pendingStart} initialConfigured initialTeachingStyleId="socratic"
		sourceDocuments={[{ sourceId: "mat_1", name: "Limits", path: "/x.md", origin: [{ kind: "lines", sourceId: "s", fromLine: 10, toLine: 40 }] }]} />, {
		pathname: "/chat/v3",
		prepareDom(dom) {
			const prototype = dom.window.HTMLElement.prototype;
			Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/v3") });
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
			Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
			Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			return () => { Reflect.deleteProperty(prototype, "getAnimations"); Reflect.deleteProperty(prototype, "offsetWidth"); };
		},
		fetch: async (input, init) => {
			const url = String(input);
			if (url === "/api/chat" && init?.method === "POST") {
				posts.push(JSON.parse(String(init.body)));
				return Response.json({ code: "already-started" }, { status: 409 });
			}
			if (url === "/api/styles") return Response.json({
				styles: [
					{ id: "socratic", name: "Socratic", description: "Ask", icon: "Lightbulb", builtin: true },
					{ id: "guided", name: "Guided", description: "Guide", icon: "BookOpen", builtin: true },
				],
				hiddenBuiltins: [],
			});
			if (url === "/api/settings") return Response.json({ settings: { teaching: { lastStyleId: "socratic" } } });
			if (url === "/api/chats/v3/stream") return new Response("data: [DONE]\n\n");
			if (url === "/api/chats/v3") return Response.json({ id: "v3", messages: [], turnInFlight: false });
			if (url === "/api/models") return Response.json({ providers: [], models: [] });
			return Response.json({ threads: [], jobs: [], turnInFlight: false });
		},
	});
	const host = mounted.document.body as unknown as HTMLElement;
	try {
		await tick();
		assert.match(host.querySelector('[data-testid="topic-start-goal"]')!.textContent!, /Master epsilon-delta limits/);
		assert.match(host.textContent!, /Lines 10–40/);
		await act(async () => host.querySelector<HTMLElement>('[data-testid="teaching-style-guided"]')!.click());
		await act(async () => host.querySelector<HTMLElement>('[data-testid="start-from-zero"]')!.click());
		await act(async () => host.querySelector<HTMLElement>('[data-testid="start-lesson"]')!.click());
		assert.deepEqual(posts, [
			{ chatId: "v3", input: { type: "start-lesson", mode: "from-zero", styleId: "guided" } },
			{ chatId: "v3", input: { type: "start-lesson", mode: "probe", styleId: "guided" } },
		]);
	} finally {
		await mounted.close();
		for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});

test("interrupted accepted seed offers Resume lesson and sends start-lesson without mode or styleId", async () => {
	const posts: unknown[] = [];
	const seedMsg = topicSeedMarker("seed1", { topicTitle: "Limits", goal: "Understand limits" });
	const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	const mounted = await mountPluginChrome({ activate() {} }, <Chat chatId="seed1" title="Limits" initialMessages={[seedMsg]} initialConfigured />, {
		pathname: "/chat/seed1",
		prepareDom(dom) {
			const prototype = dom.window.HTMLElement.prototype;
			Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/seed1") });
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
			Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
			Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			return () => { Reflect.deleteProperty(prototype, "getAnimations"); Reflect.deleteProperty(prototype, "offsetWidth"); };
		},
		fetch: async (input, init) => {
			const url = String(input);
			if (url === "/api/chat" && init?.method === "POST") {
				posts.push(JSON.parse(String(init.body)));
				return Response.json({ ok: true });
			}
			if (url === "/api/chats/seed1/stream") return new Response("data: [DONE]\n\n");
			if (url === "/api/chats/seed1") return Response.json({ id: "seed1", messages: [seedMsg], turnInFlight: false });
			if (url === "/api/models") return Response.json({ providers: [], models: [] });
			return Response.json({ threads: [], jobs: [], turnInFlight: false });
		},
	});
	const host = mounted.document.body as unknown as HTMLElement;
	try {
		await tick();
		const resumeButton = host.querySelector<HTMLElement>('[data-testid="resume-lesson"]');
		assert.notEqual(resumeButton, null, "resume button should appear for interrupted seed");
		await act(async () => resumeButton!.click());
		assert.deepEqual(posts, [{ chatId: "seed1", input: { type: "start-lesson" } }]);
	} finally {
		await mounted.close();
		for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});

describe("topic-split v3 AI refine helpers and subject eligibility", () => {
	const range = (fromPage: number, toPage: number) => [{ kind: "pages" as const, sourceId: "d1", fromPage, toPage }];

	it("builds refine payload with visible order, current trimmed text, and all rows including unchecked", () => {
		const payload = buildRefineRequestBody({
			draftId: "draft-1",
			subject: "  Calculus I  ",
			fallbackSubject: "Original Subject",
			topics: [
				{ id: "t2", title: "  Derivatives  ", goal: "  Compute  ", material: range(21, 40), selected: false },
				{ id: "t1", title: "Limits", goal: "Understand", material: range(1, 20), selected: true },
			],
			instruction: "  Split topic 2  ",
		});
		assert.deepEqual(payload, {
			draftId: "draft-1",
			subject: "Calculus I",
			topics: [
				{ id: "t2", title: "Derivatives", goal: "Compute", material: range(21, 40) },
				{ id: "t1", title: "Limits", goal: "Understand", material: range(1, 20) },
			],
			instruction: "Split topic 2",
		});
	});

	it("merges refine response preserving server edits, order, and surviving selections while selecting new rows", () => {
		const result = applyRefineDraftResult({
			sentVersion: 3,
			currentVersion: 3,
			sentTopics: [
				{ id: "t1", title: "Custom Limits", goal: "Server Goal Old", material: range(1, 20), selected: false },
				{ id: "t2", title: "Old Derivatives", goal: "Custom Goal", material: range(21, 40), selected: true },
			],
			serverDraft: {
				draftId: "draft-1",
				subject: "Server Subject",
				documents: [{ sourceId: "d1", name: "calc.pdf", pages: 60 }],
				topics: [
					{ id: "t3", title: "New Intro", goal: "Warm up", material: range(1, 5) },
					{ id: "t2", title: "Renamed Derivatives", goal: "Server Goal", material: range(21, 50) },
					{ id: "t1", title: "Server Limits", goal: "Updated Goal", material: range(6, 20) },
				],
			},
		});
		assert.equal(result.applied, true);
		if (!result.applied) return;
		assert.equal(result.subject, "Server Subject");
		assert.deepEqual(
			result.topics.map((t) => ({ id: t.id, title: t.title, goal: t.goal, selected: t.selected, material: t.material })),
			[
				{ id: "t3", title: "New Intro", goal: "Warm up", selected: true, material: range(1, 5) },
				{ id: "t2", title: "Renamed Derivatives", goal: "Server Goal", selected: true, material: range(21, 50) },
				{ id: "t1", title: "Server Limits", goal: "Updated Goal", selected: false, material: range(6, 20) },
			],
		);
	});

	it("discards refine response after any further local draft change", () => {
		const result = applyRefineDraftResult({
			sentVersion: 2,
			currentVersion: 3,
			sentTopics: [{ id: "t1", title: "Limits", goal: "Goal", material: range(1, 20), selected: true }],
			serverDraft: {
				draftId: "draft-1",
				subject: "Updated",
				documents: [{ sourceId: "d1", name: "calc.pdf", pages: 20 }],
				topics: [{ id: "t1", title: "Different", goal: "Different", material: range(1, 20) }],
			},
		});
		assert.deepEqual(result, { applied: false });
	});

	it("detects eligible subject folders from studyGroupId chats only", () => {
		const rows: Array<Parameters<typeof isEligibleSubjectFolder>[1] extends ReadonlyArray<infer T> | null ? T : never> = [
			{ kind: "teach", id: "c1", title: "Limits", createdAt: "", updatedAt: "", folderId: "sub", archivedAt: null, messageCount: 0, pendingQuestion: false, pendingProblem: false, busy: false, compacting: false, studyGroupId: "sub" },
			{ kind: "workspace", id: "w1", title: "Lab", pluginId: "p", modeId: "m", createdAt: "", updatedAt: "", folderId: "plain", archivedAt: null, availability: "available" },
		];
		assert.equal(isEligibleSubjectFolder("sub", rows), true);
		assert.equal(isEligibleSubjectFolder("plain", rows), false);
		assert.equal(isEligibleSubjectFolder("empty", rows), false);
		assert.equal(isEligibleSubjectFolder("sub", null), false);
	});
});

function setNativeInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string, EventCtor: typeof Event) {
	const reactKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
	input.value = value;
	if (reactKey) {
		const props = (input as unknown as Record<string, { onChange?: (event: { target: typeof input; currentTarget: typeof input }) => void }>)[reactKey];
		props?.onChange?.({ target: input, currentTarget: input });
		return;
	}
	input.dispatchEvent(new EventCtor("input", { bubbles: true }));
	input.dispatchEvent(new EventCtor("change", { bubbles: true }));
}

function submitForm(form: HTMLFormElement) {
	const reactKey = Object.keys(form).find((key) => key.startsWith("__reactProps$"));
	if (reactKey) {
		const props = (form as unknown as Record<string, { onSubmit?: (event: { preventDefault(): void }) => void }>)[reactKey];
		props?.onSubmit?.({ preventDefault() {} });
		return;
	}
	form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

test("TopicSplitOverlay sends visible draft for AI refine, discards stale responses, and supports Add mode", async () => {
	const planRequests: Array<{ targetGroupId?: string; instructions?: string }> = [];
	const refineBodies: Array<{ draftId: string; subject: string; topics: Array<{ id: string; title: string; goal: string }>; instruction: string }> = [];
	let releaseRefine: ((res: Response) => void) | null = null;
	let refineAborted = 0;

	const initialDraft = {
		draftId: "11111111-1111-4111-8111-111111111111",
		subject: "Calculus I",
		documents: [{ sourceId: "d1", name: "calc.pdf", pages: 60 }],
		topics: [
			{ id: "t1", title: "Limits", goal: "Understand limits", material: [{ kind: "pages" as const, sourceId: "d1", fromPage: 1, toPage: 20 }] },
			{ id: "t2", title: "Derivatives", goal: "Compute derivatives", material: [{ kind: "pages" as const, sourceId: "d1", fromPage: 21, toPage: 60 }] },
		],
	};

	const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	const files = [new File(["%PDF-1.4"], "calc.pdf", { type: "application/pdf" })];
	const mounted = await mountPluginChrome({ activate() {} }, (
		<TopicSplitOverlay
			open
			mode="add"
			targetGroupId="group-calc"
			targetGroupName="Calculus Folder"
			files={files}
			instructions=""
			origin={null}
			getOriginRect={() => null}
			onModelsNeeded={() => {}}
			onCloseComplete={() => {}}
		/>
	), {
		pathname: "/",
		fetch: async (input, init) => {
			const url = String(input);
			if (url === "/api/topic-split/plan") {
				const form = init?.body as FormData;
				const raw = form.get("request");
				planRequests.push(typeof raw === "string" ? JSON.parse(raw) : {});
				return Response.json({ draft: initialDraft });
			}
			if (url === "/api/topic-split/refine") {
				refineBodies.push(JSON.parse(String(init?.body)));
				const signal = init?.signal;
				if (signal) {
					signal.addEventListener("abort", () => { refineAborted++; }, { once: true });
				}
				return new Promise<Response>((resolve) => { releaseRefine = resolve; });
			}
			return Response.json({ ok: true });
		},
	});
	const host = mounted.document.body as unknown as HTMLElement;
	try {
		await tick();
		assert.equal(planRequests.length, 0, "Add mode must show intro without calling /plan automatically");
		assert.match(host.querySelector('[data-testid="topic-split-intro"]')!.textContent!, /Calculus Folder/);
		await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="topic-split-start-plan"]')!.click());
		await tick();
		assert.deepEqual(planRequests, [{ targetGroupId: "group-calc" }]);
		assert.match(host.querySelector('[data-testid="topic-split-confirm"]')!.textContent!, /Add 2 topics/);
		assert.equal(host.querySelector<HTMLInputElement>('[data-testid="topic-split-subject"]')!.value, "Calculus Folder");

		const refineInput = host.querySelector<HTMLTextAreaElement>('[data-testid="topic-split-refine-input"]')!;
		const workspace = host.querySelector<HTMLElement>('[data-testid="topic-split-workspace"]')!;
		await act(async () => setNativeInputValue(refineInput, "Draft question", mounted.document.defaultView!.Event));
		assert.equal(workspace.dataset.chatExpanded, "true");
		await act(async () => setNativeInputValue(refineInput, "", mounted.document.defaultView!.Event));
		assert.equal(workspace.dataset.chatExpanded, "false");
		assert.equal(refineBodies.length, 0);

		// Uncheck t1 and reorder t2 above t1 before refining.
		await act(async () => host.querySelector<HTMLInputElement>('[data-testid="topic-split-check-t1"]')!.click());
		await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="topic-split-move-down-t1"]')!.click());
		await act(async () => {
			const input = host.querySelector<HTMLInputElement>('[data-testid="topic-split-refine-input"]')!;
			setNativeInputValue(input, "Split derivatives into two", mounted.document.defaultView!.Event);
		});
		await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="topic-split-read-t1"]')!.click());
		await act(async () => setNativeInputValue(host.querySelector<HTMLInputElement>('[data-testid="topic-split-title-input-t1"]')!, "My edited title", mounted.document.defaultView!.Event));
		await act(async () => {
			submitForm(host.querySelector<HTMLFormElement>('[data-testid="topic-split-refine-form"]')!);
		});
		await tick();
		assert.equal(refineBodies.length, 1);
		assert.equal(refineBodies[0]!.topics.find((topic) => topic.id === "t1")!.title, "My edited title");
		assert.deepEqual(refineBodies[0]!.topics.map((t) => t.id), ["t2", "t1"]);
		assert.equal(refineBodies[0]!.instruction, "Split derivatives into two");

		// Make a local change while refine is in flight -> request aborts and late response is discarded.
		await act(async () => host.querySelector<HTMLInputElement>('[data-testid="topic-split-check-t2"]')!.click());
		assert.equal(refineAborted, 1);
		releaseRefine!(Response.json({
			reply: "I updated the outline.",
			draft: {
				...initialDraft,
				topics: [{ id: "t99", title: "Stale Topic", goal: "Should not appear", material: [{ kind: "pages", sourceId: "d1", fromPage: 1, toPage: 60 }] }],
			},
		}));
		await tick();
		assert.equal(host.querySelector('[data-testid="topic-split-row-t99"]'), null);
		assert.notEqual(host.querySelector('[data-testid="topic-split-row-t1"]'), null);

		for (const invalidTopics of [
			[initialDraft.topics[0]!, initialDraft.topics[0]!],
			[{ ...initialDraft.topics[0]!, title: "   " }],
			[{ ...initialDraft.topics[0]!, goal: "   " }],
		]) {
			await act(async () => submitForm(host.querySelector<HTMLFormElement>('[data-testid="topic-split-refine-form"]')!));
			await tick();
			releaseRefine!(Response.json({ reply: "Updated", draft: { ...initialDraft, topics: invalidTopics } }));
			await tick();
			assert.match(host.querySelector('[data-testid="topic-split-refine-error"]')!.textContent!, /invalid reply/i);
			assert.notEqual(host.querySelector('[data-testid="topic-split-row-t2"]'), null);
		}

		// Submit a fresh refine and let it complete cleanly.
		await act(async () => {
			submitForm(host.querySelector<HTMLFormElement>('[data-testid="topic-split-refine-form"]')!);
		});
		await tick();
		releaseRefine!(Response.json({
			reply: "I updated the outline.",
			draft: {
				...initialDraft,
				topics: [
					{ id: "t1", title: "Server Limits", goal: "Updated", material: [{ kind: "pages", sourceId: "d1", fromPage: 1, toPage: 20 }] },
					{ id: "t3", title: "Chain Rule", goal: "New topic", material: [{ kind: "pages", sourceId: "d1", fromPage: 21, toPage: 60 }] },
				],
			},
		}));
		await tick();
		const rows = [...host.querySelectorAll('[data-testid^="topic-split-row-"]')].map((el) => el.getAttribute("data-testid"));
		assert.deepEqual(rows, ["topic-split-row-t1", "topic-split-row-t3"]);
		assert.equal(host.querySelector<HTMLInputElement>('[data-testid="topic-split-check-t1"]')!.checked, false);
		assert.equal(host.querySelector<HTMLInputElement>('[data-testid="topic-split-check-t3"]')!.checked, true);
		assert.equal(host.querySelector<HTMLInputElement>('[data-testid="topic-split-refine-input"]')!.value, "");
	} finally {
		await mounted.close();
		for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});

test("TopicSplitOverlay keeps draft and single /plan across parent rerenders with new callback identities", async () => {
	let planCalls = 0;
	let draftDeletes = 0;
	const initialDraft = {
		draftId: "22222222-2222-4222-8222-222222222222",
		subject: "Linear Algebra",
		documents: [{ sourceId: "d1", name: "la.pdf", pages: 40 }],
		topics: [
			{ id: "t1", title: "Vectors", goal: "Understand vectors", material: [{ kind: "pages" as const, sourceId: "d1", fromPage: 1, toPage: 20 }] },
			{ id: "t2", title: "Matrices", goal: "Multiply matrices", material: [{ kind: "pages" as const, sourceId: "d1", fromPage: 21, toPage: 40 }] },
		],
	};
	const files = [new File(["%PDF-1.4"], "la.pdf", { type: "application/pdf" })];
	let triggerRerender: (() => void) | null = null;
	function Parent() {
		const [tickCount, setTickCount] = React.useState(0);
		triggerRerender = () => setTickCount((n) => n + 1);
		return (
			<div data-tick={tickCount}>
				<TopicSplitOverlay
					open
					mode="add"
					targetGroupId="group-la"
					targetGroupName="Linear Algebra"
					files={files}
					instructions=""
					origin={null}
					getOriginRect={() => null}
					onModelsNeeded={() => {}}
					onCloseComplete={() => {}}
				/>
			</div>
		);
	}

	const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	const mounted = await mountPluginChrome({ activate() {} }, <Parent />, {
		pathname: "/",
		fetch: async (input, init) => {
			const url = String(input);
			if (url === "/api/topic-split/plan") {
				planCalls++;
				return Response.json({ draft: initialDraft });
			}
			if (url.startsWith("/api/topic-split/drafts/") && init?.method === "DELETE") {
				draftDeletes++;
				return Response.json({ ok: true });
			}
			return Response.json({ ok: true });
		},
	});
	const host = mounted.document.body as unknown as HTMLElement;
	try {
		await tick();
		assert.equal(planCalls, 0, "overlay must not auto-call /plan before clicking Plan topics");
		await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="topic-split-start-plan"]')!.click());
		await tick();
		assert.equal(planCalls, 1);
		assert.equal(draftDeletes, 0);
		await act(async () => host.querySelector<HTMLInputElement>('[data-testid="topic-split-check-t1"]')!.click());
		assert.equal(host.querySelector<HTMLInputElement>('[data-testid="topic-split-check-t1"]')!.checked, false);
		await act(async () => triggerRerender!());
		await act(async () => triggerRerender!());
		await tick();
		assert.equal(planCalls, 1, "parent rerenders with new inline callbacks must not restart /plan");
		assert.equal(draftDeletes, 0, "parent rerenders must not delete or orphan the draft");
		assert.equal(host.querySelector<HTMLInputElement>('[data-testid="topic-split-check-t1"]')!.checked, false, "local edit must survive parent rerenders");
	} finally {
		await mounted.close();
		for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});

test("TopicSplitOverlay aborts pending refine synchronously on move and on first inline input keystroke", async () => {
	let releaseRefine: ((res: Response) => void) | null = null;
	let refineAborted = 0;
	const initialDraft = {
		draftId: "33333333-3333-4333-8333-333333333333",
		subject: "Physics",
		documents: [{ sourceId: "d1", name: "phys.pdf", pages: 60 }],
		topics: [
			{ id: "t1", title: "Kinematics", goal: "Motion basics", material: [{ kind: "pages" as const, sourceId: "d1", fromPage: 1, toPage: 20 }] },
			{ id: "t2", title: "Dynamics", goal: "Force laws", material: [{ kind: "pages" as const, sourceId: "d1", fromPage: 21, toPage: 60 }] },
		],
	};
	const files = [new File(["%PDF-1.4"], "phys.pdf", { type: "application/pdf" })];
	const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	const mounted = await mountPluginChrome({ activate() {} }, (
		<TopicSplitOverlay
			open
			mode="create"
			files={files}
			instructions=""
			origin={null}
			getOriginRect={() => null}
			onModelsNeeded={() => {}}
			onCloseComplete={() => {}}
		/>
	), {
		pathname: "/",
		fetch: async (input, init) => {
			const url = String(input);
			if (url === "/api/topic-split/plan") return Response.json({ draft: initialDraft });
			if (url === "/api/topic-split/refine") {
				init?.signal?.addEventListener("abort", () => { refineAborted++; }, { once: true });
				return new Promise<Response>((resolve) => { releaseRefine = resolve; });
			}
			return Response.json({ ok: true });
		},
	});
	const host = mounted.document.body as unknown as HTMLElement;
	const EventCtor = mounted.document.defaultView!.Event;
	try {
		await tick();
		await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="topic-split-start-plan"]')!.click());
		await tick();
		// 1) Move aborts pending refine synchronously and discards stale response.
		await act(async () => {
			setNativeInputValue(host.querySelector<HTMLInputElement>('[data-testid="topic-split-refine-input"]')!, "Reorder", EventCtor);
		});
		await act(async () => {
			submitForm(host.querySelector<HTMLFormElement>('[data-testid="topic-split-refine-form"]')!);
		});
		await tick();
		await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="topic-split-move-down-t1"]')!.click());
		assert.equal(refineAborted, 1, "move must abort pending refine synchronously");
		releaseRefine!(Response.json({
			reply: "I updated the outline.",
			draft: {
				...initialDraft,
				topics: [{ id: "stale1", title: "Stale Move", goal: "No", material: [{ kind: "pages", sourceId: "d1", fromPage: 1, toPage: 60 }] }],
			},
		}));
		await tick();
		assert.equal(host.querySelector('[data-testid="topic-split-row-stale1"]'), null);
		assert.deepEqual(
			[...host.querySelectorAll('[data-testid^="topic-split-row-"]')].map((el) => el.getAttribute("data-testid")),
			["topic-split-row-t2", "topic-split-row-t1"],
		);

		// 2) First keystroke inside uncommitted inline editor aborts pending refine, keeps editor open with typed input, and Escape cancels cleanly.
		await act(async () => {
			submitForm(host.querySelector<HTMLFormElement>('[data-testid="topic-split-refine-form"]')!);
		});
		await tick();
		await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="topic-split-read-t1"]')!.click());
		const titleInput = host.querySelector<HTMLInputElement>('[data-testid="topic-split-title-input-t1"]')!;
		await act(async () => {
			setNativeInputValue(titleInput, "Kinematics Draft", EventCtor);
		});
		assert.equal(refineAborted, 2, "first inline keystroke must abort pending refine synchronously");
		releaseRefine!(Response.json({
			reply: "I updated the outline.",
			draft: {
				...initialDraft,
				topics: [{ id: "stale2", title: "Stale Input", goal: "No", material: [{ kind: "pages", sourceId: "d1", fromPage: 1, toPage: 60 }] }],
			},
		}));
		await tick();
		assert.equal(host.querySelector('[data-testid="topic-split-row-stale2"]'), null);
		assert.equal(host.querySelector<HTMLInputElement>('[data-testid="topic-split-title-input-t1"]')?.value, "Kinematics Draft", "stale refine must not unmount inline editor or discard input");
		await act(async () => {
			const editor = host.querySelector<HTMLDivElement>('[data-testid="topic-split-editor-t1"]')!;
			const reactKey = Object.keys(editor).find((key) => key.startsWith("__reactProps$"));
			const props = reactKey ? (editor as unknown as Record<string, { onKeyDown?: (event: unknown) => void }>)[reactKey] : undefined;
			props?.onKeyDown?.({ key: "Escape", nativeEvent: { isComposing: false, preventDefault() {}, stopPropagation() {} }, preventDefault() {}, stopPropagation() {} });
		});
		await tick();
		assert.equal(host.querySelector('[data-testid="topic-split-editor-t1"]'), null, "Escape must still cancel inline editing");
		assert.match(host.querySelector('[data-testid="topic-split-read-t1"]')!.textContent!, /Kinematics/, "Escape must restore original title");
	} finally {
		await mounted.close();
		for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});

test("legacy v2 dormant chat omits mode on Start lesson and sends explicit from-zero on Start from zero", async () => {
	const posts: unknown[] = [];
	const pendingStart: PendingStart = { topicTitle: "Limiti", goal: "Capire i limiti", assessment };
	const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	const mounted = await mountPluginChrome({ activate() {} }, <Chat chatId="v2" title="Limiti" initialMessages={[]} pendingStart={pendingStart} initialConfigured />, {
		pathname: "/chat/v2",
		prepareDom(dom) {
			const prototype = dom.window.HTMLElement.prototype;
			Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/v2") });
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
			Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
			Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			return () => { Reflect.deleteProperty(prototype, "getAnimations"); Reflect.deleteProperty(prototype, "offsetWidth"); };
		},
		fetch: async (input, init) => {
			const url = String(input);
			if (url === "/api/chat" && init?.method === "POST") {
				posts.push(JSON.parse(String(init.body)));
				return Response.json({ code: "already-started" }, { status: 409 });
			}
			if (url === "/api/chats/v2/stream") return new Response("data: [DONE]\n\n");
			if (url === "/api/chats/v2") return Response.json({ id: "v2", messages: [], turnInFlight: false });
			if (url === "/api/models") return Response.json({ providers: [], models: [] });
			return Response.json({ threads: [], jobs: [], turnInFlight: false });
		},
	});
	const host = mounted.document.body as unknown as HTMLElement;
	try {
		await tick();
		await act(async () => host.querySelector<HTMLElement>('[data-testid="start-lesson"]')!.click());
		await act(async () => host.querySelector<HTMLElement>('[data-testid="start-from-zero"]')!.click());
		assert.deepEqual(posts, [
			{ chatId: "v2", input: { type: "start-lesson" } },
			{ chatId: "v2", input: { type: "start-lesson", mode: "from-zero" } },
		]);
	} finally {
		await mounted.close();
		for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});

test("unpinned dormant chat persists displayed preselected style without click; pinned chat keeps snapshot unless changed", async () => {
	const stylesFetch = async (input: RequestInfo | URL, init?: RequestInit, posts?: unknown[]) => {
		const url = String(input);
		if (url === "/api/chat" && init?.method === "POST") {
			posts?.push(JSON.parse(String(init.body)));
			return Response.json({ code: "already-started" }, { status: 409 });
		}
		if (url === "/api/styles") return Response.json({
			styles: [
				{ id: "socratic", name: "Socratic", description: "Ask", icon: "Lightbulb", builtin: true },
				{ id: "guided", name: "Guided", description: "Guide", icon: "BookOpen", builtin: true },
			],
			hiddenBuiltins: [],
		});
		if (url === "/api/settings") return Response.json({ settings: { teaching: { lastStyleId: "guided" } } });
		if (url.endsWith("/stream")) return new Response("data: [DONE]\n\n");
		if (url === "/api/models") return Response.json({ providers: [], models: [] });
		return Response.json({ id: "x", messages: [], turnInFlight: false });
	};
	const pendingStart: PendingStart = { topicTitle: "Limits", goal: "Master limits" };
	const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });

	const unpinnedPosts: unknown[] = [];
	const unpinned = await mountPluginChrome({ activate() {} }, <Chat chatId="unpinned" title="Limits" initialMessages={[]} pendingStart={pendingStart} initialConfigured />, {
		pathname: "/chat/unpinned",
		prepareDom(dom) {
			const prototype = dom.window.HTMLElement.prototype;
			Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/unpinned") });
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
			Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
			Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			return () => { Reflect.deleteProperty(prototype, "getAnimations"); Reflect.deleteProperty(prototype, "offsetWidth"); };
		},
		fetch: (input, init) => stylesFetch(input, init, unpinnedPosts),
	});
	try {
		await tick();
		assert.equal(unpinned.document.body.querySelector('[data-testid="teaching-style-guided"]')?.getAttribute("aria-checked"), "true");
		await act(async () => unpinned.document.body.querySelector<HTMLElement>('[data-testid="start-lesson"]')!.click());
		assert.deepEqual(unpinnedPosts, [{ chatId: "unpinned", input: { type: "start-lesson", mode: "probe", styleId: "guided" } }]);
	} finally {
		await unpinned.close();
	}

	const pinnedPosts: unknown[] = [];
	const pinned = await mountPluginChrome({ activate() {} }, <Chat chatId="pinned" title="Limits" initialMessages={[]} pendingStart={pendingStart} initialConfigured initialTeachingStyleId="socratic" />, {
		pathname: "/chat/pinned",
		prepareDom(dom) {
			const prototype = dom.window.HTMLElement.prototype;
			Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/pinned") });
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
			Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
			Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			return () => { Reflect.deleteProperty(prototype, "getAnimations"); Reflect.deleteProperty(prototype, "offsetWidth"); };
		},
		fetch: (input, init) => stylesFetch(input, init, pinnedPosts),
	});
	try {
		await tick();
		assert.equal(pinned.document.body.querySelector('[data-testid="teaching-style-socratic"]')?.getAttribute("aria-checked"), "true");
		await act(async () => pinned.document.body.querySelector<HTMLElement>('[data-testid="start-lesson"]')!.click());
		await act(async () => pinned.document.body.querySelector<HTMLElement>('[data-testid="teaching-style-guided"]')!.click());
		await act(async () => pinned.document.body.querySelector<HTMLElement>('[data-testid="start-from-zero"]')!.click());
		assert.deepEqual(pinnedPosts, [
			{ chatId: "pinned", input: { type: "start-lesson", mode: "probe" } },
			{ chatId: "pinned", input: { type: "start-lesson", mode: "from-zero", styleId: "guided" } },
		]);
	} finally {
		await pinned.close();
		for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});

test("closed TopicSplitOverlay renders without AppRouterContext", () => {
	const html = renderToStaticMarkup(
		<TopicSplitOverlay
			open={false}
			files={[]}
			instructions=""
			origin={null}
			getOriginRect={() => null}
			onModelsNeeded={() => {}}
			onCloseComplete={() => {}}
		/>,
	);
	assert.equal(html, "");
});

test("TopicSplitOverlay StrictMode waits for portal refs, animates real bounds/radius and intro continuity once, respects reduced motion, and sends one /plan", async () => {
	interface AnimateCall {
		testId: string | null;
		keyframes: Keyframe[] | PropertyIndexedKeyframes | null;
		options: number | KeyframeAnimationOptions | undefined;
	}
	const makeMockAnimation = () => {
		const listeners = new Map<string, Array<() => void>>();
		return {
			addEventListener(type: string, cb: () => void) {
				listeners.set(type, [...(listeners.get(type) ?? []), cb]);
			},
			cancel() {},
			finish() {
				for (const cb of listeners.get("finish") ?? []) cb();
			},
		};
	};

	const runScenario = async (opts: { origin: { top: number; left: number; right: number; bottom: number; width: number; height: number; radius: string } | null; reducedMotion: boolean; mode: "create" | "add"; sidebarWidth?: number }) => {
		let planCalls = 0;
		const animateCalls: AnimateCall[] = [];
		const animations: Array<ReturnType<typeof makeMockAnimation>> = [];
		let triggerRerender: (() => void) | null = null;
		const sidebarWidth = opts.sidebarWidth ?? 0;
		const files = [new File(["%PDF-1.4"], "calc.pdf", { type: "application/pdf" })];
		const initialDraft = {
			draftId: "44444444-4444-4444-8444-444444444444",
			subject: "Calc",
			documents: [{ sourceId: "d1", name: "calc.pdf", pages: 40 }],
			topics: [{ id: "t1", title: "Limits", goal: "Understand limits", material: [{ kind: "pages" as const, sourceId: "d1", fromPage: 1, toPage: 40 }] }],
		};

		function Harness() {
			const [n, setN] = React.useState(0);
			triggerRerender = () => setN((v) => v + 1);
			return (
				<div data-rerender={n}>
					{sidebarWidth > 0 && <aside data-sidebar="" aria-hidden="false" />}
					<main data-testid="file-path-drop-zone" />
					<TopicSplitOverlay
						open
						mode={opts.mode}
						files={[...files]}
						instructions=""
						origin={opts.origin ? { ...opts.origin } : null}
						getOriginRect={() => opts.origin}
						onModelsNeeded={() => {}}
						onCloseComplete={() => {}}
					/>
				</div>
			);
		}

		const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		const prevMatchMedia = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");
		Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
		const mounted = await mountPluginChrome({ activate() {} }, <Harness />, {
			strictMode: true,
			pathname: "/",
			prepareDom(dom) {
				const proto = dom.window.HTMLElement.prototype;
				const prevGetRect = proto.getBoundingClientRect;
				const prevAnimate = (proto as unknown as { animate?: unknown }).animate;
				Object.defineProperty(dom.window, "innerWidth", { configurable: true, value: 900 });
				Object.defineProperty(dom.window, "innerHeight", { configurable: true, value: 700 });
				Object.defineProperty(dom.window.document.documentElement, "clientWidth", { configurable: true, value: 900 });
				Object.defineProperty(dom.window.document.documentElement, "clientHeight", { configurable: true, value: 700 });
				Object.defineProperty(dom.window, "matchMedia", {
					configurable: true,
					value: (query: string) => ({ matches: opts.reducedMotion && query.includes("reduce"), addEventListener() {}, removeEventListener() {} }),
				});
				Object.defineProperty(globalThis, "matchMedia", { configurable: true, value: dom.window.matchMedia });
				proto.getBoundingClientRect = function (this: HTMLElement) {
					const tid = this.getAttribute("data-testid");
					if (tid === "file-path-drop-zone") {
						return { top: 0, left: sidebarWidth, right: 900, bottom: 700, width: 900 - sidebarWidth, height: 700, x: sidebarWidth, y: 0, toJSON() {} } as DOMRect;
					}
					if (this.hasAttribute("data-sidebar") && sidebarWidth > 0) {
						return { top: 0, left: 0, right: sidebarWidth, bottom: 700, width: sidebarWidth, height: 700, x: 0, y: 0, toJSON() {} } as DOMRect;
					}
					if (tid === "topic-split-overlay") {
						return { top: 0, left: sidebarWidth, right: 900, bottom: 700, width: 900 - sidebarWidth, height: 700, x: sidebarWidth, y: 0, toJSON() {} } as DOMRect;
					}
					return prevGetRect.call(this);
				};
				Object.defineProperty(proto, "animate", {
					configurable: true,
					value(this: HTMLElement, keyframes: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) {
						animateCalls.push({ testId: this.getAttribute("data-testid"), keyframes, options });
						const anim = makeMockAnimation();
						animations.push(anim);
						return anim;
					},
				});
				return () => {
					proto.getBoundingClientRect = prevGetRect;
					if (prevAnimate !== undefined) Object.defineProperty(proto, "animate", { configurable: true, value: prevAnimate });
					else Reflect.deleteProperty(proto, "animate");
				};
			},
			fetch: async (input) => {
				if (String(input) === "/api/topic-split/plan") {
					planCalls++;
					return Response.json({ draft: initialDraft });
				}
				return Response.json({ ok: true });
			},
		});
		try {
			const host = mounted.document.body as unknown as HTMLElement;
			await tick();
			// Complete any pending WAAPI animations (StrictMode's second pass).
			await act(async () => {
				for (const anim of animations.slice()) anim.finish();
			});
			assert.equal(planCalls, 0, "StrictMode mount must not send /plan before clicking Plan topics");
			await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="topic-split-start-plan"]')!.click());
			await tick();
			const countAfterOpen = animateCalls.length;
			await act(async () => triggerRerender!());
			await act(async () => triggerRerender!());
			await tick();
			assert.equal(planCalls, 1, "StrictMode + explicit Plan topics + parent rerenders must send exactly one /plan");
			assert.equal(animateCalls.length, countAfterOpen, "parent rerenders must not re-run opening animation");
			const overlay = host.querySelector<HTMLElement>('[data-testid="topic-split-overlay"]')!;
			const closeBtn = host.querySelector<HTMLButtonElement>('[data-testid="topic-split-close"]')!;
			assert.equal(overlay.style.left, `${sidebarWidth}px`, "settled overlay must start at the visible sidebar boundary");
			assert.equal(overlay.style.width, `${900 - sidebarWidth}px`, "settled overlay width must exclude visible sidebar");
			assert.equal(closeBtn.parentElement, overlay, "close button must be pinned directly inside overlay frame");
			assert.ok(closeBtn.style.top.includes("rem"), "close button must carry top inset");
			assert.ok(closeBtn.style.right.includes("rem"), "close button must carry right inset");
			return animateCalls;
		} finally {
			await mounted.close();
			if (prevMatchMedia) Object.defineProperty(globalThis, "matchMedia", prevMatchMedia);
			else Reflect.deleteProperty(globalThis, "matchMedia");
			for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	};

	// 1. Create mode with composer rect and open sidebar -> real bounds/radius morph (no clipPath) + smooth intro rise/fade.
	const createCalls = await runScenario({
		mode: "create",
		reducedMotion: false,
		sidebarWidth: 288,
		origin: { top: 520, left: 320, right: 860, bottom: 660, width: 540, height: 140, radius: "16px" },
	});
	const frameTracks = createCalls.filter((c) => c.testId === "topic-split-overlay");
	assert.ok(frameTracks.length >= 1, "frame bounds animation must run once portal mounts");
	const lastFrame = frameTracks.at(-1)!;
	const frameKeyframes = lastFrame.keyframes as Keyframe[];
	assert.equal("clipPath" in frameKeyframes[0]!, false, "must animate real bounds/radius, not clipPath");
	assert.equal(frameKeyframes[0]!.top, "520px");
	assert.equal(frameKeyframes[0]!.left, "320px");
	assert.equal(frameKeyframes[0]!.width, "540px");
	assert.equal(frameKeyframes[0]!.height, "140px");
	assert.equal(frameKeyframes[0]!.borderRadius, "16px");
	assert.equal(frameKeyframes[1]!.top, "0px");
	assert.equal(frameKeyframes[1]!.left, "288px");
	assert.equal(frameKeyframes[1]!.width, "612px");
	assert.equal(frameKeyframes[1]!.height, "700px");
	assert.equal(frameKeyframes[1]!.borderRadius, "0px");
	assert.equal((lastFrame.options as KeyframeAnimationOptions).easing, "cubic-bezier(0.16, 1, 0.3, 1)");
	const contentMotions = createCalls.filter((c) => c.testId === "topic-split-motion");
	assert.ok(contentMotions.length >= 1, "intro motion wrapper must animate in create mode");
	const contentKeyframes = contentMotions.at(-1)!.keyframes as Keyframe[];
	assert.equal(contentKeyframes[0]!.opacity, 0);
	assert.ok(Number(contentKeyframes[1]!.opacity) > 0, "intro must fade in continuously without a dead opacity:0 hold");
	assert.match(String(contentKeyframes[0]!.transform), /translate3d\(/, "intro must move from inside the bubble");
	assert.ok(createCalls.some((c) => c.testId === "topic-split-close"), "pinned close button must animate smoothly");

	// 2. Add mode without composer rect -> fade only, no frame bounds morph.
	const addCalls = await runScenario({ mode: "add", reducedMotion: false, origin: null });
	assert.equal(addCalls.filter((c) => c.testId === "topic-split-overlay").length, 0, "add mode must not run frame bounds morph");
	assert.ok(addCalls.filter((c) => c.testId === "topic-split-motion").length >= 1, "add mode must fade content in");

	// 3. Reduced motion -> zero WAAPI animations.
	const reducedCalls = await runScenario({
		mode: "create",
		reducedMotion: true,
		origin: { top: 520, left: 120, right: 780, bottom: 680, width: 660, height: 160, radius: "16px" },
	});
	assert.equal(reducedCalls.length, 0, "reduced motion must apply final state immediately with zero WAAPI calls");
});

test("dormant chat shows deleted custom-style snapshot as selected and preserves it without mutating catalog or settings", async () => {
	const posts: unknown[] = [];
	const styleMutations: string[] = [];
	const settingsMutations: string[] = [];
	const pendingStart: PendingStart = { topicTitle: "Limits", goal: "Master limits" };
	const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	const mounted = await mountPluginChrome(
		{ activate() {} },
		<Chat
			chatId="deleted-style"
			title="Limits"
			initialMessages={[]}
			pendingStart={pendingStart}
			initialConfigured
			initialTeachingStyleId="custom-deleted"
			initialTeachingStyle={{ id: "custom-deleted", name: "My Custom Style" }}
		/>,
		{
			pathname: "/chat/deleted-style",
			prepareDom(dom) {
				const prototype = dom.window.HTMLElement.prototype;
				Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/deleted-style") });
				Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
				Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
				Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
				return () => { Reflect.deleteProperty(prototype, "getAnimations"); Reflect.deleteProperty(prototype, "offsetWidth"); };
			},
			fetch: async (input, init) => {
				const url = String(input);
				const method = init?.method ?? "GET";
				if (url.startsWith("/api/styles") && method !== "GET") {
					styleMutations.push(`${method} ${url}`);
					return Response.json({}, { status: 500 });
				}
				if (url.startsWith("/api/settings") && method !== "GET") {
					settingsMutations.push(`${method} ${url}`);
					return Response.json({}, { status: 500 });
				}
				if (url === "/api/chat" && method === "POST") {
					posts.push(JSON.parse(String(init?.body)));
					return Response.json({ code: "already-started" }, { status: 409 });
				}
				if (url === "/api/styles") return Response.json({
					styles: [
						{ id: "socratic", name: "Socratic", description: "Ask", icon: "Lightbulb", builtin: true },
						{ id: "guided", name: "Guided", description: "Guide", icon: "BookOpen", builtin: true },
					],
					hiddenBuiltins: [],
				});
				if (url === "/api/settings") return Response.json({ settings: { teaching: { lastStyleId: "guided" } } });
				if (url.endsWith("/stream")) return new Response("data: [DONE]\n\n");
				if (url === "/api/models") return Response.json({ providers: [], models: [] });
				return Response.json({ id: "deleted-style", messages: [], turnInFlight: false });
			},
		},
	);
	const host = mounted.document.body as unknown as HTMLElement;
	try {
		await tick();
		const snapshotCard = host.querySelector<HTMLElement>('[data-testid="teaching-style-custom-deleted"]');
		assert.notEqual(snapshotCard, null, "deleted custom-style snapshot must render in dormant picker");
		assert.match(snapshotCard!.textContent!, /My Custom Style/);
		assert.equal(snapshotCard!.getAttribute("aria-checked"), "true", "snapshot must be selected");
		assert.equal(host.querySelector('[data-testid="teaching-style-socratic"]')?.getAttribute("aria-checked"), "false");
		assert.equal(host.querySelector('[data-testid="teaching-style-actions-custom-deleted"]'), null, "snapshot card must not expose edit/duplicate/delete menu");

		// Starting without choosing a replacement omits styleId to preserve the snapshot.
		await act(async () => host.querySelector<HTMLElement>('[data-testid="start-lesson"]')!.click());
		// Choosing a live style sends that replacement.
		await act(async () => host.querySelector<HTMLElement>('[data-testid="teaching-style-guided"]')!.click());
		assert.equal(host.querySelector('[data-testid="teaching-style-guided"]')?.getAttribute("aria-checked"), "true");
		await act(async () => host.querySelector<HTMLElement>('[data-testid="start-from-zero"]')!.click());
		// Switching back to the snapshot card omits styleId again so the server preserves the snapshot.
		await act(async () => snapshotCard!.click());
		assert.equal(snapshotCard!.getAttribute("aria-checked"), "true");
		await act(async () => host.querySelector<HTMLElement>('[data-testid="start-lesson"]')!.click());

		assert.deepEqual(posts, [
			{ chatId: "deleted-style", input: { type: "start-lesson", mode: "probe" } },
			{ chatId: "deleted-style", input: { type: "start-lesson", mode: "from-zero", styleId: "guided" } },
			{ chatId: "deleted-style", input: { type: "start-lesson", mode: "probe" } },
		]);
		assert.deepEqual(styleMutations, []);
		assert.deepEqual(settingsMutations, []);

		// New style dialog 'Start from' must exclude snapshotOnly styles so no invalid GET is issued.
		await act(async () => host.querySelector<HTMLElement>('[data-testid="teaching-style-new"]')!.click());
		await tick();
		const startFromTrigger = host.querySelector<HTMLElement>('[data-testid="teaching-style-start-from"]')!;
		await act(async () => startFromTrigger.click());
		await tick();
		const options = [...dropdownMenu(startFromTrigger).querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].map((el) => ({ value: el.getAttribute("value"), label: el.textContent?.replace(/✓$/, "").trim() }));
		assert.deepEqual(options, [
			{ value: "", label: "Empty" },
			{ value: "socratic", label: "Socratic" },
			{ value: "guided", label: "Guided" },
		]);
	} finally {
		await mounted.close();
		for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});

test("dormant chat keeps renamed or changed catalog style snapshot active, allows selecting live version by distinct identity, and excludes snapshot from Start from", async () => {
	const runCase = async (opts: { liveName: string; liveRequireQuestion: boolean; snapshotName: string; snapshotRequireQuestion: boolean }) => {
		const posts: unknown[] = [];
		const pendingStart: PendingStart = { topicTitle: "Limits", goal: "Master limits" };
		const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
		const mounted = await mountPluginChrome(
			{ activate() {} },
			<Chat
				chatId="renamed-style"
				title="Limits"
				initialMessages={[]}
				pendingStart={pendingStart}
				initialConfigured
				initialTeachingStyleId="user-custom"
				initialTeachingStyle={{ id: "user-custom", name: opts.snapshotName, requireQuestion: opts.snapshotRequireQuestion }}
			/>,
			{
				pathname: "/chat/renamed-style",
				prepareDom(dom) {
					const prototype = dom.window.HTMLElement.prototype;
					Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/renamed-style") });
					Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
					Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
					Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
					return () => { Reflect.deleteProperty(prototype, "getAnimations"); Reflect.deleteProperty(prototype, "offsetWidth"); };
				},
				fetch: async (input, init) => {
					const url = String(input);
					if (url === "/api/chat" && init?.method === "POST") {
						posts.push(JSON.parse(String(init.body)));
						return Response.json({ code: "already-started" }, { status: 409 });
					}
					if (url === "/api/styles") return Response.json({
						styles: [
							{ id: "socratic", name: "Socratic", description: "Ask", icon: "Lightbulb", builtin: true, requireQuestion: false },
							{ id: "user-custom", name: opts.liveName, description: "Live version", icon: "BookOpen", builtin: false, requireQuestion: opts.liveRequireQuestion },
						],
						hiddenBuiltins: [],
					});
					if (url === "/api/settings") return Response.json({ settings: { teaching: { lastStyleId: "user-custom" } } });
					if (url.endsWith("/stream")) return new Response("data: [DONE]\n\n");
					if (url === "/api/models") return Response.json({ providers: [], models: [] });
					return Response.json({ id: "renamed-style", messages: [], turnInFlight: false });
				},
			},
		);
		const host = mounted.document.body as unknown as HTMLElement;
		try {
			await tick();
			const snapshotCard = host.querySelector<HTMLElement>('[data-testid="teaching-style-snapshot:user-custom"]');
			const liveCard = host.querySelector<HTMLElement>('[data-testid="teaching-style-user-custom"]');
			assert.notEqual(snapshotCard, null, "snapshot card must render with distinct UI identity");
			assert.notEqual(liveCard, null, "live card with same id must remain selectable");
			assert.match(snapshotCard!.textContent!, new RegExp(opts.snapshotName));
			assert.match(liveCard!.textContent!, new RegExp(opts.liveName));
			assert.equal(snapshotCard!.getAttribute("aria-checked"), "true", "original snapshot must be active by default");
			assert.equal(liveCard!.getAttribute("aria-checked"), "false");

			// Default start preserves saved snapshot (omits styleId).
			await act(async () => host.querySelector<HTMLElement>('[data-testid="start-lesson"]')!.click());
			// Explicitly selecting live card with same id sends replacement styleId.
			await act(async () => liveCard!.click());
			assert.equal(liveCard!.getAttribute("aria-checked"), "true");
			assert.equal(snapshotCard!.getAttribute("aria-checked"), "false");
			await act(async () => host.querySelector<HTMLElement>('[data-testid="start-from-zero"]')!.click());
			// Switching back to snapshot omits styleId again.
			await act(async () => snapshotCard!.click());
			assert.equal(snapshotCard!.getAttribute("aria-checked"), "true");
			await act(async () => host.querySelector<HTMLElement>('[data-testid="start-lesson"]')!.click());

			assert.deepEqual(posts, [
				{ chatId: "renamed-style", input: { type: "start-lesson", mode: "probe" } },
				{ chatId: "renamed-style", input: { type: "start-lesson", mode: "from-zero", styleId: "user-custom" } },
				{ chatId: "renamed-style", input: { type: "start-lesson", mode: "probe" } },
			]);

			// Start from excludes the snapshot card so only live entries appear.
			await act(async () => host.querySelector<HTMLElement>('[data-testid="teaching-style-new"]')!.click());
			await tick();
			const startFromTrigger = host.querySelector<HTMLElement>('[data-testid="teaching-style-start-from"]')!;
			await act(async () => startFromTrigger.click());
			await tick();
			const options = [...dropdownMenu(startFromTrigger).querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].map((el) => ({ value: el.getAttribute("value"), label: el.textContent?.replace(/✓$/, "").trim() }));
			assert.deepEqual(options, [
				{ value: "", label: "Empty" },
				{ value: "socratic", label: "Socratic" },
				{ value: "user-custom", label: opts.liveName },
			]);
		} finally {
			await mounted.close();
			for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	};

	await runCase({ snapshotName: "Original Style", snapshotRequireQuestion: false, liveName: "Renamed Style", liveRequireQuestion: false });
	await runCase({ snapshotName: "Same Name", snapshotRequireQuestion: false, liveName: "Same Name", liveRequireQuestion: true });
});

test("TopicSplitOverlay makes actions inert during exit animation, guards Retry/refine/commit synchronously, and avoids close/commit race", async () => {
	const makeAnim = () => {
		const listeners = new Map<string, Array<() => void>>();
		return {
			addEventListener(type: string, cb: () => void) {
				listeners.set(type, [...(listeners.get(type) ?? []), cb]);
			},
			cancel() {},
			finish() {
				for (const cb of listeners.get("finish") ?? []) cb();
			},
		};
	};

	// Case 1: close starts exit animation -> actions become inert and synchronous Retry/refine/commit are blocked.
	{
		let planCalls = 0;
		let refineCalls = 0;
		let commitCalls = 0;
		let deleteCalls = 0;
		let closeDone: boolean[] = [];
		const anims: Array<ReturnType<typeof makeAnim>> = [];
		const initialDraft = {
			draftId: "55555555-5555-4555-8555-555555555555",
			subject: "Math",
			documents: [{ sourceId: "d1", name: "math.pdf", pages: 10 }],
			topics: [{ id: "t1", title: "Algebra", goal: "Basics", material: [{ kind: "pages" as const, sourceId: "d1", fromPage: 1, toPage: 10 }] }],
		};
		const files = [new File(["%PDF-1.4"], "math.pdf", { type: "application/pdf" })];
		const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		const prevMatchMedia = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");
		Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
		const mounted = await mountPluginChrome({ activate() {} }, (
			<TopicSplitOverlay
				open
				mode="create"
				files={files}
				instructions=""
				origin={{ top: 500, left: 100, right: 700, bottom: 650, width: 600, height: 150, radius: "16px" }}
				getOriginRect={() => ({ top: 500, left: 100, right: 700, bottom: 650, width: 600, height: 150, radius: "16px" })}
				onModelsNeeded={() => {}}
				onCloseComplete={(committed) => { closeDone.push(committed); }}
			/>
		), {
			pathname: "/",
			prepareDom(dom) {
				const proto = dom.window.HTMLElement.prototype;
				const prevAnimate = (proto as unknown as { animate?: unknown }).animate;
				Object.defineProperty(dom.window, "matchMedia", {
					configurable: true,
					value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
				});
				Object.defineProperty(globalThis, "matchMedia", { configurable: true, value: dom.window.matchMedia });
				Object.defineProperty(proto, "animate", {
					configurable: true,
					value() {
						const anim = makeAnim();
						anims.push(anim);
						return anim;
					},
				});
				return () => {
					if (prevAnimate !== undefined) Object.defineProperty(proto, "animate", { configurable: true, value: prevAnimate });
					else Reflect.deleteProperty(proto, "animate");
				};
			},
			fetch: async (input, init) => {
				const url = String(input);
				if (url === "/api/topic-split/plan") { planCalls++; return Response.json({ draft: initialDraft }); }
				if (url === "/api/topic-split/refine") { refineCalls++; return Response.json({ reply: "Outline updated.", draft: initialDraft }); }
				if (url === "/api/topic-split/commit") { commitCalls++; return Response.json({ groupId: "g", firstChatId: "c1", chatIds: ["c1"] }); }
				if (url.startsWith("/api/topic-split/drafts/") && init?.method === "DELETE") { deleteCalls++; return Response.json({ ok: true }); }
				return Response.json({ ok: true });
			},
		});
		const host = mounted.document.body as unknown as HTMLElement;
		const EventCtor = mounted.document.defaultView!.Event;
		try {
			await tick();
			await act(async () => { for (const a of anims.splice(0)) a.finish(); });
			await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="topic-split-start-plan"]')!.click());
			await tick();
			await act(async () => {
				setNativeInputValue(host.querySelector<HTMLInputElement>('[data-testid="topic-split-refine-input"]')!, "Split", EventCtor);
			});
			// Start closing and synchronously try to trigger refine + confirm BEFORE exit animation finishes.
			const closeBtn = host.querySelector<HTMLButtonElement>('[data-testid="topic-split-close"]')!;
			const confirmBtn = host.querySelector<HTMLButtonElement>('[data-testid="topic-split-confirm"]')!;
			const refineForm = host.querySelector<HTMLFormElement>('[data-testid="topic-split-refine-form"]')!;
			await act(async () => {
				closeBtn.click();
				submitForm(refineForm);
				confirmBtn.click();
			});
			assert.equal(planCalls, 1);
			assert.equal(refineCalls, 0, "refine must be synchronously guarded after close starts");
			assert.equal(commitCalls, 0, "commit must be synchronously guarded after close starts");
			assert.equal(deleteCalls, 1, "draft DELETE must run once on close");
			assert.equal(closeDone.length, 0, "onCloseComplete waits for exit animation");
			const inertContainer = host.querySelector('[data-testid="topic-split-motion"]')!.parentElement!;
			assert.equal(inertContainer.hasAttribute("inert"), true, "outline actions must be inert throughout exit animation");
			assert.equal(inertContainer.getAttribute("aria-hidden"), "true");
			assert.match(inertContainer.className, /pointer-events-none/);
			assert.equal(closeBtn.hasAttribute("inert"), true, "pinned close button must be inert during exit animation");

			// Finish exit animation -> onCloseComplete(false) runs.
			await act(async () => { for (const a of anims.splice(0)) a.finish(); });
			assert.deepEqual(closeDone, [false]);
		} finally {
			await mounted.close();
			if (prevMatchMedia) Object.defineProperty(globalThis, "matchMedia", prevMatchMedia);
			else Reflect.deleteProperty(globalThis, "matchMedia");
			for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}

	// Case 2: confirm + close in the same tick before React re-renders phase="committing" must NOT race accepted commit.
	{
		let releaseCommit!: (res: Response) => void;
		let commitCalls = 0;
		let deleteCalls = 0;
		const closeDone: boolean[] = [];
		const initialDraft = {
			draftId: "66666666-6666-4666-8666-666666666666",
			subject: "Physics",
			documents: [{ sourceId: "d1", name: "phys.pdf", pages: 10 }],
			topics: [{ id: "t1", title: "Motion", goal: "Basics", material: [{ kind: "pages" as const, sourceId: "d1", fromPage: 1, toPage: 10 }] }],
		};
		const files = [new File(["%PDF-1.4"], "phys.pdf", { type: "application/pdf" })];
		const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		const prevMatchMedia = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");
		Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
		const mounted = await mountPluginChrome({ activate() {} }, (
			<TopicSplitOverlay
				open
				mode="create"
				files={files}
				instructions=""
				origin={null}
				getOriginRect={() => null}
				onModelsNeeded={() => {}}
				onCloseComplete={(committed) => { closeDone.push(committed); }}
			/>
		), {
			pathname: "/",
			prepareDom(dom) {
				Object.defineProperty(dom.window, "matchMedia", {
					configurable: true,
					value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
				});
				Object.defineProperty(globalThis, "matchMedia", { configurable: true, value: dom.window.matchMedia });
				return () => {};
			},
			fetch: async (input, init) => {
				const url = String(input);
				if (url === "/api/topic-split/plan") return Response.json({ draft: initialDraft });
				if (url === "/api/topic-split/commit") {
					commitCalls++;
					return new Promise<Response>((resolve) => { releaseCommit = resolve; });
				}
				if (url.startsWith("/api/topic-split/drafts/") && init?.method === "DELETE") { deleteCalls++; return Response.json({ ok: true }); }
				return Response.json({ ok: true });
			},
		});
		const host = mounted.document.body as unknown as HTMLElement;
		try {
			await tick();
			await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="topic-split-start-plan"]')!.click());
			await tick();
			const confirmBtn = host.querySelector<HTMLButtonElement>('[data-testid="topic-split-confirm"]')!;
			const closeBtn = host.querySelector<HTMLButtonElement>('[data-testid="topic-split-close"]')!;
			await act(async () => {
				confirmBtn.click();
				confirmBtn.click();
				closeBtn.click();
			});
			assert.equal(commitCalls, 1, "double-click confirm must only send one commit");
			assert.equal(deleteCalls, 0, "same-tick close must not DELETE draft while commit is in flight");
			assert.deepEqual(closeDone, [], "same-tick close must not dismiss overlay while commit is in flight");
			await act(async () => {
				releaseCommit(Response.json({ groupId: "g1", firstChatId: "c1", chatIds: ["c1"] }));
			});
			await tick();
			assert.deepEqual(closeDone, [true], "accepted commit completes cleanly");
			assert.equal(deleteCalls, 0, "accepted commit must never send draft DELETE");
		} finally {
			await mounted.close();
			if (prevMatchMedia) Object.defineProperty(globalThis, "matchMedia", prevMatchMedia);
			else Reflect.deleteProperty(globalThis, "matchMedia");
			for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
});

test("TopicSplitOverlay shows contextual intro without /plan or setup on mount, close, or reopen; handles planning errors, and restores the edited draft", async () => {
	let planCalls = 0;
	let modelsNeededCalls = 0;
	let replaceFile: (() => void) | null = null;
	let draftDeletes = 0;
	let setOpenExternal: ((open: boolean) => void) | null = null;
	const files = [new File(["%PDF-1.4"], "notes.pdf", { type: "application/pdf" })];
	const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });

	function Harness() {
		const [open, setOpen] = React.useState(true);
		const [attachedFiles, setAttachedFiles] = React.useState(files);
		replaceFile = () => setAttachedFiles([new File(["different bytes"], files[0]!.name, { type: "application/pdf" })]);
		setOpenExternal = setOpen;
		return (
			<TopicSplitOverlay
				open={open}
				rememberPlan
				mode="create"
				files={attachedFiles}
				instructions=""
				origin={null}
				getOriginRect={() => null}
				onModelsNeeded={() => { modelsNeededCalls++; }}
				onCloseComplete={() => { setOpen(false); }}
			/>
		);
	}

	const nested429 = JSON.stringify({
		error: {
			code: 429,
			message: JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded" } }),
			status: "RESOURCE_EXHAUSTED",
		},
	});

	const mounted = await mountPluginChrome({ activate() {} }, <Harness />, {
		strictMode: true,
		pathname: "/",
		fetch: async (input) => {
			if (String(input) === "/api/topic-split/plan") {
				planCalls++;
				if (planCalls === 1) {
					return new Response(JSON.stringify({ error: nested429 }), {
						status: 429,
						headers: { "Content-Type": "application/json" },
					});
				}
				if (planCalls === 2) return new Response("<html>502 Bad Gateway</html>", { status: 502 });
				return Response.json({ draft: {
					draftId: "77777777-7777-4777-8777-777777777777",
					subject: "Original subject",
					documents: [{ sourceId: "d1", name: "notes.pdf", pages: 2 }],
					topics: [{ id: "t1", title: "First topic", goal: "Understand it", material: [] }],
				} });
			}
			if (String(input).startsWith("/api/topic-split/drafts/")) draftDeletes++;
			return Response.json({ ok: true });
		},
	});
	const host = mounted.document.body as unknown as HTMLElement;
	try {
		await tick();
		assert.equal(planCalls, 0, "mount must not call /plan");
		assert.equal(modelsNeededCalls, 0, "mount must not call onModelsNeeded");
		assert.match(host.querySelector('[data-testid="topic-split-intro"]')!.textContent!, /editable topic outline/i);
		assert.match(host.querySelector('[data-testid="topic-split-intro-files"]')!.textContent!, /notes\.pdf/);
		assert.equal(host.querySelector('[data-testid="topic-split-start-plan"]')!.textContent!.trim(), "Plan topics");

		// Close and reopen -> still no automatic /plan or setup call.
		await act(async () => setOpenExternal!(false));
		await tick();
		await act(async () => setOpenExternal!(true));
		await tick();
		assert.equal(planCalls, 0, "reopen must not call /plan");
		assert.equal(modelsNeededCalls, 0, "reopen must not call onModelsNeeded");

		// Explicit click triggers /plan; nested 429 is sanitized and offers explicit Switch model + Retry.
		await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="topic-split-start-plan"]')!.click());
		await tick();
		assert.equal(planCalls, 1);
		assert.equal(modelsNeededCalls, 0, "429 must not auto-open setup");
		const errText = host.querySelector('[data-testid="topic-split-error"]')!.textContent!;
		assert.match(errText, /quota|rate limit/i);
		assert.doesNotMatch(errText, /[{}[\]]|RESOURCE_EXHAUSTED/i);
		assert.notEqual(host.querySelector('[data-testid="topic-split-switch-model"]'), null);
		assert.notEqual(host.querySelector('[data-testid="topic-split-retry-plan"]'), null);

		// Clicking Switch model invokes onModelsNeeded explicitly.
		await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="topic-split-switch-model"]')!.click());
		assert.equal(modelsNeededCalls, 1);

		// Clicking Retry sends second /plan; malformed HTML body never leaks.
		await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="topic-split-retry-plan"]')!.click());
		await tick();
		assert.equal(planCalls, 2);
		const retryErrText = host.querySelector('[data-testid="topic-split-error"]')!.textContent!;
		assert.doesNotMatch(retryErrText, /<html>|Bad Gateway/i);
		assert.match(retryErrText, /Could not plan topics/i);

		await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="topic-split-retry-plan"]')!.click());
		await tick();
		const subjectInput = () => host.querySelector<HTMLInputElement>('[data-testid="topic-split-subject"]')!;
		const firstTopic = () => host.querySelector<HTMLInputElement>('[data-testid="topic-split-check-t1"]')!;
		await act(async () => setNativeInputValue(subjectInput(), "Edited subject", mounted.document.defaultView!.Event));
		await act(async () => firstTopic().click());
		await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="topic-split-close"]')!.click());
		assert.equal(host.querySelector('[data-testid="topic-split-overlay"]'), null);

		await act(async () => setOpenExternal!(true));
		assert.equal(subjectInput().value, "Edited subject");
		assert.equal(firstTopic().checked, false);
		assert.equal(planCalls, 3);
		assert.equal(draftDeletes, 0);

		await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="topic-split-close"]')!.click());
		await act(async () => {
			replaceFile!();
			setOpenExternal!(true);
		});
		assert.ok(host.querySelector('[data-testid="topic-split-start-plan"]'));
		assert.equal(planCalls, 3);
	} finally {
		await mounted.close();
		for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});

test("TopicSplitOverlay reverses close from live mid-animation geometry toward current composer rect", async () => {
	const animateCalls: Array<{ testId: string | null; keyframes: Keyframe[]; options: KeyframeAnimationOptions }> = [];
	const anims: Array<{ listeners: Map<string, Array<() => void>>; cancel: () => void; finish: () => void }> = [];
	let closeDone: boolean[] = [];
	let currentComposerRect = { top: 560, left: 360, right: 860, bottom: 680, width: 500, height: 120, radius: "16px" };
	const files = [new File(["%PDF-1.4"], "notes.pdf", { type: "application/pdf" })];
	const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	const prevMatchMedia = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");
	Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });

	const mounted = await mountPluginChrome({ activate() {} }, (
		<div>
			<aside data-sidebar="" aria-hidden="false" />
			<main data-testid="file-path-drop-zone" />
			<TopicSplitOverlay
				open
				mode="create"
				files={files}
				instructions=""
				origin={{ top: 540, left: 340, right: 840, bottom: 670, width: 500, height: 130, radius: "16px" }}
				getOriginRect={() => currentComposerRect}
				onModelsNeeded={() => {}}
				onCloseComplete={(committed) => { closeDone.push(committed); }}
			/>
		</div>
	), {
		pathname: "/",
		prepareDom(dom) {
			const proto = dom.window.HTMLElement.prototype;
			const prevGetRect = proto.getBoundingClientRect;
			const prevAnimate = (proto as unknown as { animate?: unknown }).animate;
			Object.defineProperty(dom.window, "innerWidth", { configurable: true, value: 1200 });
			Object.defineProperty(dom.window, "innerHeight", { configurable: true, value: 800 });
			Object.defineProperty(dom.window.document.documentElement, "clientWidth", { configurable: true, value: 1200 });
			Object.defineProperty(dom.window.document.documentElement, "clientHeight", { configurable: true, value: 800 });
			Object.defineProperty(dom.window, "matchMedia", {
				configurable: true,
				value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
			});
			Object.defineProperty(globalThis, "matchMedia", { configurable: true, value: dom.window.matchMedia });
			proto.getBoundingClientRect = function (this: HTMLElement) {
				const tid = this.getAttribute("data-testid");
				if (tid === "file-path-drop-zone") {
					return { top: 0, left: 288, right: 1200, bottom: 800, width: 912, height: 800, x: 288, y: 0, toJSON() {} } as DOMRect;
				}
				if (this.hasAttribute("data-sidebar")) {
					return { top: 0, left: 0, right: 288, bottom: 800, width: 288, height: 800, x: 0, y: 0, toJSON() {} } as DOMRect;
				}
				if (tid === "topic-split-overlay") {
					// Simulate an interrupted mid-open frame (halfway between bubble and pane).
					return { top: 270, left: 314, right: 1030, bottom: 735, width: 716, height: 465, x: 314, y: 270, toJSON() {} } as DOMRect;
				}
				return prevGetRect.call(this);
			};
			Object.defineProperty(proto, "animate", {
				configurable: true,
				value(this: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
					animateCalls.push({ testId: this.getAttribute("data-testid"), keyframes, options });
					const listeners = new Map<string, Array<() => void>>();
					const anim = {
						listeners,
						addEventListener(type: string, cb: () => void) {
							listeners.set(type, [...(listeners.get(type) ?? []), cb]);
						},
						cancel() {},
						finish() {
							for (const cb of listeners.get("finish") ?? []) cb();
						},
					};
					anims.push(anim);
					return anim;
				},
			});
			return () => {
				proto.getBoundingClientRect = prevGetRect;
				if (prevAnimate !== undefined) Object.defineProperty(proto, "animate", { configurable: true, value: prevAnimate });
				else Reflect.deleteProperty(proto, "animate");
			};
		},
		fetch: async () => Response.json({ ok: true }),
	});
	const host = mounted.document.body as unknown as HTMLElement;
	try {
		await tick();
		// Close rapidly WITHOUT finishing the open animation first.
		currentComposerRect = { top: 580, left: 380, right: 880, bottom: 700, width: 500, height: 120, radius: "20px" };
		animateCalls.length = 0;
		const closeBtn = host.querySelector<HTMLButtonElement>('[data-testid="topic-split-close"]')!;
		await act(async () => { closeBtn.click(); });
		const closeFrame = animateCalls.find((c) => c.testId === "topic-split-overlay")!;
		assert.ok(closeFrame, "rapid close must animate panel frame");
		assert.equal(closeFrame.keyframes[0]!.top, "270px", "must reverse from live mid-open top, not snap to 0px");
		assert.equal(closeFrame.keyframes[0]!.left, "314px", "must reverse from live mid-open left");
		assert.equal(closeFrame.keyframes[0]!.width, "716px", "must reverse from live mid-open width");
		assert.equal(closeFrame.keyframes[1]!.top, "580px", "must target current resolved composer top");
		assert.equal(closeFrame.keyframes[1]!.left, "380px", "must target current resolved composer left");
		assert.equal(closeFrame.keyframes[1]!.borderRadius, "20px", "must target current composer border radius");
		assert.ok((closeFrame.options.duration as number) > 0 && (closeFrame.options.duration as number) < 340, "mid-open reverse should use proportional duration");
		assert.equal(closeDone.length, 0);
		await act(async () => { for (const a of anims.splice(0)) a.finish(); });
		assert.deepEqual(closeDone, [false]);
	} finally {
		await mounted.close();
		if (prevMatchMedia) Object.defineProperty(globalThis, "matchMedia", prevMatchMedia);
		else Reflect.deleteProperty(globalThis, "matchMedia");
		for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});

test("measureMainPaneBounds respects sidebar width, collapsed sidebar, real scrollbar, and empty scrollbar-gutter", async () => {
	const mounted = await mountPluginChrome({ activate() {} }, (
		<div>
			<aside data-sidebar="" aria-hidden="false" />
			<main data-testid="file-path-drop-zone" />
		</div>
	), {
		pathname: "/",
		prepareDom(dom) {
			const proto = dom.window.HTMLElement.prototype;
			const prevGetRect = proto.getBoundingClientRect;
			let mode: "open" | "collapsed" | "real-scrollbar" | "empty-gutter" = "open";
			(dom.window as unknown as { __setMode: (m: typeof mode) => void }).__setMode = (m) => { mode = m; };
			Object.defineProperty(dom.window, "innerWidth", { configurable: true, get: () => 1280 });
			Object.defineProperty(dom.window, "innerHeight", { configurable: true, value: 720 });
			Object.defineProperty(dom.window.document.documentElement, "clientWidth", { configurable: true, get: () => 1280 });
			Object.defineProperty(dom.window.document.documentElement, "clientHeight", { configurable: true, value: 720 });
			Object.defineProperty(dom.window.document.documentElement, "scrollHeight", { configurable: true, get: () => (mode === "real-scrollbar" ? 1200 : 720) });
			Object.defineProperty(dom.window.document.body, "clientWidth", { configurable: true, get: () => (mode === "real-scrollbar" || mode === "empty-gutter" ? 1265 : 1280) });
			proto.getBoundingClientRect = function (this: HTMLElement) {
				if (this.hasAttribute("data-sidebar")) {
					const w = mode === "collapsed" ? 0 : 288;
					return { top: 0, left: 0, right: w, bottom: 720, width: w, height: 720, x: 0, y: 0, toJSON() {} } as DOMRect;
				}
				if (this.getAttribute("data-testid") === "file-path-drop-zone") {
					const left = mode === "collapsed" ? 0 : 288;
					const right = mode === "real-scrollbar" || mode === "empty-gutter" ? 1265 : 1280;
					return { top: 0, left, right, bottom: 720, width: right - left, height: 720, x: left, y: 0, toJSON() {} } as DOMRect;
				}
				return prevGetRect.call(this);
			};
			return () => { proto.getBoundingClientRect = prevGetRect; };
		},
	});
	try {
		const win = mounted.document.defaultView as unknown as { __setMode: (m: "open" | "collapsed" | "real-scrollbar" | "empty-gutter") => void };
		const main = mounted.document.querySelector<HTMLElement>('[data-testid="file-path-drop-zone"]')!;
		const aside = mounted.document.querySelector<HTMLElement>("aside[data-sidebar]")!;
		assert.deepEqual(measureMainPaneBounds(main), { top: 0, left: 288, right: 1280, bottom: 720, width: 992, height: 720 });
		win.__setMode("real-scrollbar");
		assert.deepEqual(measureMainPaneBounds(main), { top: 0, left: 288, right: 1265, bottom: 720, width: 977, height: 720 });
		win.__setMode("empty-gutter");
		assert.deepEqual(measureMainPaneBounds(main), { top: 0, left: 288, right: 1280, bottom: 720, width: 992, height: 720 });
		win.__setMode("collapsed");
		aside.setAttribute("aria-hidden", "true");
		assert.deepEqual(measureMainPaneBounds(main), { top: 0, left: 0, right: 1280, bottom: 720, width: 1280, height: 720 });
	} finally {
		await mounted.close();
	}
});

test("measureMainPaneBounds ignores fixed and absolute mobile drawers while keeping docked desktop sidebar offset", async () => {
	const mounted = await mountPluginChrome({ activate() {} }, (
		<div>
			<aside data-sidebar="" aria-hidden="false" />
			<main data-testid="file-path-drop-zone" />
		</div>
	), {
		pathname: "/",
		prepareDom(dom) {
			const proto = dom.window.HTMLElement.prototype;
			const prevGetRect = proto.getBoundingClientRect;
			const prevGetComputedStyle = dom.window.getComputedStyle;
			let vw = 390;
			let mainLeft = 0;
			let asidePos: "fixed" | "absolute" | "relative" | "static" = "fixed";
			(dom.window as unknown as {
				__setViewport: (w: number, l: number) => void;
				__setAsidePos: (p: typeof asidePos) => void;
			}).__setViewport = (w, l) => { vw = w; mainLeft = l; };
			(dom.window as unknown as {
				__setAsidePos: (p: typeof asidePos) => void;
			}).__setAsidePos = (p) => { asidePos = p; };
			Object.defineProperty(dom.window, "innerWidth", { configurable: true, get: () => vw });
			Object.defineProperty(dom.window, "innerHeight", { configurable: true, value: 844 });
			Object.defineProperty(dom.window.document.documentElement, "clientWidth", { configurable: true, get: () => vw });
			Object.defineProperty(dom.window.document.documentElement, "clientHeight", { configurable: true, value: 844 });
			Object.defineProperty(dom.window.document.documentElement, "scrollHeight", { configurable: true, value: 844 });
			Object.defineProperty(dom.window.document.body, "clientWidth", { configurable: true, get: () => vw });
			const wrappedGetComputedStyle = (el: Element, pseudo?: string | null) => {
				const base = prevGetComputedStyle.call(dom.window, el, pseudo);
				if (el.hasAttribute("data-sidebar")) {
					return new Proxy(base, {
						get(target, prop) {
							if (prop === "position") return asidePos;
							if (prop === "visibility") return "visible";
							if (prop === "display") return "block";
							const val = Reflect.get(target, prop, target);
							return typeof val === "function" ? val.bind(target) : val;
						},
					});
				}
				return base;
			};
			Object.defineProperty(dom.window, "getComputedStyle", { configurable: true, value: wrappedGetComputedStyle });
			Object.defineProperty(globalThis, "getComputedStyle", { configurable: true, value: wrappedGetComputedStyle });
			proto.getBoundingClientRect = function (this: HTMLElement) {
				if (this.hasAttribute("data-sidebar")) {
					return { top: 0, left: 0, right: 288, bottom: 844, width: 288, height: 844, x: 0, y: 0, toJSON() {} } as DOMRect;
				}
				if (this.getAttribute("data-testid") === "file-path-drop-zone") {
					return { top: 0, left: mainLeft, right: vw, bottom: 844, width: vw - mainLeft, height: 844, x: mainLeft, y: 0, toJSON() {} } as DOMRect;
				}
				return prevGetRect.call(this);
			};
			return () => {
				proto.getBoundingClientRect = prevGetRect;
				Object.defineProperty(dom.window, "getComputedStyle", { configurable: true, value: prevGetComputedStyle });
				Object.defineProperty(globalThis, "getComputedStyle", { configurable: true, value: prevGetComputedStyle });
			};
		},
	});
	try {
		const win = mounted.document.defaultView as unknown as {
			__setViewport: (w: number, l: number) => void;
			__setAsidePos: (p: "fixed" | "absolute" | "relative" | "static") => void;
		};
		const main = mounted.document.querySelector<HTMLElement>('[data-testid="file-path-drop-zone"]')!;

		// Narrow viewport with open fixed mobile drawer -> full viewport width (no 288px subtraction).
		win.__setAsidePos("fixed");
		assert.deepEqual(measureMainPaneBounds(main), { top: 0, left: 0, right: 390, bottom: 844, width: 390, height: 844 });

		// Narrow viewport with open absolute mobile drawer -> full viewport width.
		win.__setAsidePos("absolute");
		assert.deepEqual(measureMainPaneBounds(main), { top: 0, left: 0, right: 390, bottom: 844, width: 390, height: 844 });

		// Desktop docked in-flow sidebar (relative / static) -> preserves 288px left offset.
		win.__setViewport(1280, 288);
		win.__setAsidePos("relative");
		assert.deepEqual(measureMainPaneBounds(main), { top: 0, left: 288, right: 1280, bottom: 844, width: 992, height: 844 });

		win.__setAsidePos("static");
		assert.deepEqual(measureMainPaneBounds(main), { top: 0, left: 288, right: 1280, bottom: 844, width: 992, height: 844 });
	} finally {
		await mounted.close();
	}
});

test("TopicSplitOverlay retargets mid-flight opening and closing morphs on resize/sidebar change without restarting on unrelated notifications", async () => {
	interface AnimCall {
		testId: string | null;
		keyframes: Keyframe[];
		options: KeyframeAnimationOptions;
	}
	const animateCalls: AnimCall[] = [];
	const anims: Array<{ cancelCount: number; addEventListener: (t: string, cb: () => void) => void; cancel: () => void; finish: () => void }> = [];
	const roCallbacks: Array<() => void> = [];
	const closeDone: boolean[] = [];

	let vw = 1280;
	let vh = 800;
	let sidebarWidth = 288;
	let sidebarPosition: "static" | "fixed" = "static";
	let mainLeft = 288;
	let liveFrameRect = { top: 260, left: 300, width: 640, height: 420 };
	let liveFrameRadius = "8px";
	let liveMotionOpacity = "0.52";
	let liveMotionTransform = "matrix(0.97, 0, 0, 0.97, 0, -14)";
	let currentComposerRect: { top: number; left: number; right: number; bottom: number; width: number; height: number; radius: string } | null = {
		top: 560, left: 360, right: 860, bottom: 680, width: 500, height: 120, radius: "16px",
	};

	const files = [new File(["%PDF-1.4"], "notes.pdf", { type: "application/pdf" })];
	const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	const prevMatchMedia = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");
	class FakeResizeObserver {
		private cb: () => void;
		constructor(cb: () => void) {
			this.cb = cb;
			roCallbacks.push(cb);
		}
		observe() {}
		unobserve() {}
		disconnect() {
			const idx = roCallbacks.indexOf(this.cb);
			if (idx >= 0) roCallbacks.splice(idx, 1);
		}
	}
	Object.assign(globalThis, { React, ResizeObserver: FakeResizeObserver });

	const mounted = await mountPluginChrome({ activate() {} }, (
		<div>
			<aside data-sidebar="" aria-hidden="false" />
			<main data-testid="file-path-drop-zone" />
			<TopicSplitOverlay
				open
				mode="create"
				files={files}
				instructions=""
				origin={{ top: 560, left: 360, right: 860, bottom: 680, width: 500, height: 120, radius: "16px" }}
				getOriginRect={() => currentComposerRect}
				onModelsNeeded={() => {}}
				onCloseComplete={(committed) => { closeDone.push(committed); }}
			/>
		</div>
	), {
		strictMode: true,
		pathname: "/",
		prepareDom(dom) {
			const proto = dom.window.HTMLElement.prototype;
			const prevGetRect = proto.getBoundingClientRect;
			const prevAnimate = (proto as unknown as { animate?: unknown }).animate;
			const prevGetComputedStyle = dom.window.getComputedStyle;
			Object.defineProperty(dom.window, "innerWidth", { configurable: true, get: () => vw });
			Object.defineProperty(dom.window, "innerHeight", { configurable: true, get: () => vh });
			Object.defineProperty(dom.window.document.documentElement, "clientWidth", { configurable: true, get: () => vw });
			Object.defineProperty(dom.window.document.documentElement, "clientHeight", { configurable: true, get: () => vh });
			Object.defineProperty(dom.window.document.documentElement, "scrollHeight", { configurable: true, get: () => vh });
			Object.defineProperty(dom.window.document.body, "clientWidth", { configurable: true, get: () => vw });
			Object.defineProperty(dom.window, "matchMedia", {
				configurable: true,
				value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
			});
			Object.defineProperty(globalThis, "matchMedia", { configurable: true, value: dom.window.matchMedia });
			Object.defineProperty(dom.window, "getComputedStyle", {
				configurable: true,
				value(el: Element, pseudo?: string | null) {
					const base = prevGetComputedStyle.call(dom.window, el, pseudo);
					const tid = el.getAttribute("data-testid");
					if (el.hasAttribute("data-sidebar")) {
						return new Proxy(base, {
							get(target, prop) {
								if (prop === "position") return sidebarPosition;
								if (prop === "visibility") return "visible";
								if (prop === "display") return "block";
								const val = Reflect.get(target, prop, target);
								return typeof val === "function" ? val.bind(target) : val;
							},
						});
					}
					if (tid === "topic-split-overlay") {
						return new Proxy(base, {
							get(target, prop) {
								if (prop === "borderTopLeftRadius") return liveFrameRadius;
								if (prop === "borderTopWidth") return "1px";
								if (prop === "borderTopColor") return "rgb(100, 100, 100)";
								if (prop === "boxShadow") return "none";
								const val = Reflect.get(target, prop, target);
								return typeof val === "function" ? val.bind(target) : val;
							},
						});
					}
					if (tid === "topic-split-motion") {
						return new Proxy(base, {
							get(target, prop) {
								if (prop === "opacity") return liveMotionOpacity;
								if (prop === "transform") return liveMotionTransform;
								const val = Reflect.get(target, prop, target);
								return typeof val === "function" ? val.bind(target) : val;
							},
						});
					}
					return base;
				},
			});
			proto.getBoundingClientRect = function (this: HTMLElement) {
				const tid = this.getAttribute("data-testid");
				if (this.hasAttribute("data-sidebar")) {
					return { top: 0, left: 0, right: sidebarWidth, bottom: vh, width: sidebarWidth, height: vh, x: 0, y: 0, toJSON() {} } as DOMRect;
				}
				if (tid === "file-path-drop-zone") {
					return { top: 0, left: mainLeft, right: vw, bottom: vh, width: Math.max(0, vw - mainLeft), height: vh, x: mainLeft, y: 0, toJSON() {} } as DOMRect;
				}
				if (tid === "topic-split-overlay") {
					return {
						top: liveFrameRect.top,
						left: liveFrameRect.left,
						right: liveFrameRect.left + liveFrameRect.width,
						bottom: liveFrameRect.top + liveFrameRect.height,
						width: liveFrameRect.width,
						height: liveFrameRect.height,
						x: liveFrameRect.left,
						y: liveFrameRect.top,
						toJSON() {},
					} as DOMRect;
				}
				return prevGetRect.call(this);
			};
			Object.defineProperty(proto, "animate", {
				configurable: true,
				value(this: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
					animateCalls.push({ testId: this.getAttribute("data-testid"), keyframes, options });
					const listeners = new Map<string, Array<() => void>>();
					const anim = {
						cancelCount: 0,
						addEventListener(type: string, cb: () => void) {
							listeners.set(type, [...(listeners.get(type) ?? []), cb]);
						},
						cancel() {
							anim.cancelCount++;
						},
						finish() {
							for (const cb of listeners.get("finish") ?? []) cb();
						},
					};
					anims.push(anim);
					return anim;
				},
			});
			return () => {
				proto.getBoundingClientRect = prevGetRect;
				Object.defineProperty(dom.window, "getComputedStyle", { configurable: true, value: prevGetComputedStyle });
				if (prevAnimate !== undefined) Object.defineProperty(proto, "animate", { configurable: true, value: prevAnimate });
				else Reflect.deleteProperty(proto, "animate");
			};
		},
		fetch: async () => Response.json({ ok: true }),
	});
	const win = mounted.document.defaultView!;
	const host = mounted.document.body as unknown as HTMLElement;
	try {
		await tick();
		const fireRO = async () => {
			await act(async () => { for (const cb of roCallbacks.slice()) cb(); });
		};

		// 1) Unrelated RO / subpixel resize while opening must NOT restart morph.
		const openBeforeNoise = animateCalls.filter((c) => c.testId === "topic-split-overlay").length;
		await fireRO();
		vw = 1280.3;
		await act(async () => { win.dispatchEvent(new win.Event("resize")); });
		assert.equal(animateCalls.filter((c) => c.testId === "topic-split-overlay").length, openBeforeNoise, "unchanged/subpixel destination must not restart open morph");

		// 2) Degenerate zero-size viewport must NOT retarget open morph.
		vw = 0;
		vh = 0;
		await act(async () => { win.dispatchEvent(new win.Event("resize")); });
		assert.equal(animateCalls.filter((c) => c.testId === "topic-split-overlay").length, openBeforeNoise, "degenerate rect must not restart open morph");

		// 3) Real resize + sidebar collapse to fixed drawer mid-flight during OPENING -> retargets from live visual bounds & compositor styles.
		vw = 800;
		vh = 900;
		sidebarWidth = 288;
		sidebarPosition = "fixed";
		mainLeft = 0;
		liveFrameRect = { top: 210, left: 295, width: 520, height: 460 };
		liveFrameRadius = "6px";
		liveMotionOpacity = "0.55";
		liveMotionTransform = "matrix(0.98, 0, 0, 0.98, 0, -10)";
		await act(async () => { win.dispatchEvent(new win.Event("resize")); });
		const openFrameCalls = animateCalls.filter((c) => c.testId === "topic-split-overlay");
		assert.equal(openFrameCalls.length, openBeforeNoise + 1, "mid-flight resize must retarget open morph once");
		const retargetedOpen = openFrameCalls.at(-1)!;
		assert.equal(retargetedOpen.keyframes[0]!.top, "210px", "retarget open must start from live top");
		assert.equal(retargetedOpen.keyframes[0]!.left, "295px", "retarget open must start from live left");
		assert.equal(retargetedOpen.keyframes[0]!.borderRadius, "6px", "retarget open must preserve live borderRadius");
		assert.equal(retargetedOpen.keyframes[1]!.left, "0px", "retarget open must ignore fixed drawer and target left 0");
		assert.equal(retargetedOpen.keyframes[1]!.width, "800px", "retarget open must target full new viewport width");
		assert.equal(retargetedOpen.keyframes[1]!.height, "900px", "retarget open must target new viewport height");
		const retargetedOpenMotion = animateCalls.filter((c) => c.testId === "topic-split-motion").at(-1)!;
		assert.equal(retargetedOpenMotion.keyframes[0]!.opacity, 0.55, "retarget open motion must continue from live opacity");
		assert.equal(retargetedOpenMotion.keyframes[0]!.transform, liveMotionTransform, "retarget open motion must continue from live transform");

		// Duplicate notification at settled new bounds must NOT restart again.
		await fireRO();
		assert.equal(animateCalls.filter((c) => c.testId === "topic-split-overlay").length, openBeforeNoise + 1, "repeated notification for same retargeted bounds must not restart");

		// 4) Start closing mid-flight, then resize/move composer mid-flight during CLOSING -> retargets closing morph!
		liveFrameRect = { top: 100, left: 100, width: 650, height: 680 };
		liveFrameRadius = "4px";
		liveMotionOpacity = "0.72";
		liveMotionTransform = "matrix(0.99, 0, 0, 0.99, 0, -4)";
		currentComposerRect = { top: 640, left: 120, right: 620, bottom: 760, width: 500, height: 120, radius: "16px" };
		animateCalls.length = 0;
		const closeBtn = host.querySelector<HTMLButtonElement>('[data-testid="topic-split-close"]')!;
		await act(async () => { closeBtn.click(); });
		assert.equal(animateCalls.filter((c) => c.testId === "topic-split-overlay").length, 1);

		// Null or unchanged composer rect must NOT restart close morph.
		const savedComposer = currentComposerRect;
		currentComposerRect = null;
		await fireRO();
		currentComposerRect = savedComposer;
		await fireRO();
		assert.equal(animateCalls.filter((c) => c.testId === "topic-split-overlay").length, 1, "null or unchanged origin must not restart close morph");

		// Composer moves during close (e.g. sidebar opened on wider desktop).
		liveFrameRect = { top: 340, left: 110, width: 580, height: 420 };
		liveFrameRadius = "10px";
		liveMotionOpacity = "0.28";
		liveMotionTransform = "matrix(0.96, 0, 0, 0.96, 0, -18)";
		currentComposerRect = { top: 610, left: 420, right: 980, bottom: 740, width: 560, height: 130, radius: "22px" };
		await act(async () => { win.dispatchEvent(new win.Event("resize")); });
		const closeFrameCalls = animateCalls.filter((c) => c.testId === "topic-split-overlay");
		assert.equal(closeFrameCalls.length, 2, "mid-flight close resize must retarget close morph once");
		const retargetedClose = closeFrameCalls[1]!;
		assert.equal(retargetedClose.keyframes[0]!.top, "340px", "retarget close must start from live top");
		assert.equal(retargetedClose.keyframes[0]!.left, "110px", "retarget close must start from live left");
		assert.equal(retargetedClose.keyframes[0]!.borderRadius, "10px", "retarget close must preserve live radius");
		assert.equal(retargetedClose.keyframes[1]!.top, "610px", "retarget close must target fresh composer top");
		assert.equal(retargetedClose.keyframes[1]!.left, "420px", "retarget close must target fresh composer left");
		assert.equal(retargetedClose.keyframes[1]!.width, "560px", "retarget close must target fresh composer width");
		assert.equal(retargetedClose.keyframes[1]!.borderRadius, "22px", "retarget close must target fresh composer radius");
		const retargetedCloseMotion = animateCalls.filter((c) => c.testId === "topic-split-motion").at(-1)!;
		assert.equal(retargetedCloseMotion.keyframes[0]!.opacity, "0.28", "retarget close motion must continue from live opacity");
		assert.equal(retargetedCloseMotion.keyframes[0]!.transform, liveMotionTransform, "retarget close motion must continue from live transform");

		// Finish retargeted close animation -> final inline style matches fresh composer (no snap/flash) and onCloseComplete fires once.
		const overlay = host.querySelector<HTMLElement>('[data-testid="topic-split-overlay"]')!;
		await act(async () => { for (const a of anims.slice()) a.finish(); });
		assert.equal(overlay.style.top, "610px");
		assert.equal(overlay.style.left, "420px");
		assert.equal(overlay.style.width, "560px");
		assert.equal(overlay.style.borderRadius, "22px");
		assert.deepEqual(closeDone, [false]);
	} finally {
		await mounted.close();
		if (prevMatchMedia) Object.defineProperty(globalThis, "matchMedia", prevMatchMedia);
		else Reflect.deleteProperty(globalThis, "matchMedia");
		for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});

test("HomeDocumentsProvider preserves actual File objects across unmount/remount and clears only sent files", async () => {
	const fileA = new File(["alpha"], "alpha.md", { type: "text/markdown" });
	const fileB = new File(["beta"], "beta.md", { type: "text/markdown" });
	const fileC = new File(["gamma"], "gamma.md", { type: "text/markdown" });
	let homeApi: ReturnType<typeof useHomeDocuments> | null = null;
	let setRoute: ((route: "home" | "chat") => void) | null = null;

	function MockHome() {
		const docs = useHomeDocuments();
		homeApi = docs;
		return (
			<div data-testid="mock-home">
				{docs.documents.map((file) => (
					<span key={file.name} data-testid="mock-home-file">{file.name}</span>
				))}
			</div>
		);
	}

	function MockChat() {
		return <div data-testid="mock-chat">chat</div>;
	}

	function App() {
		const [route, updateRoute] = React.useState<"home" | "chat">("home");
		setRoute = updateRoute;
		return (
			<HomeDocumentsProvider>
				{route === "home" ? <MockHome /> : <MockChat />}
			</HomeDocumentsProvider>
		);
	}

	const descriptors = new Map(["React", "ResizeObserver"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	const mounted = await mountPluginChrome({ activate() {} }, <App />, { pathname: "/" });
	const host = mounted.document.body as unknown as HTMLElement;
	try {
		await tick();
		await act(async () => homeApi!.setDocuments([fileA, fileB]));
		await tick();
		assert.deepEqual(
			[...host.querySelectorAll('[data-testid="mock-home-file"]')].map((el) => el.textContent),
			["alpha.md", "beta.md"],
		);

		// Navigate away (unmount Home) and back (remount Home) -> exact File objects retained.
		await act(async () => setRoute!("chat"));
		await tick();
		assert.equal(host.querySelector('[data-testid="mock-home"]'), null);
		await act(async () => setRoute!("home"));
		await tick();
		assert.equal(homeApi!.documents[0], fileA, "actual File A reference must survive navigation");
		assert.equal(homeApi!.documents[1], fileB, "actual File B reference must survive navigation");

		// Simulate in-flight send that captured [fileA, fileB], while user attaches fileC before completion.
		const sentSnapshot = homeApi!.documentsRef.current.slice();
		await act(async () => homeApi!.setDocuments([...homeApi!.documentsRef.current, fileC]));
		await act(async () => homeApi!.removeDocuments(sentSnapshot));
		await tick();
		assert.equal(homeApi!.documents.length, 1);
		assert.equal(homeApi!.documents[0], fileC, "newly chosen file during in-flight send must be preserved");
	} finally {
		await mounted.close();
		for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});
