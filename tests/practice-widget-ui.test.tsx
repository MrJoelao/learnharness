/**
 * The practice problem's widget: the dock shows it above the thinking field,
 * the one send carries what the widget reports when the "YOUR THINKING"
 * label says so, and the transcript shows the submitted answer
 * (ThinkingCard) and locks it once the problem is concluded (ProblemCard).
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
import { PracticeDock } from "../components/practice-dock.tsx";
import { ProblemCard, ThinkingCard } from "../components/practice-cards.tsx";
import { DEFAULT_THEME } from "../src/core/themes.ts";
import { widgetCheckId, type WidgetAnswer, type WidgetRecord } from "../src/core/index.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: Object.assign(dom.window, {
		matchMedia: () => ({ addEventListener: () => {}, removeEventListener: () => {} }),
	}),
	document: dom.document, HTMLElement: dom.window.HTMLElement, MutationObserver: dom.window.MutationObserver,
	getComputedStyle: () => ({ getPropertyValue: () => "" }),
	IS_REACT_ACT_ENVIRONMENT: true,
});

const widgetInput = {
	statement: "Order the merge sort steps.",
	widget: { title: "Merge sort steps", description: "Three draggable step cards." },
	answerFormat: "array of step ids in the learner's order",
	modelSolution: "split, sort, merge",
};
const CALL = "problem-1";
const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

async function mount(node: () => React.ReactNode, appearance: { sendWidgetWithThinking?: boolean } = {}) {
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	const id = await widgetCheckId({ chatId: "c1", toolCallId: CALL });
	const chat = { chatId: "c1", records: new Map<string, WidgetRecord>([[id, { id, specText: "{}", status: "ready", repairs: 0, builtAt: "2026-01-01", html: "<p>sortable</p>" }]]) };
	await act(async () => root.render(
		<AppearanceProvider initialAppearance={appearance} initialTheme={DEFAULT_THEME}>
			<InteractionLayersProvider>
				<ChatWidgetsContext.Provider value={chat}>{node()}</ChatWidgetsContext.Provider>
			</InteractionLayersProvider>
		</AppearanceProvider>,
	));
	await tick();
	const frame = host.querySelector("iframe");
	const posted: unknown[] = [];
	const widgetWindow = { postMessage: (message: unknown) => { posted.push(message); } };
	if (frame) Object.defineProperty(frame, "contentWindow", { configurable: true, value: widgetWindow });
	const post = async (data: unknown) => {
		await act(async () => {
			const event = new dom.window.Event("message");
			Object.assign(event, { source: widgetWindow, data });
			dom.window.dispatchEvent(event);
		});
		await tick();
	};
	const unmount = async () => { await act(async () => root.unmount()); host.remove(); };
	return { host, posted, post, unmount };
}

const byId = (host: HTMLElement, id: string) => host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
const answerOf = (value: string[]): unknown => ({ type: "widget-answer", value, summary: value.join(" → ") });
const dock = (props: Partial<React.ComponentProps<typeof PracticeDock>> & { input?: unknown } = {}) => () => (
	<PracticeDock problemCallId={CALL} input={widgetInput} expanded onExpand={() => {}} onSubmit={() => {}} {...props as object} />
);

test("the dock shows the widget above the thinking field only when the problem has one", async () => {
	const withWidget = await mount(dock());
	try {
		assert.ok(byId(withWidget.host, "practice-widget"));
		assert.ok(withWidget.host.querySelector("iframe"));
		assert.ok(byId(withWidget.host, "practice-thinking-field"));
	} finally { await withWidget.unmount(); }
	const plain = await mount(dock({ input: { statement: "Plain problem." } }));
	try {
		assert.equal(byId(plain.host, "practice-widget"), null);
		assert.equal(byId(plain.host, "practice-attach-toggle"), null);
		assert.equal(plain.host.querySelector("iframe"), null);
	} finally { await plain.unmount(); }
});

test("a ready widget answer alone enables the send, and the label shows what is sent", async () => {
	const sent: Array<{ text: string; answer?: WidgetAnswer }> = [];
	const { host, post, unmount } = await mount(dock({ onSubmit: (text, answer) => sent.push({ text, answer }) }));
	try {
		const send = () => byId(host, "practice-send")!;
		assert.equal(send().disabled, true);
		assert.equal(byId(host, "practice-attach-toggle"), null, "no answer yet: the label is plain text");
		assert.equal(host.querySelector('[data-testid="widget-answer-summary"]'), null, "the widget has no footer of its own");
		await post(answerOf(["split", "sort"]));
		assert.equal(byId(host, "practice-attach-toggle")!.textContent, "YOUR THINKING + ANSWER");
		assert.equal(send().disabled, false);
		assert.equal(send().textContent, "Submit answer");
		await act(async () => send().click());
		assert.deepEqual(sent, [{ text: "", answer: { value: ["split", "sort"], summary: "split → sort" } }]);
		await post({ type: "widget-answer", value: null, summary: "" });
		assert.equal(send().disabled, true);
	} finally { await unmount(); }
});

test("the prepare path carries the widget answer", async () => {
	const prepared: Array<{ text: string; answer?: WidgetAnswer }> = [];
	const { host, post, unmount } = await mount(dock({
		onPrepareSubmission: (capture, _clear, _images, answer) => { prepared.push({ text: capture(), answer }); },
	}));
	try {
		await post(answerOf(["merge"]));
		await act(async () => byId(host, "practice-send")!.click());
		assert.deepEqual(prepared, [{ text: "", answer: { value: ["merge"], summary: "merge" } }]);
	} finally { await unmount(); }
});

const typeThinking = (host: HTMLElement, text: string) => act(async () => {
	const editor = host.querySelector<HTMLElement>("[data-file-path-input]")!;
	editor.textContent = text;
	editor.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
});

test("with sendWidgetWithThinking off, the thinking send carries no widget answer", async () => {
	const sent: Array<{ text: string; answer?: WidgetAnswer }> = [];
	const { host, post, unmount } = await mount(dock({ onSubmit: (text, answer) => sent.push({ text, answer }) }), { sendWidgetWithThinking: false });
	try {
		await post(answerOf(["split"]));
		await typeThinking(host, "  my reasoning\n");
		assert.equal(byId(host, "practice-attach-toggle")!.textContent, "YOUR THINKING");
		assert.equal(byId(host, "practice-send")!.textContent, "Submit thinking");
		await act(async () => byId(host, "practice-send")!.click());
		assert.deepEqual(sent, [{ text: "my reasoning", answer: undefined }]);
	} finally { await unmount(); }
});

test("by default the thinking send carries a ready widget answer and says so", async () => {
	const sent: Array<{ text: string; answer?: WidgetAnswer }> = [];
	const { host, post, unmount } = await mount(dock({ onSubmit: (text, answer) => sent.push({ text, answer }) }));
	try {
		await typeThinking(host, "my reasoning");
		assert.equal(byId(host, "practice-send")!.textContent, "Submit thinking", "no answer yet");
		await post(answerOf(["split", "sort"]));
		assert.equal(byId(host, "practice-send")!.textContent, "Submit thinking + answer");
		await act(async () => byId(host, "practice-send")!.click());
		assert.deepEqual(sent, [{ text: "my reasoning", answer: { value: ["split", "sort"], summary: "split → sort" } }]);
	} finally { await unmount(); }
});

test("the thinking send does not repeat the answer last sent, and Enter follows the same rule", async () => {
	const sent: Array<{ text: string; answer?: WidgetAnswer }> = [];
	const { host, post, unmount } = await mount(dock({ onSubmit: (text, answer) => sent.push({ text, answer }), restoreAnswer: { value: ["split"], summary: "split" } }));
	try {
		await post(answerOf(["split"]));
		await typeThinking(host, "one more thought");
		assert.equal(byId(host, "practice-send")!.textContent, "Submit thinking");
		await act(async () => byId(host, "practice-send")!.click());
		await post(answerOf(["merge"]));
		await typeThinking(host, "changed my mind");
		await act(async () => {
			const editor = host.querySelector<HTMLElement>("[data-file-path-input]")!;
			editor.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" }));
		});
		assert.deepEqual(sent, [
			{ text: "one more thought", answer: undefined },
			{ text: "changed my mind", answer: { value: ["merge"], summary: "merge" } },
		]);
	} finally { await unmount(); }
});

test("clicking the label switches the answer on or off until the widget's answer changes", async () => {
	const sent: Array<{ text: string; answer?: WidgetAnswer }> = [];
	const { host, post, unmount } = await mount(dock({ onSubmit: (text, answer) => sent.push({ text, answer }), restoreAnswer: { value: ["split"], summary: "split" } }));
	try {
		const label = () => byId(host, "practice-attach-toggle")!;
		await post(answerOf(["split"]));
		assert.equal(label().textContent, "YOUR THINKING", "the answer already sent is off");
		await act(async () => label().click());
		assert.equal(label().textContent, "YOUR THINKING + ANSWER");
		assert.equal(label().getAttribute("aria-pressed"), "true");
		await typeThinking(host, "resending on purpose");
		await act(async () => byId(host, "practice-send")!.click());
		await post(answerOf(["merge"]));
		assert.equal(label().textContent, "YOUR THINKING + ANSWER", "a new answer follows the default");
		await act(async () => label().click());
		await typeThinking(host, "text only");
		await act(async () => byId(host, "practice-send")!.click());
		assert.deepEqual(sent, [
			{ text: "resending on purpose", answer: { value: ["split"], summary: "split" } },
			{ text: "text only", answer: undefined },
		]);
	} finally { await unmount(); }
});

test("a remounted dock restores the last submitted value without locking", async () => {
	const { posted, post, unmount } = await mount(dock({ restoreAnswer: { value: ["sort", "split"], summary: "sort → split" } }));
	try {
		await post(answerOf(["sort", "split"]));
		const types = posted.map((message) => (message as { type: string }).type);
		assert.deepEqual(posted.filter((message) => (message as { type: string }).type === "widget-restore-answer"), [{ type: "widget-restore-answer", value: ["sort", "split"] }]);
		assert.ok(!types.includes("widget-lock"));
	} finally { await unmount(); }
});

test("ThinkingCard shows the submitted widget summary, the value only on hover, and the text when there is any", async () => {
	const only = await mount(() => <ThinkingCard data={{ problemCallId: CALL, text: "", widgetAnswer: { value: ["a", "b"], summary: "a → b" } }} />);
	try {
		const line = only.host.querySelector('[data-testid="thinking-widget-answer"]')!;
		assert.match(line.textContent!, /Widget answer/);
		assert.match(line.textContent!, /a → b/);
		assert.equal(line.getAttribute("title"), '["a","b"]');
		assert.equal(byId(only.host, "thinking-card"), null, "no empty thinking row");
	} finally { await only.unmount(); }
	const both = await mount(() => <ThinkingCard data={{ problemCallId: CALL, text: "because", widgetAnswer: { value: [1], summary: "" } }} />);
	try {
		assert.match(both.host.querySelector('[data-testid="thinking-widget-answer"]')!.textContent!, /sent/);
		assert.match(byId(both.host, "thinking-card")!.textContent!, /because/);
	} finally { await both.unmount(); }
});

test("a concluded problem locks its widget with the last submitted value; an open one shows none", async () => {
	const part = { type: "tool-problem", state: "input-available", toolCallId: CALL, input: widgetInput };
	const concluded = await mount(() => <ProblemCard part={{ ...part, widgetAnswer: { value: ["split", "sort", "merge"], summary: "split → sort → merge" } }} />);
	try {
		assert.ok(concluded.host.querySelector("iframe"));
		await concluded.post({ type: "widget-ready" });
		assert.deepEqual(concluded.posted.filter((message) => (message as { type: string }).type === "widget-lock"), [{ type: "widget-lock", value: ["split", "sort", "merge"] }]);
		assert.match(byId(concluded.host, "problem-widget-summary")!.textContent!, /Your answer: split → sort → merge/);
		assert.equal(concluded.host.querySelector('[data-testid="answered-widget-card"]'), null);
		assert.doesNotMatch(concluded.host.textContent!, /correct/i);
	} finally { await concluded.unmount(); }
	const open = await mount(() => <ProblemCard part={part} />);
	try {
		assert.equal(open.host.querySelector("iframe"), null);
	} finally { await open.unmount(); }
});

test("folding the dock keeps the widget frame mounted", async () => {
	const host = await mount(() => <Fold />);
	try {
		const frame = host.host.querySelector("iframe");
		assert.ok(frame);
		await act(async () => byId(host.host, "fold-toggle")!.click());
		assert.equal(host.host.querySelector("iframe"), frame, "collapsed: same frame, no reload");
		assert.ok(byId(host.host, "practice-dock-bar"));
		await act(async () => byId(host.host, "fold-toggle")!.click());
		assert.equal(host.host.querySelector("iframe"), frame, "expanded again: still the same frame");
	} finally { await host.unmount(); }
});

function Fold() {
	const [expanded, setExpanded] = React.useState(true);
	return (
		<>
			<button type="button" data-testid="fold-toggle" onClick={() => setExpanded((v) => !v)} />
			<PracticeDock problemCallId={CALL} input={widgetInput} expanded={expanded} onExpand={() => {}} onSubmit={() => {}} />
		</>
	);
}
