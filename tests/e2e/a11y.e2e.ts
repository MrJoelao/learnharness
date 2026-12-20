import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";
import type { Page } from "puppeteer-core";
import { type AxeViolation, AXE_IMPACTS, countByImpact, runAxe } from "../../scripts/ui/axe.mjs";
import { assertMayUpdateBaseline, diffBaseline, entryKey, normalizeTarget, parseBaseline, renderSummary, serializeBaseline, toEntries } from "../../scripts/ui/a11y-baseline.mjs";
import { buildEvidence, scratchName, writeEvidence } from "../../scripts/ui/evidence.mjs";
import { type E2EContext, RUN_ID, openSettingsFromSidebar, settle as harnessSettle, startContext, withEvidence, scaled } from "./harness.ts";

const UI_TIMEOUT = scaled(process.env.CI ? 120_000 : 60_000);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const BASELINE_PATH = path.join(ROOT, "tests", "e2e", "a11y-baseline.json");
const UPDATE = process.env.LH_A11Y_UPDATE_BASELINE === "1";
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const BASELINE_KEYS = new Set((fs.existsSync(BASELINE_PATH) ? parseBaseline(fs.readFileSync(BASELINE_PATH, "utf8")) : []).map(entryKey));
const WORKSPACE_ID = "workspace_00000000-0000-4000-8000-000000000001";

type Scan = { surface: string; theme: Theme; violations: AxeViolation[]; incompleteCount: number; passesCount: number };
type Surface = { name: string; open: (page: Page, ctx: E2EContext) => Promise<void>; include?: string[] };

const click = async (page: Page, selector: string) => {
	const el = await page.waitForSelector(selector, { timeout: UI_TIMEOUT });
	await el?.evaluate((node) => (node as HTMLElement).click());
};
// Chats seeded on the same date list in no fixed order, so pick by title prefix (empty: the only chat).
const sessionIdByTitle = async (page: Page, titlePrefix: string) => {
	await page.waitForSelector("[data-session-id]", { timeout: UI_TIMEOUT });
	const id = await page.evaluate((prefix) => [...document.querySelectorAll("[data-session-id]")].find((el) => el.textContent?.startsWith(prefix))?.getAttribute("data-session-id") ?? "", titlePrefix);
	assert.ok(id, `no chat starting with "${titlePrefix}" in the sidebar`);
	return id;
};
const openDeleteDialog = async (page: Page, ctx: E2EContext) => {
	await page.goto(`${ctx.baseUrl}/chat/new`);
	await page.waitForSelector('[data-testid="session-row"]', { timeout: UI_TIMEOUT });
	await page.click('[data-testid="session-row"]', { button: "right" });
	await click(page, '[data-testid="ctx-delete"]');
	await page.waitForSelector('[data-testid="delete-session-dialog"]', { timeout: UI_TIMEOUT });
};

const DEMO_SURFACES: Surface[] = [
	{ name: "new-chat", open: async (page, ctx) => { await page.goto(`${ctx.baseUrl}/chat/new`); await page.waitForSelector('[data-testid="composer"]', { timeout: UI_TIMEOUT }); } },
	{ name: "sidebar", include: ["aside"], open: async (page, ctx) => { await page.goto(`${ctx.baseUrl}/chat/new`); await page.waitForSelector('[data-testid="session-row"]', { timeout: UI_TIMEOUT }); } },
	{ name: "chat-with-messages", open: async (page, ctx) => {
		await page.goto(`${ctx.baseUrl}/chat/new`);
		await page.goto(`${ctx.baseUrl}/chat/${await sessionIdByTitle(page, "Learning about plants")}`);
		await page.waitForFunction(() => document.body.innerText.includes("How do plants make food?"), { timeout: UI_TIMEOUT });
	} },
	{ name: "activities", open: async (page, ctx) => { await page.goto(`${ctx.baseUrl}/activities`); await page.waitForFunction(() => document.body.innerText.includes("Plant study"), { timeout: UI_TIMEOUT }); } },
	{ name: "workspace", open: async (page, ctx) => { await page.goto(`${ctx.baseUrl}/workspaces/${WORKSPACE_ID}`); await page.waitForSelector("main", { timeout: UI_TIMEOUT }); await page.waitForFunction(() => !document.querySelector('[data-testid="workspace-loading"]') && document.body.innerText.includes("Plant study"), { timeout: UI_TIMEOUT }); } },
	{ name: "graph", open: async (page, ctx) => { await page.goto(`${ctx.baseUrl}/`); await page.waitForSelector('[data-testid="open-chain-table"]', { timeout: UI_TIMEOUT }); } },
	{ name: "graph-chain-table", open: async (page, ctx) => {
		await page.goto(`${ctx.baseUrl}/`);
		await click(page, '[data-testid="open-chain-table"]');
		await page.waitForFunction(() => /Chains 1\D+Nodes 2/.test(document.body.innerText), { timeout: UI_TIMEOUT });
	} },
	{ name: "graph-topics", open: async (page, ctx) => {
		await page.goto(`${ctx.baseUrl}/`);
		await click(page, '[data-testid="open-chain-table"]');
		await click(page, '[data-testid="chains-group-by-topics"]');
		await page.waitForFunction(() => document.body.innerText.includes("Plants"), { timeout: UI_TIMEOUT });
	} },
	{ name: "settings-dialog", open: async (page, ctx) => { await page.goto(`${ctx.baseUrl}/chat/new`); await openSettingsFromSidebar(page, UI_TIMEOUT); } },
	{ name: "delete-session-dialog", open: openDeleteDialog },
];

