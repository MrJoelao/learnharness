import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { type E2EContext, openSettingsFromSidebar, settle as harnessSettle, startContext, withEvidence } from "./harness.ts";
import type { Page } from "puppeteer-core";

const UI_TIMEOUT = 30_000;

describe("e2e flows (demo profile)", { timeout: 600_000 }, () => {
	let ctx: E2EContext;

	before(async () => {
		ctx = await startContext("demo");
	}, { timeout: 540_000 });

	after(async () => {
		await ctx?.stop();
	});

	const settle = (page: Page) => harnessSettle(page, UI_TIMEOUT);

	it("settings: sidebar entry opens, tab switches, Escape closes and returns focus", async () => {
		await withEvidence(ctx, "settings: sidebar entry focus return", async (page) => {
			await page.goto(`${ctx.baseUrl}/chat/new`);
			await openSettingsFromSidebar(page, UI_TIMEOUT);
			await settle(page);
			const tab = await page.waitForSelector("::-p-xpath(.//button[normalize-space()='Appearance'])", { timeout: UI_TIMEOUT });
			await tab?.click();
			await page.waitForSelector("::-p-xpath(.//h2[normalize-space()='Appearance'] | .//h3[normalize-space()='Appearance'])", { timeout: UI_TIMEOUT });
			await page.keyboard.press("Escape");
			await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), { timeout: UI_TIMEOUT });
			await page.waitForFunction(
				() => document.activeElement?.getAttribute("data-testid") === "settings-entry",
				{ timeout: UI_TIMEOUT },
			);
		});
	});

	it("activities: seeded workspace title is listed", async () => {
		await withEvidence(ctx, "activities: seeded workspace title is listed", async (page) => {
			await page.goto(`${ctx.baseUrl}/activities`);
			await page.waitForSelector("h1", { timeout: UI_TIMEOUT });
			await page.waitForFunction(() => document.body.innerText.includes("Plant study"), { timeout: UI_TIMEOUT });
			await settle(page);
		});
	});

	it("knowledge graph: chain table lists the seeded chain", async () => {
		await withEvidence(ctx, "knowledge graph: chain table lists the seeded chain", async (page) => {
			await page.goto(`${ctx.baseUrl}/`);
			const open = await page.waitForSelector('[data-testid="open-chain-table"]', { timeout: UI_TIMEOUT });
			await open?.click();
			await page.waitForFunction(
				() => /1 chain\D+2 nodes/.test(document.body.innerText) && document.body.innerText.includes("Learning about plants"),
				{ timeout: UI_TIMEOUT },
			);
			await settle(page);
		});
	});

	it("home: no horizontal overflow at 768px", async () => {
		await withEvidence(ctx, "home: no horizontal overflow at 768px", async (page) => {
			await page.setViewport({ width: 768, height: 800 });
			await page.goto(`${ctx.baseUrl}/`);
			await page.waitForSelector("main, [role='textbox']", { timeout: UI_TIMEOUT });
			await settle(page);
			const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
			assert.ok(m.sw <= m.iw, `horizontal overflow: scrollWidth ${m.sw} > innerWidth ${m.iw}`);
		});
	});
});
