/**
 * The widget kit and the card's live updates in a real Chromium: a document
 * that grows in place, and a corrected one that replaces it without losing
 * what the learner had set. Returns early where no browser is installed.
 */
import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import puppeteer from "puppeteer-core";
import { composeWidgetDocument } from "../src/core/widget-kit.ts";
import { resolveChromeExecutablePath } from "../src/agent/subagents/headless.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SPEC = {
	title: "Line",
	description: "y = m x",
	steps: [{ title: "One", state: { tag: "a" } }, { title: "Two", state: { tag: "b" } }],
};
const BASE = `<svg viewBox="0 0 640 300"><g id="scene"></g></svg>
<nav data-steps></nav>
<label>Slope <input type="range" name="m" min="0" max="2" step="0.5" value="1"></label>
<script>
render(S => {
	const plot = axes("#scene", { x: [0, 4], y: [0, 4] });
	put("#scene", "line", "path", { d: plot.line(x => S.m * x), fill: "none", stroke: "var(--accent)", "data-m": S.m });
	put("#scene", "tag", "text", { x: 60, y: 40 }, S.step.tag);
	if (S.m > 1) put("#scene", "steep", "circle", { cx: 100, cy: 100, r: 5 });
});
</script>`;
const GROWN = `${BASE}\n<button name="double">Double</button>\n<script>on("double", () => set({ m: 2 }));</script>`;
const CORRECTED = GROWN.replace("S.m * x)", "S.m * x / 2)");

const CARD = `
import { createRoot } from "react-dom/client";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { InteractionLayersProvider } from "@/components/interaction-layers";
import { WidgetCard } from "@/components/widgets/inline-widget";
const root = createRoot(document.getElementById("root"));
window.show = (html, themeCss) => flushSync(() => root.render(createElement(InteractionLayersProvider, null,
	createElement(WidgetCard, { state: { kind: "ready", title: "Line", html, verifying: true }, themeCss }))));`;

describe("widget kit in Chromium", () => {
	it("draws, grows in place and hands the learner's state to a correction", { timeout: 60_000 }, async () => {
		const executablePath = resolveChromeExecutablePath();
		if (!executablePath) return;
		const bundle = await build({
			stdin: { contents: CARD, resolveDir: ROOT, loader: "tsx" },
			alias: { "@": ROOT },
			bundle: true,
			write: false,
			format: "iife",
			jsx: "automatic",
			logLevel: "silent",
			// The core barrel reaches server-only hashing that this page never calls.
			plugins: [{
				name: "no-node-builtins",
				setup(builder) {
					builder.onResolve({ filter: /^node:/ }, (args) => ({ path: args.path, namespace: "stub" }));
					builder.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "module.exports = {};", loader: "js" }));
				},
			}],
			define: { "process.env.NODE_ENV": '"production"' },
		});
		const script = bundle.outputFiles[0]?.text ?? "";
		const browser = await puppeteer.launch({ executablePath, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
		try {
			const page = await browser.newPage();
			const errors: string[] = [];
			page.on("pageerror", (error) => errors.push(String(error)));
			await page.setContent('<div id="root"></div>');
			await page.addScriptTag({ content: script });
			const show = (fragment: string, theme = ":root{--accent:rgb(1, 2, 3)}") => page.evaluate((html, css) => {
				(window as unknown as { show: (html: string, css: string) => void }).show(html, css);
			}, composeWidgetDocument(fragment, SPEC), theme);
			const frame = async () => {
				const iframe = await page.waitForSelector('[data-testid="widget-iframe"]');
				const content = await iframe?.contentFrame();
				assert.ok(content);
				return content;
			};
			const attribute = async (name: string) => (await frame()).$eval("[data-m]", (line, key) => line.getAttribute(key), name);
			const stroke = async () => (await frame()).$eval("[data-m]", (line) => getComputedStyle(line).stroke);
			const settled = () => new Promise((resolve) => setTimeout(resolve, 800));

			await show(BASE);
			await settled();
			const first = await frame();
			assert.equal(await stroke(), "rgb(1, 2, 3)", "the app theme wins over the kit's defaults");
			await first.focus("input");
			await page.keyboard.press("ArrowRight");
			await first.click("button[name=next]");
			assert.equal(await attribute("data-m"), "1.5");
			assert.equal(await first.$$eval("circle", (found) => found.length), 1);

			await show(GROWN);
			await settled();
			assert.equal(await frame() === first, true, "growth keeps the running document");
			assert.equal(await attribute("data-m"), "1.5");
			await first.click("button[name=double]");
			assert.equal(await attribute("data-m"), "2", "the added script runs and shares the kit");

			const before = await attribute("d");
			await show(CORRECTED);
			await settled();
			assert.equal(await frame() === first, false, "a changed document is loaded afresh");
			assert.equal(await attribute("data-m"), "2", "control values carry over");
			assert.equal(await (await frame()).$eval("nav", (nav) => nav.textContent?.includes("2/2") ?? false), true, "so does the step");
			assert.notEqual(await attribute("d"), before);
			assert.equal((await page.$$("iframe")).length, 1);

			await show(CORRECTED, ":root{--accent:rgb(9, 9, 9)}");
			await settled();
			assert.equal(await stroke(), "rgb(9, 9, 9)");
			assert.equal(await attribute("data-m"), "2", "a theme change keeps the learner's state too");
			assert.deepEqual(errors, []);
		} finally {
			await browser.close();
		}
	});
});
