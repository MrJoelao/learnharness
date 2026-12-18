import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import type { Page } from "puppeteer-core";
import { type E2EContext, RUN_ID, openSettingsFromSidebar, settle as harnessSettle, startContext, withEvidence } from "./harness.ts";

const UI_TIMEOUT = 30_000;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const AXE_PATH = path.join(ROOT, "node_modules", "axe-core", "axe.min.js");
const IMPACTS = ["critical", "serious", "moderate", "minor", "unknown"] as const;
type Impact = (typeof IMPACTS)[number];

type Scan = {
	route: string;
	state: string;
	violations: Array<{ id: string; impact: Impact; help: string; targets: string[] }>;
	incompleteCount: number;
	passesCount: number;
};

type AxeResult = {
	violations: Array<{ id: string; impact?: string | null; help: string; nodes: Array<{ target: unknown[] }> }>;
	incomplete: unknown[];
	passes: unknown[];
};

describe("a11y report (axe-core, report-only)", { timeout: 600_000 }, () => {
	let ctx: E2EContext;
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
		if (!(await page.evaluate(() => "axe" in window))) await page.addScriptTag({ path: AXE_PATH });
		const result = (await page.evaluate(() => (window as unknown as { axe: { run: () => Promise<unknown> } }).axe.run())) as AxeResult;
		scans.push({
			route,
			state,
			violations: result.violations.map((v) => ({
				id: v.id,
				impact: IMPACTS.find((i) => i === v.impact) ?? "unknown",
				help: v.help,
				targets: v.nodes.map((n) => n.target.map(String).join(" ")),
			})),
			incompleteCount: result.incomplete.length,
			passesCount: result.passes.length,
		});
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
		const totals: Record<Impact, number> = { critical: 0, serious: 0, moderate: 0, minor: 0, unknown: 0 };
		for (const s of scans) for (const v of s.violations) totals[v.impact]++;
		const dir = path.join(ROOT, "artifacts", "ui", "a11y", RUN_ID);
		fs.mkdirSync(dir, { recursive: true });
		const file = path.join(dir, "report.json");
		fs.writeFileSync(file, JSON.stringify({ runId: RUN_ID, scans, failed, totalsByImpact: totals }, null, 2));
		const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { scans: Scan[]; failed: unknown[] };
		assert.equal(parsed.scans.length, scans.length);
		console.log(`[a11y] report: ${file}`);
		for (const s of scans) console.log(`[a11y] ${s.route} (${s.state}): ${s.violations.length} violations, ${s.incompleteCount} incomplete, ${s.passesCount} passes`);
		console.log(`[a11y] totals by impact: ${IMPACTS.map((i) => `${i}=${totals[i]}`).join(" ")}`);
		assert.equal(failed.length, 0, `scans errored: ${failed.map((f) => `${f.route} (${f.state})`).join(", ")}`);
		assert.equal(scans.length, 3, "an axe scan did not run");
	});
});
