/* global document, requestAnimationFrame, scrollX, scrollY -- these run inside the page via page.evaluate */
// Optional visual regression helpers (docs/visual-regression.md). Additive part of the qa-kit surface.
// captureStable() makes a screenshot deterministic; compareToBaseline() diffs it against a per-platform baseline.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

export const DEFAULT_PIXEL_THRESHOLD = 0.1;
export const DEFAULT_MAX_DIFF_RATIO = 0.001;
/** 2026-01-01T00:00:00Z, the instant the demo scenario is seeded at. */
export const FROZEN_TIME_MS = Date.parse("2026-01-01T00:00:00.000Z");
const MASK_COLOR = "#ff00ff";
const MASK_ATTR = "data-lh-visual-mask";
const STABLE_CSS = "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}";

/** Platform directory name baselines are stored under. */
export const platformKey = () => `${os.platform()}-${os.arch()}`;

/** `<surface>--<theme>--<W>x<H>`: the baseline file stem and the output dir name. */
export const baselineStem = ({ surface, theme, viewport }) => `${surface}--${theme}--${viewport.width}x${viewport.height}`;

/**
 * Prepare a page before navigating: fixed clock, UTC, reduced motion. Call once per page, before `goto`.
 * @param {import("puppeteer-core").Page} page @param {{ freezeTime?: number | null }} [options]
 */
export async function prepareStablePage(page, { freezeTime = FROZEN_TIME_MS } = {}) {
	await page.emulateTimezone("UTC");
	await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
	if (freezeTime !== null) {
		// Date is frozen at one instant; timers (setTimeout, rAF, performance.now) are untouched so the app keeps running.
		await page.evaluateOnNewDocument((fixed) => {
			const RealDate = Date;
			class FrozenDate extends RealDate {
				constructor(...args) {
					if (args.length === 0) super(fixed);
					else super(...args);
				}
				static now() {
					return fixed;
				}
			}
			globalThis.Date = FrozenDate;
		}, freezeTime);
	}
}

/**
 * Make the page deterministic and return its PNG. Animations, transitions and the caret are off, fonts are loaded,
 * the network is idle. `hide` selectors become `visibility:hidden`; `mask` selectors are covered by solid boxes.
 * @param {import("puppeteer-core").Page} page
 * @param {{ fullPage?: boolean, mask?: string[], hide?: string[] }} [options]
 * @returns {Promise<Buffer>}
 */
export async function captureStable(page, { fullPage = false, mask = [], hide = [] } = {}) {
	const style = await page.addStyleTag({ content: `${STABLE_CSS}${hide.map((s) => `${s}{visibility:hidden!important}`).join("")}` });
	try {
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		// concurrency 2: the app keeps the /api/events SSE stream open.
		await page.waitForNetworkIdle({ idleTime: 500, concurrency: 2, timeout: 90_000 });
		await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
		if (mask.length > 0) {
			await page.evaluate(
				(selectors, color, attr) => {
					for (const selector of selectors) {
						for (const el of document.querySelectorAll(selector)) {
							const r = el.getBoundingClientRect();
							if (r.width === 0 || r.height === 0) continue;
							const box = document.createElement("div");
							box.setAttribute(attr, "");
							box.style.cssText = `position:absolute;z-index:2147483647;pointer-events:none;background:${color};left:${r.left + scrollX}px;top:${r.top + scrollY}px;width:${r.width}px;height:${r.height}px`;
							document.body.appendChild(box);
						}
					}
				},
				mask,
				MASK_COLOR,
				MASK_ATTR,
			);
		}
		return Buffer.from(await page.screenshot({ type: "png", fullPage }));
	} finally {
		await page.evaluate((attr) => document.querySelectorAll(`[${attr}]`).forEach((n) => n.remove()), MASK_ATTR).catch(() => undefined);
		await style.evaluate((n) => n.remove()).catch(() => undefined);
	}
}

