// Optional screenshot regression (docs/visual-regression.md). Runs only with LH_VISUAL=1; otherwise it is a no-op (no skip markers: the ratchet counts them).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import type { Page } from "puppeteer-core";
import { buildEvidence, scratchName, writeEvidence } from "../../scripts/ui/evidence.mjs";
import { type VisualResult, captureStable, compareToBaseline, platformKey, prepareStablePage, visualEvidence, visualFailed } from "../../scripts/ui/visual.mjs";
import { type E2EContext, RUN_ID, openSettingsFromSidebar, settle, startContext, scaled, openPage } from "./harness.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const BASELINE_DIR = path.join(ROOT, "tests", "e2e", "visual-baselines");
const OUT_DIR = path.join(ROOT, "artifacts", "ui", "visual", RUN_ID);
const UI_TIMEOUT = scaled(90_000);
const ENABLED = process.env.LH_VISUAL === "1";

const THEMES = { light: "catppuccin-latte", dark: "default" } as const;
const VIEWPORTS = [
	{ name: "desktop", width: 1440, height: 900 },
	{ name: "compact", width: 1024, height: 700 },
];
// Relative times ("3 months ago") and clocks; the demo data is fixed, but "ago" text depends on the wall clock.
const MASK = ["time", "[data-visual-mask]"];
// The Next dev overlay (build indicator, "Compiling" toast) is not app UI.
const HIDE = ["nextjs-portal"];

type Surface = { name: string; open: (page: Page, ctx: E2EContext) => Promise<void> };
const SURFACES: Surface[] = [
	{
		name: "home",
		open: async (page, ctx) => {
			await page.goto(`${ctx.baseUrl}/chat/new`);
			await page.waitForSelector('[role="textbox"]', { timeout: UI_TIMEOUT });
		},
	},
	{
		name: "chat",
		open: async (page, ctx) => {
			const chats = (await (await fetch(`${ctx.baseUrl}/api/chats`)).json()) as { chats?: Array<{ id: string }> } | Array<{ id: string }>;
			const id = (Array.isArray(chats) ? chats : (chats.chats ?? []))[0]?.id;
			assert.ok(id, "demo scenario has a chat");
			await page.goto(`${ctx.baseUrl}/chat/${id}`);
			await page.waitForFunction(() => document.body.innerText.includes("Plants use sunlight"), { timeout: UI_TIMEOUT });
		},
	},
	{
		name: "activities",
		open: async (page, ctx) => {
			await page.goto(`${ctx.baseUrl}/activities`);
			await page.waitForFunction(() => document.body.innerText.includes("Plant study"), { timeout: UI_TIMEOUT });
		},
	},
	{
		name: "settings",
		open: async (page, ctx) => {
			await page.goto(`${ctx.baseUrl}/chat/new`);
			await openSettingsFromSidebar(page, UI_TIMEOUT);
		},
	},
];

async function setTheme(ctx: E2EContext, theme: string): Promise<void> {
	const get = await fetch(`${ctx.baseUrl}/api/settings`);
	assert.ok(get.ok, `GET settings ${get.status}`);
	const view = ((await get.json()) as { settings: { appearance?: Record<string, unknown> } | null }).settings?.appearance ?? {};
	const put = await fetch(`${ctx.baseUrl}/api/settings/appearance`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...view, theme }) });
	assert.ok(put.ok, `PUT appearance ${put.status} ${await put.text()}`);
}

describe("visual regression (LH_VISUAL=1)", { timeout: scaled(900_000) }, () => {
	let ctx: E2EContext;
	const startedAt = new Date().toISOString();
	const results: VisualResult[] = [];

	before(async () => {
		if (!ENABLED) return;
		ctx = await startContext("demo");
	}, { timeout: scaled(540_000) });

	after(async () => {
		await ctx?.stop();
	});

	it("captures every surface x theme x viewport", async () => {
		if (!ENABLED) return;
		for (const [theme, themeId] of Object.entries(THEMES)) {
			console.log(`[visual] theme ${theme}`);
			await setTheme(ctx, themeId);
			for (const viewport of VIEWPORTS) {
				for (const surface of SURFACES) {
					console.log(`[visual] ${surface.name} ${theme} ${viewport.width}x${viewport.height}`);
					const page = await openPage(ctx.browser);
					try {
						page.setDefaultNavigationTimeout(scaled(180_000));
						await page.setViewport({ width: viewport.width, height: viewport.height });
						await prepareStablePage(page);
						await surface.open(page, ctx);
						await settle(page, UI_TIMEOUT);
						const png = await captureStable(page, { mask: MASK, hide: HIDE });
						results.push(compareToBaseline({ name: `${surface.name} ${theme} ${viewport.width}x${viewport.height}`, surface: surface.name, theme, viewport, png, baselineDir: BASELINE_DIR, outDir: OUT_DIR }));
					} finally {
						await page.close().catch(() => undefined);
					}
				}
			}
		}
		const strict = process.env.LH_VISUAL_STRICT === "1";
		const failures = results.filter((r) => visualFailed(r, strict));
		const counts = Object.fromEntries(["match", "mismatch", "missing-baseline", "updated"].map((s) => [s, results.filter((r) => r.status === s).length]));
		writeEvidence(
			OUT_DIR,
			buildEvidence({
				kind: "visual",
				name: "visual regression",
				status: failures.length === 0 ? "passed" : "failed",
				startedAt,
				scenario: { name: ctx.scenario, testProvider: false },
				lifecycle: { state: "ready", port: Number(new URL(ctx.baseUrl).port) || null, scratchName: scratchName(ctx.scratch) },
				files: { screenshots: results.map((r) => path.relative(OUT_DIR, r.actualPath)), ...(failures.some((r) => r.diffPath) && { visualDiff: path.relative(OUT_DIR, failures.find((r) => r.diffPath)!.diffPath!) }) },
				visual: visualEvidence(results, OUT_DIR),
				notes: [`platform ${platformKey()}`, JSON.stringify(counts)],
			}),
		);
		console.log(`[visual] ${JSON.stringify(counts)} -> ${OUT_DIR}`);
		const missing = results.filter((r) => r.status === "missing-baseline");
		if (missing.length) console.log(`[visual] no baseline for ${platformKey()}: ${missing.map((r) => r.name).join(", ")} (record with npm run test:ui:visual:update)`);
		assert.deepEqual(failures.map((r) => `${r.name}: ${r.status} ${r.diffRatio.toFixed(5)} ${r.diffPath ?? ""}`), []);
	});
});
