import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import type { Page } from "puppeteer-core";
import { buildEvidence, scratchName, writeEvidence } from "../../scripts/ui/evidence.mjs";
import { type LayoutFinding, layoutKey, runLayoutChecks } from "../../scripts/ui/layout-checks.mjs";
import { type E2EContext, RUN_ID, openSettingsFromSidebar, settle as harnessSettle, startContext, withEvidence, scaled } from "./harness.ts";

const UI_TIMEOUT = scaled(30_000);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const KNOWN_FILE = path.join(ROOT, "tests", "e2e", "layout-known-issues.json");

const VIEWPORTS = [
	{ name: "desktop", width: 1440, height: 900 },
	{ name: "large", width: 1920, height: 1080 },
	{ name: "compact", width: 1024, height: 700 },
	{ name: "mobile", width: 390, height: 844 },
] as const;

type KnownIssues = { known: Array<{ key: string; note: string }> };
const readKnown = (): KnownIssues => JSON.parse(fs.readFileSync(KNOWN_FILE, "utf8"));

describe("e2e layout (long-content profile)", { timeout: scaled(900_000) }, () => {
	let ctx: E2EContext;
	let chatId = "";
	const startedAt = new Date().toISOString();
	const all: Array<{ key: string; finding: LayoutFinding; surface: string; viewport: string }> = [];
	const ran: string[] = [];
	const settle = (page: Page) => harnessSettle(page, UI_TIMEOUT);

	before(async () => {
		ctx = await startContext("long-content");
		const { chats } = (await (await fetch(`${ctx.baseUrl}/api/chats`)).json()) as { chats: Array<{ id: string; messageCount: number }> };
		chatId = chats.reduce((best, c) => (c.messageCount > best.messageCount ? c : best)).id;
	}, { timeout: scaled(540_000) });

	after(async () => {
		await ctx?.stop();
	});

	async function check(page: Page, surface: string, viewport: string): Promise<void> {
		const findings = await runLayoutChecks(page);
		ran.push(`${surface} @${viewport}`);
		for (const finding of findings) all.push({ key: layoutKey(surface, viewport, finding), finding, surface, viewport });
	}

	const SURFACES: Array<{ name: string; open: (page: Page) => Promise<void> }> = [
		{
			name: "home",
			open: async (page) => {
				await page.goto(`${ctx.baseUrl}/`, { timeout: scaled(120_000) });
				await page.waitForSelector('[data-testid="open-chain-table"]', { timeout: UI_TIMEOUT });
				await page.waitForSelector('[data-testid="teaching-style-picker"]', { timeout: UI_TIMEOUT });
			},
		},
		{
			name: "chat",
			open: async (page) => {
				await page.goto(`${ctx.baseUrl}/chat/${chatId}`, { timeout: scaled(120_000) });
				await page.waitForSelector('[data-testid="user-message"]', { timeout: UI_TIMEOUT });
			},
		},
		{
			name: "activities",
			open: async (page) => {
				await page.goto(`${ctx.baseUrl}/activities`, { timeout: scaled(120_000) });
				await page.waitForSelector("h1", { timeout: UI_TIMEOUT });
			},
		},
		{
			name: "settings",
			open: async (page) => {
				await page.goto(`${ctx.baseUrl}/chat/new`, { timeout: scaled(120_000) });
				await openSettingsFromSidebar(page, UI_TIMEOUT);
			},
		},
	];

	for (const vp of VIEWPORTS) {
		for (const surface of SURFACES) {
			it(`${surface.name} at ${vp.name} ${vp.width}x${vp.height}`, async () => {
				await withEvidence(ctx, `layout: ${surface.name} ${vp.name}`, async (page) => {
					await page.setViewport({ width: vp.width, height: vp.height });
					await surface.open(page);
					await settle(page);
					await page.evaluate(async () => {
						await document.fonts.ready;
						const animations = document.getAnimations().filter((animation) =>
							animation.playState === "running" && Number.isFinite(animation.effect?.getComputedTiming().endTime),
						);
						await Promise.allSettled(animations.map((animation) => animation.finished));
					});
					await check(page, surface.name, vp.name);
				});
			});
		}
	}

	it("no layout finding outside tests/e2e/layout-known-issues.json", () => {
		const known = new Map(readKnown().known.map((k) => [k.key, k.note]));
		const unique = [...new Map(all.map((a) => [a.key, a])).values()];
		const fresh = unique.filter((a) => !known.has(a.key));
		const stale = [...known.keys()].filter((k) => !unique.some((a) => a.key === k));
		const dir = path.join(ROOT, "artifacts", "ui", "e2e", RUN_ID, "layout");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "findings.json"), JSON.stringify({ viewports: VIEWPORTS, ran, findings: unique, new: fresh.map((f) => f.key), stale }, null, 2));
		if (process.env.LAYOUT_WRITE_KNOWN === "1") {
			const next: KnownIssues = { known: unique.map((a) => ({ key: a.key, note: known.get(a.key) ?? `pre-existing: ${a.finding.detail}` })).sort((a, b) => a.key.localeCompare(b.key)) };
			fs.writeFileSync(KNOWN_FILE, `${JSON.stringify(next, null, "\t")}\n`);
		}
		writeEvidence(
			dir,
			buildEvidence({
				kind: "visual",
				name: "layout checks (overflow, clipped text, overlaps, unreachable controls)",
				status: fresh.length === 0 ? "passed" : "failed",
				startedAt,
				scenario: { name: ctx.scenario, testProvider: false },
				lifecycle: { state: "ready", port: Number(new URL(ctx.baseUrl).port) || null, scratchName: scratchName(ctx.scratch) },
				files: { screenshots: [] },
				interactions: ran.map((step) => ({ step, ok: !fresh.some((f) => `${f.surface} @${f.viewport}` === step), detail: `${all.filter((a) => `${a.surface} @${a.viewport}` === step).length} findings` })),
				visual: { known: unique.length - fresh.length, new: fresh.length, stale: stale.length },
				notes: [...fresh.map((f) => `NEW ${f.key}: ${f.finding.detail}`), ...stale.map((k) => `stale known issue (no longer found): ${k}`)],
			}),
		);
		console.log(`[layout] ${ran.length} surface/viewport checks, ${unique.length} distinct findings, ${fresh.length} new, ${stale.length} stale known. Evidence: ${dir}`);
		assert.equal(ran.length, VIEWPORTS.length * 4, "a surface/viewport check did not run");
		assert.deepEqual(fresh.map((f) => `${f.key}: ${f.finding.detail}`), [], "new layout findings (fix them, or record a pre-existing one in tests/e2e/layout-known-issues.json and docs/known-ui-issues.md)");
	});
});