const LONG_SURFACES: Surface[] = [
	{ name: "long-content-chat", open: async (page, ctx) => {
		await page.goto(`${ctx.baseUrl}/chat/new`);
		await page.goto(`${ctx.baseUrl}/chat/${await sessionIdByTitle(page, "A very long chat title")}`);
		await page.waitForSelector('[data-testid="composer"]', { timeout: UI_TIMEOUT });
		// The long code lines render late; the scrollable code region must be in the DOM before the scan.
		await page.waitForSelector(".overflow-x-auto", { timeout: UI_TIMEOUT });
	} },
	{ name: "long-content-graph", open: async (page, ctx) => { await page.goto(`${ctx.baseUrl}/`); await page.waitForSelector('[data-testid="open-chain-table"]', { timeout: UI_TIMEOUT }); } },
];

async function setTheme(ctx: E2EContext, mode: Theme): Promise<void> {
	const { themes } = (await (await fetch(`${ctx.baseUrl}/api/themes`)).json()) as { themes: Array<{ id: string; mode: string }> };
	const theme = (mode === "dark" ? themes.find((t) => t.id === "default" && t.mode === "dark") : null) ?? themes.find((t) => t.mode === mode);
	assert.ok(theme, `host has no ${mode} theme`);
	const res = await fetch(`${ctx.baseUrl}/api/settings/appearance`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: theme.id }) });
	assert.ok(res.ok, `PUT /api/settings/appearance failed: ${res.status}`);
}

