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
import { studyGroupLabel, studyGroupView, type StudyDirectory } from "../components/study-group.ts";
import { countPreparedTopics, PrepareTopicCard, SplitTopicsCard, TopicSeedCard } from "../components/topic-cards.tsx";
import { parseTeachingSettingsBody } from "../src/server/settings-body.ts";
import type { ChatListItem, LhViewMessage, LhViewPart, PendingStart } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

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
