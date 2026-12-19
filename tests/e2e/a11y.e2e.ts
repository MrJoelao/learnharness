import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import type { Page } from "puppeteer-core";
import { type AxeViolation, AXE_IMPACTS, countByImpact, runAxe } from "../../scripts/ui/axe.mjs";
import { buildEvidence, scratchName, writeEvidence } from "../../scripts/ui/evidence.mjs";
import { type E2EContext, RUN_ID, openSettingsFromSidebar, settle as harnessSettle, startContext, withEvidence } from "./harness.ts";

const UI_TIMEOUT = 30_000;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

type Scan = {
	route: string;
	state: string;
	violations: AxeViolation[];
	incompleteCount: number;
	passesCount: number;
};

describe("a11y report (axe-core, report-only)", { timeout: 600_000 }, () => {
	let ctx: E2EContext;
	const startedAt = new Date().toISOString();
	const scans: Scan[] = [];
	const failed: Array<{ route: string; state: string; error: string }> = [];
	const settle = (page: Page) => harnessSettle(page, UI_TIMEOUT);

	before(async () => {
		ctx = await startContext("demo");
	}, { timeout: 540_000 });

	after(async () => {
		await ctx?.stop();
	});

	async function scan(page: Page, route: string, state: string): Promise<void> {
		try {
			await runScan(page, route, state);
		} catch (error) {
			failed.push({ route, state, error: String(error) });
			throw error;
		}
	}

	async function runScan(page: Page, route: string, state: string): Promise<void> {
		const { violations, incompleteCount, passesCount } = await runAxe(page);
		scans.push({ route, state, violations, incompleteCount, passesCount });
	}

	it("scans home", async () => {
		await withEvidence(ctx, "a11y: scan home", async (page) => {
			await page.goto(`${ctx.baseUrl}/`);
			await page.waitForSelector('[data-testid="open-chain-table"]', { timeout: UI_TIMEOUT });
			await settle(page);
			await scan(page, "/", "default");
		});
	});

	it("scans activities with demo data", async () => {
		await withEvidence(ctx, "a11y: scan activities", async (page) => {
			await page.goto(`${ctx.baseUrl}/activities`);
			await page.waitForFunction(() => document.body.innerText.includes("Plant study"), { timeout: UI_TIMEOUT });
			await settle(page);
			await scan(page, "/activities", "demo data");
		});
	});

	it("scans the settings dialog", async () => {
		await withEvidence(ctx, "a11y: scan settings", async (page) => {
			await page.goto(`${ctx.baseUrl}/chat/new`);
			await openSettingsFromSidebar(page, UI_TIMEOUT);
			await settle(page);
			await scan(page, "/chat/new", "settings dialog open");
		});
	});

	it("keyboard: Tab focuses a visible element and Escape closes settings", async () => {
		await withEvidence(ctx, "a11y: keyboard", async (page) => {
			await page.goto(`${ctx.baseUrl}/chat/new`);
			await page.waitForSelector('[data-testid="settings-entry"]', { timeout: UI_TIMEOUT });
			await settle(page);
			await page.keyboard.press("Tab");
			const visible = await page.evaluate(() => {
				const el = document.activeElement;
				if (!el || el === document.body) return false;
				const r = el.getBoundingClientRect();
				return r.width > 0 && r.height > 0;
			});
			assert.ok(visible, "Tab did not focus a visible element");
			await openSettingsFromSidebar(page, UI_TIMEOUT);
			await page.keyboard.press("Escape");
			await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), { timeout: UI_TIMEOUT });
		});
	});

	it("writes a valid report", () => {
		const dir = path.join(ROOT, "artifacts", "ui", "a11y", RUN_ID);
		const violations = scans.flatMap((s) => s.violations);
		const byImpact = countByImpact(violations);
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "axe.json"), JSON.stringify({ scans, failed }, null, 2));
		const file = writeEvidence(
			dir,
			buildEvidence({
				kind: "a11y",
				name: "a11y report (axe-core, report-only)",
				status: failed.length === 0 && scans.length === 3 ? "passed" : "failed",
				startedAt,
				scenario: { name: ctx.scenario, testProvider: false },
				viewport: { width: 1280, height: 900 },
				lifecycle: { state: "ready", port: Number(new URL(ctx.baseUrl).port) || null, scratchName: scratchName(ctx.scratch) },
				files: { screenshots: [], axe: "axe.json" },
				interactions: [
					...scans.map((s) => ({ step: `axe ${s.route} (${s.state})`, ok: true, detail: `${s.violations.length} violations, ${s.incompleteCount} incomplete, ${s.passesCount} passes` })),
					...failed.map((f) => ({ step: `axe ${f.route} (${f.state})`, ok: false, detail: f.error })),
				],
				axe: { violations, byImpact },
			}),
		);
		const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { axe: { violations: unknown[] } };
		assert.equal(parsed.axe.violations.length, violations.length);
		console.log(`[a11y] report: ${file}`);
		for (const s of scans) console.log(`[a11y] ${s.route} (${s.state}): ${s.violations.length} violations, ${s.incompleteCount} incomplete, ${s.passesCount} passes`);
		console.log(`[a11y] totals by impact: ${AXE_IMPACTS.map((i) => `${i}=${byImpact[i]}`).join(" ")}`);
		assert.equal(failed.length, 0, `scans errored: ${failed.map((f) => `${f.route} (${f.state})`).join(", ")}`);
		assert.equal(scans.length, 3, "an axe scan did not run");
	});
});
