import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { Page } from "puppeteer-core";
import { type E2EContext, pressMod, settle as harnessSettle, startContext, withEvidence, scaled } from "./harness.ts";

// Conventions under test are the ones in docs/keyboard.md: custom Tab cycling over text fields, Esc closes the topmost layer,
// "Mod" shortcuts (Meta on macOS, Control elsewhere). Shortcuts that do nothing observable in a plain browser (Mod+B, Mod+G) are not asserted.
const UI_TIMEOUT = scaled(30_000);
const COMPOSER = '[role="textbox"]';

describe("e2e keyboard conventions (demo profile)", { timeout: scaled(600_000) }, () => {
	let ctx: E2EContext;
	let chatId = "";

	before(async () => {
		ctx = await startContext("demo");
		const { chats } = (await (await fetch(`${ctx.baseUrl}/api/chats`)).json()) as { chats: Array<{ id: string }> };
		assert.ok(chats[0], "demo profile must contain a chat");
		chatId = chats[0].id;
	}, { timeout: scaled(540_000) });

	after(async () => {
		await ctx?.stop();
	});

	const settle = (page: Page) => harnessSettle(page, UI_TIMEOUT);
	const active = (page: Page) =>
		page.evaluate(() => {
			const el = document.activeElement as HTMLElement | null;
			return { tag: el?.tagName ?? "", role: el?.getAttribute("role") ?? "", label: el?.getAttribute("aria-label") ?? "", testid: el?.getAttribute("data-testid") ?? "" };
		});
	const noDialog = (page: Page) => page.waitForFunction(() => !document.querySelector('[role="dialog"]'), { timeout: UI_TIMEOUT });

	async function openNewChat(page: Page): Promise<void> {
		await page.goto(`${ctx.baseUrl}/chat/new`);
		await page.waitForSelector(COMPOSER, { timeout: UI_TIMEOUT });
		await settle(page);
	}

	it("composer: autofocused, Tab stays in the only text field, Shift+Enter inserts a newline instead of sending", async () => {
		await withEvidence(ctx, "keyboard: composer", async (page) => {
			await openNewChat(page);
			await page.waitForFunction((s) => document.activeElement === document.querySelector(s), { timeout: UI_TIMEOUT }, COMPOSER);
			await page.keyboard.press("Tab");
			assert.equal((await active(page)).role, "textbox", "Tab left the only text field");
			await page.keyboard.type("first");
			await page.keyboard.down("Shift");
			await page.keyboard.press("Enter");
			await page.keyboard.up("Shift");
			await page.keyboard.type("second");
			const lines = await page.$eval(COMPOSER, (el) => (el as HTMLElement).innerText.split("\n").map((l) => l.trim()).filter(Boolean));
			assert.deepEqual(lines, ["first", "second"]);
			assert.equal(new URL(page.url()).pathname, "/chat/new", "Shift+Enter must not send");
		});
	});

	it("Mod+, opens settings and Escape closes it", async () => {
		await withEvidence(ctx, "keyboard: settings shortcut", async (page) => {
			await openNewChat(page);
			await pressMod(page, "Comma");
			await page.waitForSelector('[role="dialog"]', { timeout: UI_TIMEOUT });
			await page.keyboard.press("Escape");
			await noDialog(page);
		});
	});

	it("model selector focuses its search field and Escape dismisses it", async () => {
		await withEvidence(ctx, "keyboard: model selector", async (page) => {
			await openNewChat(page);
			const modelSearch = '[data-testid="model-menu"] [data-testid="model-search"]';
			await page.locator('[data-testid="stats-model"]').click();
			await page.waitForFunction((selector) => document.activeElement?.matches(selector), { timeout: UI_TIMEOUT }, modelSearch);
			await page.keyboard.press("Escape");
			await page.waitForSelector('[data-testid="model-menu"]', { hidden: true, timeout: UI_TIMEOUT });
		});
	});

	it("? outside a text field opens the shortcut cheat sheet and Escape closes it", async () => {
		await withEvidence(ctx, "keyboard: cheat sheet", async (page) => {
			await openNewChat(page);
			await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
			await page.keyboard.down("Shift");
			await page.keyboard.press("Slash");
			await page.keyboard.up("Shift");
			await page.waitForFunction(() => document.querySelector('[role="dialog"]')?.textContent?.includes("Keyboard shortcuts"), { timeout: UI_TIMEOUT });
			await page.keyboard.press("Escape");
			await noDialog(page);
		});
	});

	it("while typing, ? is text and does not open the cheat sheet", async () => {
		await withEvidence(ctx, "keyboard: bare shortcuts do not fire while typing", async (page) => {
			await openNewChat(page);
			await page.click(COMPOSER);
			await page.keyboard.type("why?");
			assert.equal(await page.$('[role="dialog"]'), null);
			assert.ok((await page.$eval(COMPOSER, (el) => el.textContent)).includes("why?"));
		});
	});

	it("Mod+Shift+F focuses the session search", async () => {
		await withEvidence(ctx, "keyboard: search sessions", async (page) => {
			await openNewChat(page);
			await pressMod(page, "f", ["Shift"]);
			await page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "session-search", { timeout: UI_TIMEOUT });
		});
	});

	it("chat page: Tab enters the composer, Mod+F opens Find, F2 opens rename (from the composer too), Mod+N starts a new session", async () => {
		await withEvidence(ctx, "keyboard: chat page", async (page) => {
			await page.goto(`${ctx.baseUrl}/chat/${chatId}`, { timeout: scaled(120_000) });
			await page.waitForSelector('[data-testid="user-message"]', { timeout: UI_TIMEOUT });
			await settle(page);
			await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
			await page.keyboard.press("Tab");
			assert.equal((await active(page)).role, "textbox", "Tab from neutral focus did not enter the composer");
			await page.keyboard.press("Escape");

			await pressMod(page, "f");
			await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Find in session", { timeout: UI_TIMEOUT });
			await page.keyboard.press("Escape");
			await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") !== "Find in session", { timeout: UI_TIMEOUT });

			await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
			await page.keyboard.press("F2");
			await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Session title", { timeout: UI_TIMEOUT });
			await page.keyboard.press("Escape");
			await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") !== "Session title", { timeout: UI_TIMEOUT });

			await page.click(COMPOSER);
			await page.keyboard.press("F2");
			await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Session title", { timeout: UI_TIMEOUT });
			await page.keyboard.press("Escape");
			await page.waitForFunction((s) => document.activeElement === document.querySelector(s), { timeout: UI_TIMEOUT }, COMPOSER);

			await pressMod(page, "n");
			await page.waitForFunction(() => location.pathname === "/chat/new", { timeout: UI_TIMEOUT });
		});
	});
});
