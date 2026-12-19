// One axe-core runner for the host e2e a11y run and the plugin harness: inject, run, normalize.

import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const AXE_PATH = path.join(ROOT, "node_modules", "axe-core", "axe.min.js");
export const AXE_IMPACTS = ["critical", "serious", "moderate", "minor", "unknown"];
const HTML_MAX = 200;

/**
 * @typedef {{ id: string, impact: "critical" | "serious" | "moderate" | "minor" | "unknown", target: string[], html: string, help: string }} AxeViolation
 * One entry per offending node.
 */

/**
 * Flatten axe's per-rule violations into one entry per node. Iframe/shadow targets (nested arrays) are flattened to selector strings.
 * @param {{ violations?: Array<{ id: string, impact?: string | null, help: string, nodes: Array<{ target: unknown[], html?: string }> }> }} result
 * @returns {AxeViolation[]}
 */
export function normalizeAxeViolations(result) {
	return (result.violations ?? []).flatMap((v) =>
		v.nodes.map((n) => ({
			id: v.id,
			impact: /** @type {AxeViolation["impact"]} */ (AXE_IMPACTS.find((i) => i === v.impact) ?? "unknown"),
			target: n.target.flat(Infinity).map(String),
			html: (n.html ?? "").slice(0, HTML_MAX),
			help: v.help,
		})),
	);
}

/** @param {AxeViolation[]} violations @returns {Record<string, number>} */
export function countByImpact(violations) {
	const counts = Object.fromEntries(AXE_IMPACTS.map((i) => [i, 0]));
	for (const v of violations) counts[v.impact]++;
	return counts;
}

/**
 * Inject axe-core into `page` (once) and run it.
 * @param {import("puppeteer-core").Page} page
 * @param {{ include?: string[], exclude?: string[], tags?: string[] }} [options]
 * @returns {Promise<{ violations: AxeViolation[], incompleteCount: number, passesCount: number }>}
 */
export async function runAxe(page, { include, exclude, tags } = {}) {
	if (!(await page.evaluate(() => "axe" in globalThis))) await page.addScriptTag({ path: AXE_PATH });
	const context = { ...(include && { include: include.map((s) => [s]) }), ...(exclude && { exclude: exclude.map((s) => [s]) }) };
	const runOptions = tags ? { runOnly: { type: "tag", values: tags } } : {};
	const result = await page.evaluate(
		(ctx, opts) => /** @type {any} */ (globalThis).axe.run(Object.keys(ctx).length ? ctx : globalThis.document, opts),
		context,
		runOptions,
	);
	return { violations: normalizeAxeViolations(result), incompleteCount: result.incomplete.length, passesCount: result.passes.length };
}
