import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
import { StickToBottom } from "use-stick-to-bottom";
import { acceptsReserveOffer, DockOverlay } from "../components/chat.tsx";
import { practiceFoldStep } from "../components/practice-fold.ts";
import { AppearanceProvider, useAppearance } from "../components/settings/appearance.tsx";
import { DEFAULT_THEME, FACTORY_SETTINGS } from "../src/core/index.ts";
import { resolveAppearance } from "../src/core/settings-resolution.ts";
import { parseAppearanceSettingsBody } from "../src/server/settings-body.ts";
import { sanitizeUserSettings } from "../src/core/settings.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const on = { foldPracticeOnSend: true, reopenPracticeAfterReply: false };

describe("practiceFoldStep", () => {
	it("a send folds and holds the dock only when folding is on", () => {
		assert.deepEqual(practiceFoldStep(false, "sent", on), { held: true, expanded: false });
		assert.deepEqual(practiceFoldStep(false, "sent", { ...on, foldPracticeOnSend: false }), { held: false });
	});
	it("the reply's end reopens a held dock only when reopening is on", () => {
		assert.deepEqual(practiceFoldStep(true, "reply-ended", on), { held: true });
		assert.deepEqual(practiceFoldStep(true, "reply-ended", { ...on, reopenPracticeAfterReply: true }), { held: false, expanded: true });
		assert.deepEqual(practiceFoldStep(false, "reply-ended", { ...on, reopenPracticeAfterReply: true }), { held: false });
	});
	it("the learner, or a new problem, releases the hold without moving the dock", () => {
		assert.deepEqual(practiceFoldStep(true, "released", on), { held: false });
		assert.deepEqual(practiceFoldStep(true, "problem-changed", on), { held: false });
	});
});

describe("the practice dock settings", () => {
	it("default to fold on, reopen off, and keep what the learner stored", () => {
		assert.equal(FACTORY_SETTINGS.appearance.foldPracticeOnSend, true);
		assert.equal(FACTORY_SETTINGS.appearance.reopenPracticeAfterReply, false);
		assert.equal(FACTORY_SETTINGS.appearance.sendWidgetWithThinking, true);
		assert.equal(resolveAppearance(sanitizeUserSettings({ version: 1, appearance: { sendWidgetWithThinking: false } })?.appearance).sendWidgetWithThinking, false);
		const resolved = resolveAppearance(sanitizeUserSettings({ version: 1, appearance: { foldPracticeOnSend: false, reopenPracticeAfterReply: true } })?.appearance);
		assert.equal(resolved.foldPracticeOnSend, false);
		assert.equal(resolved.reopenPracticeAfterReply, true);
	});
	it("only booleans are written or read", () => {
		assert.deepEqual(parseAppearanceSettingsBody({ foldPracticeOnSend: false, reopenPracticeAfterReply: true }), { ok: true, settings: { foldPracticeOnSend: false, reopenPracticeAfterReply: true } });
		assert.equal(parseAppearanceSettingsBody({ foldPracticeOnSend: "no" }).ok, false);
		assert.equal(parseAppearanceSettingsBody({ reopenPracticeAfterReply: 1 }).ok, false);
		assert.equal(parseAppearanceSettingsBody({ sendWidgetWithThinking: "yes" }).ok, false);
		assert.deepEqual(parseAppearanceSettingsBody({ sendWidgetWithThinking: false }), { ok: true, settings: { sendWidgetWithThinking: false } });
		const resolved = resolveAppearance(sanitizeUserSettings({ version: 1, appearance: { foldPracticeOnSend: "no", reopenPracticeAfterReply: 1 } })?.appearance);
		assert.equal(resolved.foldPracticeOnSend, true);
		assert.equal(resolved.reopenPracticeAfterReply, false);
	});
});

describe("the dock's reserve", () => {
	it("only grows while a problem owns the dock, except once after a send folds it", () => {
		assert.equal(acceptsReserveOffer(300, 200, true, false), true);
		assert.equal(acceptsReserveOffer(60, 300, true, false), false);
		assert.equal(acceptsReserveOffer(60, 300, true, true), true);
		assert.equal(acceptsReserveOffer(60, 300, false, false), true);
	});
});

const noop = () => {};
const refuse = async () => false;

