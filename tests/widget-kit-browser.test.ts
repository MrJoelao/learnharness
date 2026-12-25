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
import { resolveChromeExecutablePath, runDemoOnPage } from "../src/agent/subagents/headless.ts";
import { EXERCISE } from "../src/agent/subagents/widget-exercise.ts";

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
import { WidgetCard } from "@/components/widgets/widget-card";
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
			const drawing = await (await first.$("svg"))?.boundingBox();
			assert.ok(drawing);
			await page.mouse.move(drawing.x + drawing.width / 2, drawing.y + drawing.height / 2);
			await page.mouse.down();
			await show(CORRECTED);
			await new Promise((resolve) => setTimeout(resolve, 2_000));
			assert.equal(await frame() === first, true, "a widget in the learner's hands is not replaced");
			await page.mouse.up();
			await new Promise((resolve) => setTimeout(resolve, 2_000));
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

	it("reports its answer to the host and becomes read-only when locked", { timeout: 60_000 }, async () => {
		const executablePath = resolveChromeExecutablePath();
		if (!executablePath) return;
		const browser = await puppeteer.launch({ executablePath, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
		try {
			const page = await browser.newPage();
			await page.setContent(composeWidgetDocument(`<svg viewBox="0 0 640 100"><g id="scene"></g></svg>
<button name="pick">Pick</button>
<script>
state({ n: 0 });
render(S => { put("#scene", "c", "circle", { cx: 50, cy: 50, r: 10 }); answer(S.n ? [S.n] : null, "n = " + S.n); });
on("pick", () => set({ n: S.n + 1 }));
</script>`, { ...SPEC, answerFormat: "array with n" }));
			await page.evaluate(() => {
				const seen: unknown[] = [];
				(window as unknown as { seen: unknown[] }).seen = seen;
				window.addEventListener("message", (event) => { if (event.data?.type === "widget-answer") seen.push(event.data); });
			});
			const seen = () => page.evaluate(() => (window as unknown as { seen: unknown[] }).seen);
			const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

			// Nothing counts as an answer before the learner has touched the widget: a first render reports nothing.
			await page.evaluate(() => (window as unknown as { answer: (v: unknown, s: string) => void }).answer(["x"], "X"));
			await settle();
			assert.deepEqual(await seen(), []);
			await page.keyboard.press("Tab");
			await page.evaluate(() => (window as unknown as { answer: (v: unknown, s: string) => void }).answer(["x"], "X"));
			await settle();
			assert.deepEqual(await seen(), [], "moving focus is not an interaction");
			await page.click("button[name=pick]");
			await settle();
			assert.deepEqual(await seen(), [{ type: "widget-answer", value: [1], summary: "n = 1" }]);

			await page.evaluate(() => (window as unknown as { answer: (v: unknown, s: string) => void }).answer(["x"], "X"));
			await settle();
			assert.deepEqual((await seen() as unknown[]).at(-1), { type: "widget-answer", value: ["x"], summary: "X" });

			// Only plain JSON is a reportable answer: anything else means "not ready", never a coerced value.
			await page.evaluate(() => {
				const w = window as unknown as { answer: (v: unknown, s: string) => void };
				w.answer([, , "c"], "sparse");
				w.answer({ a: undefined }, "undef");
				w.answer(Number.NaN, "nan");
				w.answer(() => 1, "fn");
			});
			await settle();
			assert.deepEqual((await seen() as unknown[]).slice(2), [
				{ type: "widget-answer", value: null, summary: "" },
				{ type: "widget-answer", value: null, summary: "" },
				{ type: "widget-answer", value: null, summary: "" },
				{ type: "widget-answer", value: null, summary: "" },
			]);

			await page.evaluate(() => (window as unknown as { answer: (v: unknown, s: string) => void }).answer(["y"], "y".repeat(500)));
			await settle();
			const long = (await seen() as { summary: string }[]).at(-1)!.summary;
			assert.equal(long.length, 300);
			assert.ok(long.endsWith("\u2026"));

			await page.evaluate(() => window.postMessage({ type: "widget-lock" }, "*"));
			await settle();
			const locked = await page.evaluate(() => ({
				flag: (window as unknown as { S: { locked: boolean } }).S.locked,
				pointer: getComputedStyle(document.body).pointerEvents,
				inert: document.body.inert,
			}));
			assert.deepEqual(locked, { flag: true, pointer: "none", inert: true });
			await page.evaluate(() => (window as unknown as { answer: (v: unknown, s: string) => void }).answer(["y"], "Y"));
			await settle();
			assert.equal((await seen() as unknown[]).length, 7, "a locked widget reports nothing more");
		} finally {
			await browser.close();
		}
	});

	it("hands the submitted value to the restore handler, before or after it registers, and locks regardless", { timeout: 60_000 }, async () => {
		const executablePath = resolveChromeExecutablePath();
		if (!executablePath) return;
		const browser = await puppeteer.launch({ executablePath, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
		try {
			const settle = () => new Promise((resolve) => setTimeout(resolve, 200));
			const run = async (script: string, register: string) => {
				const page = await browser.newPage();
				await page.setContent(composeWidgetDocument(`<div id="v"></div><script>state({ n: 0 }); window.got = []; ${script}</script>`, { ...SPEC, answerFormat: "number" }));
				const lock = () => page.evaluate(() => window.postMessage({ type: "widget-lock", value: [3, 1] }, "*"));
				return { page, lock, register: () => page.evaluate(register) };
			};
			const read = (page: Awaited<ReturnType<typeof browser.newPage>>) => page.evaluate(() => ({
				got: (window as unknown as { got: unknown[] }).got,
				locked: (window as unknown as { S: { locked: boolean } }).S.locked,
				inert: document.body.inert,
			}));

			const before = await run(`onRestoreAnswer(v => got.push(v));`, "");
			await before.lock(); await settle();
			assert.deepEqual(await read(before.page), { got: [[3, 1]], locked: true, inert: true });

			const after = await run("", `onRestoreAnswer(v => got.push(v))`);
			await after.lock(); await settle();
			assert.deepEqual(await read(after.page), { got: [], locked: true, inert: true });
			await after.register(); await settle();
			assert.deepEqual((await read(after.page)).got, [[3, 1]]);

			const none = await run("", "");
			await none.lock(); await settle();
			assert.deepEqual(await read(none.page), { got: [], locked: true, inert: true });

			const throws = await run(`onRestoreAnswer(() => { throw new Error("boom"); });`, "");
			await throws.lock(); await settle();
			assert.deepEqual(await read(throws.page), { got: [], locked: true, inert: true });

			const open = await run(`onRestoreAnswer(v => got.push(v));`, "");
			await open.page.evaluate(() => window.postMessage({ type: "widget-restore-answer", value: [2, 5] }, "*")); await settle();
			assert.deepEqual(await read(open.page), { got: [[2, 5]], locked: false, inert: false });
			await open.lock(); await settle();
			assert.deepEqual((await read(open.page)).locked, true);

			// A restored answer is the learner's own: the widget reports it as ready without a new interaction.
			const reopened = await run(`onRestoreAnswer(v => { got.push(v); answer(v, "restored"); });`, "");
			await reopened.page.evaluate(() => {
				const answers: unknown[] = [];
				(window as unknown as { answers: unknown[] }).answers = answers;
				window.addEventListener("message", (event) => { if (event.data?.type === "widget-answer") answers.push(event.data); });
			});
			await reopened.page.evaluate(() => window.postMessage({ type: "widget-restore-answer", value: [4] }, "*")); await settle();
			assert.deepEqual(await reopened.page.evaluate(() => (window as unknown as { answers: unknown[] }).answers), [{ type: "widget-answer", value: [4], summary: "restored" }]);

			const plain = await run(`onRestoreAnswer(v => got.push(v));`, "");
			await plain.page.evaluate(() => window.postMessage({ type: "widget-lock" }, "*")); await settle();
			assert.deepEqual(await read(plain.page), { got: [], locked: true, inert: true });
		} finally {
			await browser.close();
		}
	});

	it("measures what nobody could read or use, and nothing in a sound widget", { timeout: 60_000 }, async () => {
		const executablePath = resolveChromeExecutablePath();
		if (!executablePath) return;
		const browser = await puppeteer.launch({ executablePath, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
		try {
			const page = await browser.newPage();
			const exercise = (fragment: string) => runDemoOnPage(page, composeWidgetDocument(fragment, SPEC), { widget: true, settleMs: 0, probe: EXERCISE });
			const sound = await exercise(GROWN + `<script>
render(S => { put("#scene", "knob", "circle", { cx: 300, cy: 150 - S.m * 10, r: 12, class: "knob", fill: "var(--accent)" });
	put("#scene", "on-knob", "text", { x: 300, y: 155 - S.m * 10, "text-anchor": "middle", fill: "var(--bg)", "pointer-events": "none" }, "k"); });
drag(".knob", p => set({ m: Math.max(0, Math.min(2, (150 - p.y) / 10)) }));
</script>`);
			assert.deepEqual([sound.ok, sound.probeResult], [true, []]);

			const faulty = await exercise(`<svg viewBox="0 0 640 300"><g id="scene"></g></svg>
<label>Idle <input type="range" name="idle" min="0" max="2" value="1"></label>
<script>
state({ x: 200 });
render(S => {
	put("#scene", "box", "rect", { x: 10, y: 10, width: 80, height: 40, fill: "var(--surface)" });
	put("#scene", "dark", "text", { x: 30, y: 35, fill: "var(--bg)" }, "dark");
	put("#scene", "under", "text", { x: 130, y: 35 }, "under");
	put("#scene", "lid", "rect", { x: 110, y: 10, width: 80, height: 40, fill: "var(--accent)" });
	put("#scene", "one", "text", { x: 300, y: 40, transform: "rotate(0)" }, "first");
	put("#scene", "two", "text", { x: 302, y: 42, transform: "rotate(0)" }, "second");
	put("#scene", "grip", "path", { d: "M" + S.x + " 200h20v20h-20z", class: "grip" });
	put("#scene", "stuck", "circle", { cx: 400, cy: 200, r: 10, class: "stuck" });
});
drag(".grip", p => set({ x: p.missing * 2 }));
drag(".stuck", () => {});
</script>`);
			const defects = Array.isArray(faulty.probeResult) ? faulty.probeResult.join("\n") : "";
			for (const expected of [/"dark" is nearly invisible/, /"under" is hidden/, /"first" and "second" are drawn on top/, /"grip" fails: .*NaN/, /"stuck" changes nothing/, /slider "idle" changes nothing/]) assert.match(defects, expected);
			assert.equal(faulty.ok, true, "a defect is not a fault");
		} finally {
			await browser.close();
		}
	});

	it("renders and updates safe two-way tables with table()", { timeout: 60_000 }, async () => {
		const executablePath = resolveChromeExecutablePath();
		if (!executablePath) return;
		const browser = await puppeteer.launch({ executablePath, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
		try {
			const page = await browser.newPage();
			await page.setContent(composeWidgetDocument(`<div id="out"></div><button name="bump">Bump</button><script>
state({ n: 10 });
render(S => {
	table("#out", ["", "Yes", "No"], [["A", S.n, "<img src=x onerror=window.__xss=1>"], ["B", 0.256, 3]], { caption: "Counts", rowHeaders: true });
});
on("bump", () => set({ n: S.n + 5 }));
</script>`, { title: "Table", description: "Two-way counts" }));
			const read = () => page.evaluate(() => {
				const t = document.querySelector("#out table.kit-table");
				return {
					tables: document.querySelectorAll("#out table").length,
					caption: t?.querySelector("caption")?.textContent,
					cols: [...(t?.querySelectorAll("thead th") ?? [])].map((el) => [el.textContent, el.getAttribute("scope")]),
					rows: [...(t?.querySelectorAll("tbody tr") ?? [])].map((tr) => [...tr.children].map((el) => [el.localName, el.className, el.textContent])),
					xss: Boolean((window as unknown as { __xss?: unknown }).__xss),
					imgs: document.querySelectorAll("#out img").length,
				};
			});
			const first = await read();
			assert.equal(first.tables, 1);
			assert.equal(first.caption, "Counts");
			assert.deepEqual(first.cols, [["", "col"], ["Yes", "col"], ["No", "col"]]);
			assert.deepEqual(first.rows, [
				[["th", "", "A"], ["td", "num", "10"], ["td", "", "<img src=x onerror=window.__xss=1>"]],
				[["th", "", "B"], ["td", "num", "0.26"], ["td", "num", "3"]],
			]);
			assert.equal(first.xss, false);
			assert.equal(first.imgs, 0);

			await page.click("button[name=bump]");
			await new Promise((resolve) => setTimeout(resolve, 100));
			const second = await read();
			assert.equal(second.tables, 1);
			assert.equal(second.rows[0]?.[1]?.[2], "15");
		} finally {
			await browser.close();
		}
	});
});