describe("a11y gate (axe-core, baseline)", { timeout: scaled(1_800_000) }, () => {
	const contexts: E2EContext[] = [];
	const startedAt = new Date().toISOString();
	const scans: Scan[] = [];
	const failed: Array<{ surface: string; theme: Theme; error: string }> = [];
	const focusResults: Array<{ step: string; ok: boolean; detail?: string }> = [];
	let demo: E2EContext;

	after(async () => {
		for (const c of contexts) await c.stop();
	});

	async function scanSurfaces(ctx: E2EContext, surfaces: Surface[], theme: Theme): Promise<void> {
		await setTheme(ctx, theme);
		for (const s of surfaces) {
			const scanOnce = () => withEvidence(ctx, `a11y: ${s.name} (${theme})`, async (page) => {
				// Routes not in the harness warm-up (workspaces, chat/<id>) compile on first request in `next dev`.
				page.setDefaultNavigationTimeout(scaled(180_000));
				await s.open(page, ctx);
				await harnessSettle(page, UI_TIMEOUT);
				// Lazy panels and the composer's client-only controls mount after network idle; let them settle.
				await page.waitForSelector('[data-testid="session-row"]', { timeout: UI_TIMEOUT });
				// color-contrast is wrong mid-transition, under hover/focus or before web fonts load.
				const quiesce = async () => {
					await page.mouse.move(0, 0);
					await page.evaluate(async () => {
						(document.activeElement as HTMLElement | null)?.blur?.();
						await document.fonts.ready;
						await Promise.allSettled(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished));
					});
					await new Promise((resolve) => setTimeout(resolve, 1000));
				};
				await quiesce();
				const dark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
				assert.equal(dark, theme === "dark", `html.dark is ${dark} but the ${theme} theme is selected`);
				const keyOf = (v: AxeViolation) => entryKey({ surface: s.name, theme, rule: v.id, target: normalizeTarget(v.target), impact: v.impact });
				let { violations, incompleteCount, passesCount } = await runAxe(page, { include: s.include });
				if (violations.some((v) => !BASELINE_KEYS.has(keyOf(v)))) {
					// Keep a not-in-baseline violation only when a second scan sees it too.
					await quiesce();
					const stable = new Set((await runAxe(page, { include: s.include })).violations.map(keyOf));
					violations = violations.filter((v) => BASELINE_KEYS.has(keyOf(v)) || stable.has(keyOf(v)));
				}
				scans.push({ surface: s.name, theme, violations, incompleteCount, passesCount });
			});
			try {
				try {
					await scanOnce();
				} catch (error) {
					if (!String(error).includes("TimeoutError")) throw error;
					await scanOnce();
				}
			} catch (error) {
				failed.push({ surface: s.name, theme, error: String(error).split("\n")[0] ?? "" });
			}
		}
	}

	it("scans demo surfaces in light and dark", { timeout: scaled(1_200_000) }, async () => {
		demo = await startContext("demo");
		contexts.push(demo);
		for (const theme of THEMES) await scanSurfaces(demo, DEMO_SURFACES, theme);
	});

	// App behavior, probed: both dialogs move focus inside on open and Escape closes them. Only the settings
	// dialog returns focus to its opener; the delete-session dialog drops focus to <body> (documented in docs/a11y.md).
	const focus = async (step: string, fn: () => Promise<void>) => {
		try {
			await fn();
			focusResults.push({ step, ok: true });
		} catch (error) {
			focusResults.push({ step, ok: false, detail: String(error).split("\n")[0] });
		}
	};
	const activeInsideDialog = (page: Page) => page.waitForFunction(() => !!document.activeElement?.closest('[role="dialog"]'), { timeout: UI_TIMEOUT });
	const dialogGone = (page: Page) => page.waitForFunction(() => !document.querySelector('[role="dialog"]'), { timeout: UI_TIMEOUT });

	it("focus: keyboard and dialogs", async () => {
		assert.ok(demo, "demo instance missing: the first test's startContext failed");
		await setTheme(demo, "light");
		try {
		await withEvidence(demo, "a11y: keyboard focus", async (page) => {
			await page.goto(`${demo.baseUrl}/chat/new`);
			await page.waitForSelector('[data-testid="settings-entry"]', { timeout: UI_TIMEOUT });
			await harnessSettle(page, UI_TIMEOUT);
			await focus("Tab focuses a visible element", async () => {
				await page.keyboard.press("Tab");
				const visible = await page.evaluate(() => {
					const el = document.activeElement;
					if (!el || el === document.body) return false;
					const r = el.getBoundingClientRect();
					return r.width > 0 && r.height > 0;
				});
				assert.ok(visible, "Tab did not focus a visible element");
			});
			await focus("settings dialog: focus moves inside, Escape closes, focus returns to settings-entry", async () => {
				await openSettingsFromSidebar(page, UI_TIMEOUT);
				await activeInsideDialog(page);
				await page.keyboard.press("Escape");
				await dialogGone(page);
				await page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "settings-entry", { timeout: UI_TIMEOUT });
			});
			await focus("delete-session dialog: focus moves inside, Escape closes (focus is not restored: app behavior)", async () => {
				await openDeleteDialog(page, demo);
				await activeInsideDialog(page);
				await page.keyboard.press("Escape");
				await dialogGone(page);
			});
		});
		} finally {
			await demo.stop();
		}
		const bad = focusResults.filter((f) => !f.ok);
		assert.equal(bad.length, 0, `focus checks failed: ${bad.map((f) => `${f.step}: ${f.detail}`).join("; ")}`);
	});

	// One isolated instance per checkout: the demo instance is stopped at the end of the focus test.
	it("scans the long-content scenario in light and dark", { timeout: scaled(900_000) }, async () => {
		const long = await startContext("long-content");
		contexts.push(long);
		for (const theme of THEMES) await scanSurfaces(long, LONG_SURFACES, theme);
	});

	it("compares against the baseline and writes the report", () => {
		const dir = path.join(ROOT, "artifacts", "ui", "a11y", RUN_ID);
		fs.mkdirSync(dir, { recursive: true });
		const violations = scans.flatMap((s) => s.violations);
		const seen = toEntries(scans);
		const baseline = fs.existsSync(BASELINE_PATH) ? parseBaseline(fs.readFileSync(BASELINE_PATH, "utf8")) : [];
		const notScanned = baseline.filter((e) => failed.some((f) => f.surface === e.surface && f.theme === e.theme));
		const diff = diffBaseline(baseline.filter((e) => !notScanned.includes(e)), seen);
		const addedKeys = new Set(diff.added.map(entryKey));
		const newViolations = scans.flatMap((s) =>
			s.violations.filter((v) => addedKeys.has(entryKey({ surface: s.surface, theme: s.theme, rule: v.id, target: normalizeTarget(v.target), impact: v.impact }))),
		);
		const byImpact = countByImpact(violations);
		const expectedScans = DEMO_SURFACES.length * 2 + LONG_SURFACES.length * 2;
		const complete = failed.length === 0 && scans.length === expectedScans;

		let updated = false;
		if (UPDATE) {
			assertMayUpdateBaseline(process.env);
			assert.ok(complete, "refusing to rewrite the baseline from an incomplete run");
			fs.writeFileSync(BASELINE_PATH, serializeBaseline(seen));
			updated = true;
			console.log(`[a11y] baseline rewritten: ${seen.length} entries, +${diff.added.length} added, -${diff.fixed.length} removed`);
			for (const e of diff.added) console.log(`[a11y]   + ${e.surface} [${e.theme}] ${e.rule} ${e.target}`);
			for (const e of diff.fixed) console.log(`[a11y]   - ${e.surface} [${e.theme}] ${e.rule} ${e.target}`);
		}
		const summary = renderSummary({ runId: RUN_ID, scans, failed, diff: updated ? { added: [], fixed: [], unchanged: seen.length } : diff, baselineCount: updated ? seen.length : baseline.length, updated, focusResults, notScannedCount: notScanned.length });
		fs.writeFileSync(path.join(dir, "summary.md"), summary);
		fs.writeFileSync(path.join(dir, "axe.json"), JSON.stringify({ scans, failed, newViolations, fixed: diff.fixed }, null, 2));
		const gateFailed = !updated && diff.added.length > 0;
		const file = writeEvidence(
			dir,
			buildEvidence({
				kind: "a11y",
				name: "a11y gate (axe-core, baseline)",
				status: complete && focusResults.every((f) => f.ok) && !gateFailed ? "passed" : "failed",
				startedAt,
				scenario: { name: "demo+long-content", testProvider: false },
				viewport: { width: 1280, height: 900 },
				lifecycle: { state: "ready", port: Number(new URL(demo.baseUrl).port) || null, scratchName: scratchName(demo.scratch) },
				files: { screenshots: [], axe: "axe.json" },
				interactions: [
					...scans.map((s) => ({ step: `axe ${s.surface} [${s.theme}]`, ok: true, detail: `${s.violations.length} nodes, ${s.incompleteCount} incomplete, ${s.passesCount} passes` })),
					...failed.map((f) => ({ step: `axe ${f.surface} [${f.theme}]`, ok: false, detail: f.error })),
					...focusResults.map((f) => ({ step: `focus: ${f.step}`, ok: f.ok, detail: f.detail ?? "" })),
				],
				notes: [`summary: summary.md`, `baseline: ${baseline.length} entries; new ${diff.added.length}, fixed ${diff.fixed.length}, not scanned ${notScanned.length}`, ...diff.fixed.map((e: { surface: string; theme: string; rule: string }) => `fixed: ${e.surface} [${e.theme}] ${e.rule}`)],
				axe: { violations, byImpact, newViolations },
			}),
		);
		JSON.parse(fs.readFileSync(file, "utf8"));
		console.log(`[a11y] report: ${file}\n[a11y] summary: ${path.join(dir, "summary.md")}`);
		console.log(`[a11y] totals by impact: ${AXE_IMPACTS.map((i) => `${i}=${byImpact[i]}`).join(" ")}; new=${diff.added.length} fixed=${diff.fixed.length}`);
		assert.equal(failed.length, 0, `scans errored: ${failed.map((f) => `${f.surface} [${f.theme}]: ${f.error}`).join("; ")}`);
		assert.equal(scans.length, expectedScans, "an axe scan did not run");
		assert.equal(gateFailed, false, `${diff.added.length} new a11y violation(s) not in the baseline:\n${diff.added.map((e: { surface: string; theme: string; rule: string; impact: string; target: string }) => `  ${e.surface} [${e.theme}] ${e.rule} (${e.impact}) ${e.target}`).join("\n")}\nSee ${path.join(dir, "summary.md")}. Fix them; update the baseline only for accepted pre-existing issues (docs/a11y.md).`);
	});
});