async function fixture(appearance: { foldPracticeOnSend?: boolean; reopenPracticeAfterReply?: boolean } = {}) {
	const state = { submissions: 0, running: false };
	let changeAppearance!: ReturnType<typeof useAppearance>["onAppearanceChange"];
	function Overlay() {
		changeAppearance = useAppearance().onAppearanceChange;
		return <StickToBottom initial={false}><StickToBottom.Content>{null}</StickToBottom.Content><DockOverlay pending={null}
			practice={{ toolCallId: "p1", input: { statement: "Sort these numbers." } }}
			practiceSubmissions={state.submissions} replyRunning={state.running}
			chatId="fold-fixture" pluginAvailable={false} pluginReady unreadablePlugin={false} reconciliation="ready"
			onPluginMicAvailable={noop} onPluginSend={refuse} onPluginDismiss={async () => {}} onRetrySync={noop}
			onPrepareBuiltin={refuse} onBuiltinPendingInput={() => false} onPrepareThinking={refuse} onPreparePluginQuestion={refuse}
			pendingThinkingInput={false} preparing={false} preparationStatus={null} onSaveQuestionDraft={noop} compactionRunning={false}
			onSubmitThinking={noop} requiresReveal={false} readingThinking="" readingThinkingRevision={0} onReadingThinking={noop}
			phase="probe" turns={[]} contextTokens={null} cliContextWindow={null} composer={null} onSubmitAnswer={noop} onSkipQuestion={noop}
			onModelChange={noop} onReserve={noop} onOpenPlan={noop} queuedSteers={[]} />
		</StickToBottom>;
	}
	const tree = () => <AppearanceProvider initialTheme={DEFAULT_THEME} initialAppearance={appearance}><Overlay /></AppearanceProvider>;
	class Observer { observe() {} unobserve() {} disconnect() {} }
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, { ResizeObserver: Observer });
	const restoreObserver = () => savedObserver ? Object.defineProperty(globalThis, "ResizeObserver", savedObserver) : Reflect.deleteProperty(globalThis, "ResizeObserver");
	try {
		const app = await mountPluginChrome({ activate() {} }, tree(), {
			prepareDom(dom) {
				dom.window.HTMLElement.prototype.getAnimations = () => [];
				dom.window.HTMLElement.prototype.animate = () => ({ playState: "finished", cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
			}, fetch: async input => Response.json(String(input) === "/api/models" ? { providers: [], models: [], slots: {} } : {}),
		});
		const rerender = (change: Partial<typeof state>) => { Object.assign(state, change); return app.render(tree()); };
		return {
			close: async () => { try { await app.close(); } finally { restoreObserver(); } },
			folded: () => app.document.querySelector('[data-testid="practice-dock-bar"]') !== null,
			send: () => rerender({ submissions: state.submissions + 1, running: true }),
			replyEnds: () => rerender({ running: false }),
			openBar: () => app.click(app.document.querySelector<HTMLElement>('[data-testid="practice-dock-bar"]')!),
			appearance: (change: { foldPracticeOnSend?: boolean; reopenPracticeAfterReply?: boolean }) => act(async () => changeAppearance(change)),
		};
	} catch (error) { restoreObserver(); throw error; }
}

test("a send folds the practice dock, the reply's end leaves it folded, and the bar opens it", async () => {
	const f = await fixture();
	try {
		assert.equal(f.folded(), false);
		await f.send();
		assert.equal(f.folded(), true);
		await f.replyEnds();
		assert.equal(f.folded(), true, "reopening is off by default");
		await f.openBar();
		assert.equal(f.folded(), false);
	} finally { await f.close(); }
});

test("with reopening on, the reply's end opens the dock a send folded", async () => {
	const f = await fixture({ reopenPracticeAfterReply: true });
	try {
		await f.send();
		assert.equal(f.folded(), true);
		await f.replyEnds();
		assert.equal(f.folded(), false);
	} finally { await f.close(); }
});

test("with folding off, a send leaves the dock open", async () => {
	const f = await fixture({ foldPracticeOnSend: false });
	try {
		await f.send();
		assert.equal(f.folded(), false);
		await f.replyEnds();
		assert.equal(f.folded(), false);
	} finally { await f.close(); }
});
