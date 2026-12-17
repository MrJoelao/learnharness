/**
 * The widget_check exercise UI: the pending dock (answer reported by the
 * widget, summary, Send, Skip) and the answered replay (locked widget,
 * summary, verdict, explanation). The iframe is a stand-in window: the host
 * only trusts messages whose source is the shown frame's contentWindow.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { ChatWidgetsContext } from "../components/widgets/inline-widget.tsx";
import { WidgetCheckAnswered, WidgetCheckDock } from "../components/widgets/widget-check.tsx";
import { DEFAULT_THEME } from "../src/core/themes.ts";
import { buildWidgetAnswer, type QuestionAnswerData, type WidgetCheckToolInput } from "../src/core/question-core.ts";
import { widgetCheckId, type WidgetRecord } from "../src/core/index.ts";

const dom = parseHTML("<html><body></body></html>");
const themeChange = { color: "", listeners: new Set<() => void>() };
Object.assign(globalThis, {
	window: Object.assign(dom.window, {
		matchMedia: () => ({
			addEventListener: (_: string, listener: () => void) => themeChange.listeners.add(listener),
			removeEventListener: (_: string, listener: () => void) => themeChange.listeners.delete(listener),
		}),
	}),
	document: dom.document, HTMLElement: dom.window.HTMLElement, MutationObserver: dom.window.MutationObserver,
	getComputedStyle: () => ({ getPropertyValue: () => themeChange.color }),
	IS_REACT_ACT_ENVIRONMENT: true,
});

const input: WidgetCheckToolInput = {
	type: "check",
	nodeId: "sorting",
	question: "Put the steps of merge sort in order.",
	widget: { title: "Merge sort steps", description: "Three draggable step cards: split, sort halves, merge." },
	answerFormat: "array of step ids in the learner's order",
	correctAnswer: ["split", "sort", "merge"],
	explanation: "Split first, then sort the halves, then merge.",
};
const CALL = "call-1";
const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

async function mount(node: (chat: { chatId: string; records: Map<string, WidgetRecord> }) => React.ReactNode, record?: (id: WidgetRecord["id"]) => WidgetRecord) {
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	const chat = { chatId: "c1", records: new Map<string, WidgetRecord>() };
	const id = await widgetCheckId({ chatId: "c1", toolCallId: CALL });
	chat.records.set(id, record?.(id) ?? { id, specText: "{}", status: "ready", repairs: 0, builtAt: "2026-01-01", html: "<p>sortable</p>" });
	await act(async () => root.render(
		<AppearanceProvider initialAppearance={{}} initialTheme={DEFAULT_THEME}>
			<InteractionLayersProvider>
				<ChatWidgetsContext.Provider value={chat}>{node(chat)}</ChatWidgetsContext.Provider>
			</InteractionLayersProvider>
		</AppearanceProvider>,
	));
	await tick();
	/** The shown iframe's stand-in window, with what the host posted into it. */
	const frame = host.querySelector("iframe");
	const posted: unknown[] = [];
	const widgetWindow = { postMessage: (message: unknown) => { posted.push(message); } };
	if (frame) Object.defineProperty(frame, "contentWindow", { configurable: true, value: widgetWindow });
	const post = async (data: unknown, source: unknown = widgetWindow) => {
		await act(async () => {
			const event = new dom.window.Event("message");
			Object.assign(event, { source, data });
			dom.window.dispatchEvent(event);
		});
		await tick();
	};
	const unmount = async () => { await act(async () => root.unmount()); host.remove(); };
	return { host, posted, post, unmount };
}

