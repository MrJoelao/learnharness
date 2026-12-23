import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import type { Page } from "puppeteer-core";
import { type E2EContext, openSettingsGeneral, settle as harnessSettle, startContext, withEvidence, scaled } from "./harness.ts";

const UI_TIMEOUT = scaled(30_000);

describe("e2e smoke", { timeout: scaled(600_000) }, () => {
	let ctx: E2EContext;

	before(async () => {
		ctx = await startContext();
	}, { timeout: scaled(540_000) });

	after(async () => {
		await ctx?.stop();
	});

	const settle = (page: Page) => harnessSettle(page, UI_TIMEOUT);

	it("chat: composer renders and accepts typed text", async () => {
		await withEvidence(ctx, "chat: composer renders and accepts typed text", async (page) => {
			await page.goto(`${ctx.baseUrl}/chat/new`);
			const composer = await page.waitForSelector('[role="textbox"][aria-label="What do you want to learn?"]', {
				timeout: UI_TIMEOUT,
			});
			assert.ok(composer, "composer textbox not found");
			await composer.click();
			await page.keyboard.type("smoke test text");
			await page.waitForFunction(
				() =>
					document
						.querySelector('[role="textbox"][aria-label="What do you want to learn?"]')
						?.textContent?.includes("smoke test text"),
				{ timeout: UI_TIMEOUT },
			);
			await settle(page);
		});
	});

	it("activities: renders its empty state", async () => {
		await withEvidence(ctx, "activities: renders its empty state", async (page) => {
			await page.goto(`${ctx.baseUrl}/activities`);
			await page.waitForSelector("h1", { timeout: UI_TIMEOUT });
			const heading = await page.$eval("h1", (el) => el.textContent?.trim());
			assert.equal(heading, "Activities");
			await page.waitForFunction(() => document.body.innerText.includes("No activities available"), {
				timeout: UI_TIMEOUT,
			});
			await settle(page);
		});
	});

	it("activities: legacy /study-hub redirects to /activities", async () => {
		await withEvidence(ctx, "activities: legacy /study-hub redirects to /activities", async (page) => {
			await page.goto(`${ctx.baseUrl}/study-hub`);
			await page.waitForSelector("h1", { timeout: UI_TIMEOUT });
			assert.equal(new URL(page.url()).pathname, "/activities");
			await settle(page);
		});
	});

	it("plugin pages: a created entry appears as a sidebar row", async () => {
		const title = "E2E Plugin Page";
		const res = await fetch(`${ctx.baseUrl}/api/plugin-pages`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ pluginId: "e2e-missing-plugin", viewId: "main", title }),
		});
		assert.equal(res.status, 200, await res.clone().text());
		await withEvidence(ctx, "plugin pages: a created entry appears as a sidebar row", async (page) => {
			await page.goto(`${ctx.baseUrl}/chat/new`);
			await page.waitForSelector(`[data-testid="plugin-page-row"][aria-label^="Plugin page: ${title}"]`, {
				timeout: UI_TIMEOUT,
			});
			await settle(page);
		});
	});

	it("settings: toggling Activities persists across reload and in settings.json", async () => {
		const openGeneral = (page: Page) => openSettingsGeneral(page, UI_TIMEOUT);
		const checked = (page: Page) =>
			page.$eval('button[role="switch"][aria-label="Activities"]', (el) => el.getAttribute("aria-checked"));

		await withEvidence(ctx, "settings: toggling Activities persists across reload and in settings.json", async (page) => {
			await page.goto(`${ctx.baseUrl}/chat/new`);
			const toggle = await openGeneral(page);
			assert.ok(toggle);
			assert.equal(await checked(page), "true", "Activities should default to on");
			await toggle.click();
			await page.waitForFunction(
				() => document.querySelector('button[role="switch"][aria-label="Activities"]')?.getAttribute("aria-checked") === "false",
				{ timeout: UI_TIMEOUT },
			);

			const settingsFile = path.join(ctx.dataDir, "settings.json");
			const deadline = Date.now() + UI_TIMEOUT;
			let persisted: { general?: { activities?: boolean } } = {};
			while (Date.now() < deadline) {
				if (fs.existsSync(settingsFile)) {
					persisted = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
					if (persisted.general?.activities === false) break;
				}
				await new Promise((r) => setTimeout(r, 250));
			}
			assert.equal(persisted.general?.activities, false, `settings.json did not record general.activities=false: ${JSON.stringify(persisted)}`);

			await page.reload();
			await openGeneral(page);
			assert.equal(await checked(page), "false", "Activities toggle did not survive reload");
			await settle(page);
		});
	});
});