/**
 * @typedef {{ status: "match" | "mismatch" | "missing-baseline" | "updated", diffRatio: number, diffPixels: number, diffPath: string | null,
 *   actualPath: string, baselinePath: string, platform: string, name: string, surface: string, theme: string, viewport: { width: number, height: number },
 *   threshold: number, maxDiffRatio: number, note?: string }} VisualResult
 */

/**
 * Compare `png` with the baseline of the current platform.
 * @param {{ name: string, surface: string, theme: string, viewport: { width: number, height: number }, png: Buffer, baselineDir: string, outDir: string,
 *   threshold?: number, maxDiffRatio?: number, update?: boolean, platform?: string, ci?: boolean }} input
 *   `update` rewrites the baseline (status `updated`); it defaults to LH_VISUAL_UPDATE=1 and throws when CI is set.
 * @returns {VisualResult}
 */
export function compareToBaseline({ name, surface, theme, viewport, png, baselineDir, outDir, threshold = DEFAULT_PIXEL_THRESHOLD, maxDiffRatio = DEFAULT_MAX_DIFF_RATIO, update = process.env.LH_VISUAL_UPDATE === "1", platform = platformKey(), ci = Boolean(process.env.CI) }) {
	const stem = baselineStem({ surface, theme, viewport });
	const baselinePath = path.join(baselineDir, platform, `${stem}.png`);
	const dir = path.join(outDir, stem);
	const actualPath = path.join(dir, "actual.png");
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(actualPath, png);
	const base = { name, surface, theme, viewport, threshold, maxDiffRatio, platform, actualPath, baselinePath };
	if (update) {
		if (ci) throw new Error("visual baselines are not updated in CI (CI is set)");
		fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
		fs.writeFileSync(baselinePath, png);
		return { ...base, status: "updated", diffRatio: 0, diffPixels: 0, diffPath: null };
	}
	if (!fs.existsSync(baselinePath)) return { ...base, status: "missing-baseline", diffRatio: 0, diffPixels: 0, diffPath: null };
	const expected = PNG.sync.read(fs.readFileSync(baselinePath));
	const actual = PNG.sync.read(png);
	if (expected.width !== actual.width || expected.height !== actual.height) {
		return { ...base, status: "mismatch", diffRatio: 1, diffPixels: actual.width * actual.height, diffPath: null, note: `size ${actual.width}x${actual.height} differs from baseline ${expected.width}x${expected.height}` };
	}
	const diff = new PNG({ width: actual.width, height: actual.height });
	const diffPixels = pixelmatch(expected.data, actual.data, diff.data, actual.width, actual.height, { threshold });
	const diffRatio = diffPixels / (actual.width * actual.height);
	if (diffRatio <= maxDiffRatio) return { ...base, status: "match", diffRatio, diffPixels, diffPath: null };
	const diffPath = path.join(dir, "diff.png");
	fs.writeFileSync(diffPath, PNG.sync.write(diff));
	return { ...base, status: "mismatch", diffRatio, diffPixels, diffPath };
}

/** A result fails the run when it mismatches, or when the baseline is missing and `strict` (LH_VISUAL_STRICT=1) is on. @param {VisualResult} result */
export const visualFailed = (result, strict = process.env.LH_VISUAL_STRICT === "1") => result.status === "mismatch" || (strict && result.status === "missing-baseline");

/** The `visual` field of an evidence record (kind "visual"), paths relative to `evidenceDir`. @param {VisualResult[]} results @param {string} evidenceDir */
export function visualEvidence(results, evidenceDir) {
	const rel = (p) => (p ? path.relative(evidenceDir, p) : null);
	return {
		platform: results[0]?.platform ?? platformKey(),
		results: results.map((r) => ({ name: r.name, surface: r.surface, theme: r.theme, viewport: r.viewport, status: r.status, diffRatio: r.diffRatio, diffPixels: r.diffPixels, actual: rel(r.actualPath), diff: rel(r.diffPath), baseline: path.basename(r.baselinePath), ...(r.note && { note: r.note }) })),
	};
}