const button = (host: HTMLElement, label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement;
const summary = (host: HTMLElement) => host.querySelector('[data-testid="widget-answer-summary"]')!.textContent;

function dock(onSubmit: (a: QuestionAnswerData) => void, onSkip: () => void = () => {}) {
	return () => <WidgetCheckDock toolCallId={CALL} input={input} expanded onExpand={() => {}} onSubmit={onSubmit} onSkip={onSkip} />;
}

test("Send is disabled with a hint until the widget reports an answer, then the summary follows it", async () => {
	const { host, post, unmount } = await mount(dock(() => {}));
	try {
		assert.match(host.textContent!, /Put the steps of merge sort in order\./);
		assert.equal(button(host, "Send answer").disabled, true);
		assert.equal(summary(host), "Interact with the widget to answer");
		assert.equal(host.querySelector('[data-testid="widget-answer-summary"]')!.getAttribute("aria-live"), "polite");

		await post({ type: "widget-answer", value: ["sort", "split"], summary: "sort → split" });
		assert.equal(button(host, "Send answer").disabled, false);
		assert.equal(summary(host), "Your answer: sort → split");

		await post({ type: "widget-answer", value: ["split", "sort"], summary: "split → sort" });
		assert.equal(summary(host), "Your answer: split → sort");

		await post({ type: "widget-answer", value: null, summary: "" });
		assert.equal(button(host, "Send answer").disabled, true);
		assert.equal(summary(host), "Interact with the widget to answer");
	} finally { await unmount(); }
});

test("invalid messages and messages from another window never become the answer", async () => {
	const { host, post, unmount } = await mount(dock(() => {}));
	try {
		await post({ type: "widget-answer", value: ["x"], summary: "x" }, {});
		await post({ type: "widget-answer", value: { a: undefined }, summary: "bad" });
		await post({ type: "widget-answer", value: ["x"], summary: "s".repeat(301) });
		await post({ type: "something-else", value: ["x"], summary: "x" });
		assert.equal(button(host, "Send answer").disabled, true);
		assert.equal(summary(host), "Interact with the widget to answer");
	} finally { await unmount(); }
});

test("a theme change rebuilds the frame: the old answer stops being sendable until the new frame answers", async () => {
	const { host, post, unmount } = await mount(dock(() => {}));
	try {
		await post({ type: "widget-answer", value: ["split", "sort"], summary: "split → sort" });
		assert.equal(button(host, "Send answer").disabled, false);
		themeChange.color = "#123456";
		await act(async () => { for (const listener of themeChange.listeners) listener(); });
		await tick();
		assert.ok(host.querySelector('[data-testid="widget-iframe-incoming"]'));
		assert.equal(button(host, "Send answer").disabled, true);
		assert.equal(summary(host), "Interact with the widget to answer");
		await post({ type: "widget-answer", value: ["split", "sort"], summary: "split → sort" });
		assert.equal(button(host, "Send answer").disabled, true);
	} finally { themeChange.color = ""; await unmount(); }
});

test("Send emits the graded widget answer; Skip emits the dismissal request", async () => {
	const sent: QuestionAnswerData[] = [];
	let skipped = 0;
	const { host, post, unmount } = await mount(dock((a) => sent.push(a), () => { skipped++; }));
	try {
		await post({ type: "widget-answer", value: ["split", "sort", "merge"], summary: "split → sort → merge" });
		const submit = () => host.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
		await act(async () => { submit(); });
		assert.equal(sent.length, 1);
		const { answeredAt: _t, ...answer } = sent[0]!;
		const { answeredAt: _e, ...expected } = buildWidgetAnswer(input, { value: ["split", "sort", "merge"], summary: "split → sort → merge" });
		assert.deepEqual(answer, expected);
		assert.equal(sent[0]!.correct, true);

		await act(async () => { button(host, "Skip").click(); });
		assert.equal(skipped, 1);
	} finally { await unmount(); }
});

const typeThinking = async (host: HTMLElement, text: string) => {
	await act(async () => {
		const editor = host.querySelector<HTMLElement>('[data-testid="thinking-field"] [data-file-path-input]')!;
		editor.textContent = text;
		editor.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
};

test("the reasoning typed in Your thinking is sent with the widget answer, and Enter sends", async () => {
	const sent: QuestionAnswerData[] = [];
	const { host, post, unmount } = await mount(dock((a) => sent.push(a)));
	try {
		assert.match(host.querySelector('[data-testid="thinking-field"]')!.textContent!, /YOUR THINKING/);
		await post({ type: "widget-answer", value: ["split", "sort", "merge"], summary: "split → sort → merge" });
		await typeThinking(host, "merge needs sorted halves");
		const editor = host.querySelector<HTMLElement>('[data-testid="thinking-field"] [data-file-path-input]')!;
		await act(async () => { editor.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" })); });
		assert.equal(sent.length, 1);
		assert.equal(sent[0]!.thinking, "merge needs sorted halves");
		assert.deepEqual(sent[0]!.widget, { value: ["split", "sort", "merge"], summary: "split → sort → merge" });
		assert.equal(sent[0]!.correct, true);
	} finally { await unmount(); }
});

test("I don't know sets the widget aside and sends the gap with the reasoning, even before any widget answer", async () => {
	const sent: QuestionAnswerData[] = [];
	const { host, post, unmount } = await mount(dock((a) => sent.push(a)));
	try {
		const toggle = button(host, "I don't know");
		const exercise = host.querySelector('[data-testid="widget-check-exercise"]')!;
		assert.equal(button(host, "Send answer").disabled, true);
		await act(async () => { toggle.click(); });
		assert.equal(toggle.getAttribute("aria-pressed"), "true");
		assert.ok(exercise.hasAttribute("inert"));
		assert.equal(summary(host), "Your answer: I don't know");
		assert.equal(button(host, "Send answer").disabled, false);

		await act(async () => { toggle.click(); });
		assert.equal(toggle.getAttribute("aria-pressed"), "false");
		assert.ok(!exercise.hasAttribute("inert"));
		assert.equal(button(host, "Send answer").disabled, true);

		await post({ type: "widget-answer", value: ["sort", "split"], summary: "sort → split" });
		await act(async () => { toggle.click(); });
		await typeThinking(host, "I don't see where merge goes");
		await act(async () => { host.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
		assert.equal(sent.length, 1);
		assert.equal(sent[0]!.dontKnow, true);
		assert.equal(sent[0]!.correct, false);
		assert.equal(sent[0]!.widget, undefined);
		assert.equal(sent[0]!.thinking, "I don't see where merge goes");
	} finally { await unmount(); }
});

test("a send the session refuses leaves the widget interactive and Send usable again", async () => {
	const sent: QuestionAnswerData[] = [];
	const { host, posted, post, unmount } = await mount(dock((a) => { sent.push(a); }));
	try {
		await post({ type: "widget-answer", value: ["b", "a"], summary: "b → a" });
		const submit = () => host.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
		await act(async () => { submit(); });
		assert.equal(sent.length, 1);
		assert.ok(!posted.some((message) => (message as { type?: string }).type === "widget-lock"));
		assert.equal(button(host, "Send answer").disabled, false);
		await act(async () => { submit(); });
		assert.equal(sent.length, 2);
	} finally { await unmount(); }
});

test("a rebuilt widget document drops the old document's answer until it reports its own", async () => {
	const sent: QuestionAnswerData[] = [];
	const realFetch = globalThis.fetch;
	const { host, post, unmount } = await mount(dock((a) => { sent.push(a); }));
	try {
		await post({ type: "widget-answer", value: ["old"], summary: "old" });
		assert.equal(button(host, "Send answer").disabled, false);
		globalThis.fetch = async () => Response.json({ id: await widgetCheckId({ chatId: "c1", toolCallId: CALL }), specText: "{}", status: "ready", repairs: 1, builtAt: "2026-01-02", html: "<p>rebuilt</p>" });
		await post({ type: "demo-error", message: "boom" });
		const fix = host.querySelector('[data-testid="widget-fix"]')!;
		const propsKey = Object.keys(fix).find((key) => key.startsWith("__reactProps"))!;
		await act(async () => (fix as unknown as Record<string, { onClick: (e: unknown) => void }>)[propsKey]!.onClick({ detail: 0, currentTarget: fix }));
		await tick();
		await tick();
		assert.match(host.querySelector("iframe")!.getAttribute("srcdoc") ?? host.innerHTML, /rebuilt/);
		assert.equal(button(host, "Send answer").disabled, true);
		assert.equal(summary(host), "Interact with the widget to answer");
		const frame = host.querySelector("iframe")!;
		const fresh = { postMessage: () => {} };
		Object.defineProperty(frame, "contentWindow", { configurable: true, value: fresh });
		await post({ type: "widget-answer", value: ["new"], summary: "new" }, fresh);
		assert.equal(summary(host), "Your answer: new");
		assert.equal(button(host, "Send answer").disabled, false);
	} finally { globalThis.fetch = realFetch; await unmount(); }
});

test("a widget still being built cannot be sent and says so", async () => {
	const { host, unmount } = await mount(dock(() => {}), (id) => ({ id, specText: "{}", status: "building", attempt: 1, startedAt: "2026-01-01" }));
	try {
		assert.equal(button(host, "Send answer").disabled, true);
		assert.equal(summary(host), "Building the exercise…");
		assert.equal(host.querySelector("iframe"), null);
	} finally { await unmount(); }
});

test("a building record's draft preview is shown but cannot be sent until it is checked", async () => {
	const realFetch = globalThis.fetch;
	globalThis.fetch = () => new Promise<Response>(() => {});
	const { host, post, unmount } = await mount(dock(() => {}), (id) => ({ id, specText: "{}", status: "building", attempt: 1, startedAt: "2026-01-01", preview: { html: "<p>draft</p>" } }));
	try {
		assert.notEqual(host.querySelector("iframe"), null);
		await post({ type: "widget-answer", value: ["x"], summary: "x" });
		assert.equal(button(host, "Send answer").disabled, true);
		assert.equal(summary(host), "Checking the exercise…");
	} finally { globalThis.fetch = realFetch; await unmount(); }
});

test("an answer from the outgoing frame while the replacement loads is not sendable", async () => {
	const realFetch = globalThis.fetch;
	let finish: (response: Response) => void = () => {};
	globalThis.fetch = () => new Promise<Response>((resolve) => { finish = resolve; });
	const { host, post, unmount } = await mount(dock(() => {}), (id) => ({ id, specText: "{}", status: "building", attempt: 1, startedAt: "2026-01-01", preview: { html: "<p>draft</p>" } }));
	try {
		const oldWindow = host.querySelector("iframe")!.contentWindow;
		finish(Response.json({ id: await widgetCheckId({ chatId: "c1", toolCallId: CALL }), specText: "{}", status: "ready", repairs: 0, builtAt: "2026-01-02", html: "<p>final</p>" }));
		await tick();
		assert.notEqual(host.querySelector('[data-testid="widget-iframe-incoming"]'), null, "the checked document is still loading behind the draft");
		await post({ type: "widget-answer", value: ["stale"], summary: "stale" }, oldWindow);
		assert.equal(button(host, "Send answer").disabled, true);
		assert.equal(summary(host), "Interact with the widget to answer");
	} finally { globalThis.fetch = realFetch; await unmount(); }
});

test("a widget that failed to build shows the failed state, not a spinner", async () => {
	const { host, unmount } = await mount(dock(() => {}), (id) => ({ id, specText: "{}", status: "failed", kind: "build", error: "builder crashed", failedAt: "2026-01-01" }));
	try {
		assert.ok(host.querySelector('[data-testid="widget-failed"]'));
		assert.match(host.textContent!, /builder crashed/);
		assert.equal(button(host, "Send answer").disabled, true);
		assert.equal(button(host, "Skip").disabled, false);
	} finally { await unmount(); }
});

test("an unreadable exercise call renders the malformed fallback", async () => {
	const { host, unmount } = await mount(() => <WidgetCheckDock toolCallId={CALL} input={{ question: "?" }} expanded onExpand={() => {}} onSubmit={() => {}} onSkip={() => {}} />);
	try {
		assert.ok(host.querySelector('[data-testid="malformed-question"]'));
	} finally { await unmount(); }
});

const answered = (correct: boolean | undefined) => buildWidgetAnswer(
	correct === undefined ? { ...input, correctAnswer: undefined } : input,
	{ value: correct === false ? ["sort", "split"] : ["split", "sort", "merge"], summary: correct === false ? "sort → split" : "split → sort → merge" },
);

test("answered: the widget is locked, with the submitted summary and a correct badge", async () => {
	const { host, posted, post, unmount } = await mount(() => <WidgetCheckAnswered answer={answered(true)} input={input} toolCallId={CALL} />);
	try {
		await post({ type: "widget-answer", value: ["x"], summary: "x" });
		assert.deepEqual(posted.filter((message) => (message as { type?: string }).type === "widget-lock"), [{ type: "widget-lock", value: ["split", "sort", "merge"] }]);
		assert.ok(!posted.some((message) => (message as { type?: string }).type === "widget-answer-request"));
		assert.match(host.querySelector('[data-testid="answered-widget-summary"]')!.textContent!, /Your answer: split → sort → merge/);
		assert.equal(host.querySelector('[data-testid="answered-widget-card"]')!.getAttribute("data-correct"), "true");
		assert.match(host.textContent!, /correct/);
		assert.equal(host.querySelector('[data-testid="widget-fullscreen"]'), null);
	} finally { await unmount(); }
});

test("answered: incorrect is marked and the explanation sits behind Why", async () => {
	const { host, unmount } = await mount(() => <WidgetCheckAnswered answer={answered(false)} input={input} toolCallId={CALL} />);
	try {
		assert.equal(host.querySelector('[data-testid="answered-widget-card"]')!.getAttribute("data-correct"), "false");
		assert.match(host.textContent!, /incorrect/);
		assert.doesNotMatch(host.textContent!, /Split first, then sort the halves/);
		await act(async () => { button(host, "Why").click(); });
		assert.match(host.textContent!, /Split first, then sort the halves/);
	} finally { await unmount(); }
});

test("answered without a correct answer shows no verdict", async () => {
	const { host, unmount } = await mount(() => <WidgetCheckAnswered answer={answered(undefined)} input={{ ...input, correctAnswer: undefined }} toolCallId={CALL} />);
	try {
		assert.equal(host.querySelector('[data-testid="answered-widget-card"]')!.getAttribute("data-correct"), null);
		assert.doesNotMatch(host.textContent!, /correct/);
		assert.match(host.textContent!, /Your answer: /);
	} finally { await unmount(); }
});

test("answered replay of a widget the server no longer knows shows the failed state", async () => {
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	const chat = { chatId: "c1", records: new Map<string, WidgetRecord>() };
	const realFetch = globalThis.fetch;
	globalThis.fetch = async () => Response.json({ error: "Not found" }, { status: 404 });
	try {
		await act(async () => root.render(
			<AppearanceProvider initialAppearance={{}} initialTheme={DEFAULT_THEME}>
				<InteractionLayersProvider>
					<ChatWidgetsContext.Provider value={chat}><WidgetCheckAnswered answer={answered(true)} input={input} toolCallId={CALL} /></ChatWidgetsContext.Provider>
				</InteractionLayersProvider>
			</AppearanceProvider>,
		));
		await tick();
		assert.ok(host.querySelector('[data-testid="widget-failed"]'));
		assert.match(host.textContent!, /no longer available/);
		assert.match(host.textContent!, /Your answer: split → sort → merge/);
	} finally {
		globalThis.fetch = realFetch;
		await act(async () => root.unmount()); host.remove();
	}
});

test("answered I don't know shows the gap, no summary, and the reasoning", async () => {
	const answer = buildWidgetAnswer(input, null, { thinking: "no idea" });
	const { host, unmount } = await mount(() => <WidgetCheckAnswered answer={answer} input={input} toolCallId={CALL} />);
	try {
		assert.equal(host.querySelector('[data-testid="answered-widget-card"]')!.getAttribute("data-correct"), "false");
		assert.match(host.querySelector('[data-testid="answered-widget-dont-know"]')!.textContent!, /I don't know/);
		assert.equal(host.querySelector('[data-testid="answered-widget-summary"]'), null);
		assert.match(host.querySelector('[data-testid="your-thinking"]')!.textContent!, /YOUR THINKING/);
	} finally { await unmount(); }
});
