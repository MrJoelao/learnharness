import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { activateUntilVisible, type E2EContext, openSettingsFromSidebar, settle as harnessSettle, withEvidence, scaled } from "./harness.ts";
import { startDemoSuite } from "./shared-demo.ts";
import type { Page } from "puppeteer-core";

const UI_TIMEOUT = scaled(30_000);

function openChainTable(page: Page) {
	return activateUntilVisible(page, '[data-testid="chains-group-by-topics"]',
		() => page.locator('[data-testid="open-chain-table"]').click());
}

describe("e2e flows (demo profile)", { timeout: scaled(600_000) }, () => {
	let ctx: E2EContext;

	before(async () => {
		ctx = await startDemoSuite();
	}, { timeout: scaled(540_000) });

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
			await openChainTable(page);
			await page.waitForFunction(
				() => /Chains 1\D+Nodes 2/.test(document.body.innerText) && document.body.innerText.includes("Learning about plants"),
				{ timeout: UI_TIMEOUT },
			);
			// The first chain-table open compiles its topics and sources routes.
			await harnessSettle(page, scaled(120_000));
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

	it("topics: the chain table groups the seeded topic", async () => {
		await withEvidence(ctx, "topics: the chain table groups the seeded topic", async (page) => {
			await page.goto(`${ctx.baseUrl}/`);
			await openChainTable(page);
			await page.locator('[data-testid="chains-group-by-topics"]').click();
			await page.waitForSelector('button[aria-label="Expand topic Plants"]', { timeout: scaled(120_000) });
		});
	});

	it("sidebar navigation: activities, archive, brand and a session row", async () => {
		await withEvidence(ctx, "sidebar navigation: activities, archive, brand and a session row", async (page) => {
			const go = async (selector: string, pathname: string) => {
				await page.waitForSelector(selector, { timeout: UI_TIMEOUT });
				await page.$eval(selector, (el) => (el as HTMLElement).click());
				await page.waitForFunction(
					(p) => p === "/chat/chat_" ? location.pathname.startsWith(p) : location.pathname === p,
					{ timeout: scaled(120_000) },
					pathname,
				);
			};
			await page.goto(`${ctx.baseUrl}/chat/new`);
			await settle(page);
			await go('[data-testid="activities-nav-button"]', "/activities");
			await page.waitForSelector("h1", { timeout: UI_TIMEOUT });
			await go('[data-testid="archive-nav-button"]', "/archive");
			await page.waitForSelector("h1", { timeout: UI_TIMEOUT });
			await go('[data-testid="sidebar-brand-home"]', "/");
			await go('[data-testid="session-row"]', "/chat/chat_");
			await page.waitForSelector('[data-testid="user-message"]', { timeout: UI_TIMEOUT });
			await go('[data-testid="sidebar-brand-home"]', "/");
			await page.waitForSelector('[data-testid="open-chain-table"]', { timeout: UI_TIMEOUT });
			await settle(page);
		});
	});

	it("workspace: the seeded workspace row opens its page", async () => {
		await withEvidence(ctx, "workspace: the seeded workspace row opens its page", async (page) => {
			await page.goto(`${ctx.baseUrl}/chat/new`);
			const row = await page.waitForSelector('[data-testid="workspace-row"]', { timeout: UI_TIMEOUT });
			await settle(page);
			await row?.evaluate((el) => (el as HTMLElement).click());
			await page.waitForFunction(() => location.pathname.startsWith("/workspaces/"), { timeout: UI_TIMEOUT });
			await page.waitForFunction(() => document.body.innerText.includes("Plant study"), { timeout: UI_TIMEOUT });
			await settle(page);
		});
	});

	for (const [route, ready] of [
		["/", '[data-testid="open-chain-table"]'],
		["/activities", "main h1"],
		["/archive", "main h1"],
		["/chat/new", '[role="textbox"]'],
	] as const) {
		it(`loading states: ${route} settles without a permanent spinner`, async () => {
			await withEvidence(ctx, `loading states: ${route}`, async (page) => {
				await page.goto(`${ctx.baseUrl}${route}`, { timeout: scaled(120_000) });
				await page.waitForSelector(ready, { timeout: UI_TIMEOUT });
				await harnessSettle(page, scaled(120_000));
				const busy = '[aria-busy="true"], [role="progressbar"], [data-testid="braille-spinner"], .animate-spin';
				await page.waitForFunction(
					(selector) => !document.querySelector(selector),
					{ timeout: UI_TIMEOUT },
					busy,
				).catch(async () => {
					const left = await page.$$eval(busy, (els) => els.map((el) => el.outerHTML.slice(0, 120)));
					assert.fail(`${route}: spinner or busy marker still present after settle: ${JSON.stringify(left)}`);
				});
			});
		});
	}
});
