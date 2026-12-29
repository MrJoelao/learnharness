import assert from "node:assert/strict";
import { mkdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { Page } from "puppeteer-core";
import { activateUntilVisible, MOD_KEY, pressMod, scaled, settle, withEvidence, type E2EContext } from "./harness.ts";
import { startDemoSuite } from "./shared-demo.ts";

const reader = "[data-document-pane]:not([hidden])";
const lesson = "[data-session-id]";

async function openFile(page: Page, path: string, keyboard = false) {
	const trigger = '[data-testid="new-menu-trigger"]';
	const option = '[data-testid="open-local-file"]';
	await activateUntilVisible(page, option, async () => {
		const button = await page.waitForSelector(trigger, { visible: true });
		if (!button || await button.evaluate((element) => element.getAttribute("aria-expanded") === "true")) return;
		if (keyboard) {
			await button.focus();
			await page.keyboard.press("Enter");
		} else {
			await button.click();
		}
	});
	const choosing = page.waitForFileChooser();
	if (keyboard) {
		await page.keyboard.press("End");
		await page.keyboard.press("Enter");
	} else {
		await page.click(option);
	}
	await (await choosing).accept([path]);
	await page.waitForSelector(`${reader} h1`, { visible: true });
}

async function find(page: Page, query: string) {
	const input = `${reader} input[aria-label="Find in document"]`;
	await page.waitForSelector(input, { visible: true });
	await pressMod(page, "f");
	await page.waitForFunction((selector) => document.activeElement?.matches(selector), {}, input);
	await page.keyboard.type(query);
	await page.waitForFunction((scope) => document.querySelector(`${scope} output`)?.textContent === "1 / 2", {}, reader);
}

describe("local document tabs", { timeout: scaled(360_000) }, () => {
	let ctx: E2EContext;
	before(async () => { ctx = await startDemoSuite(); }, { timeout: scaled(300_000) });
	after(async () => { await ctx?.stop(); });

	it("searches and copies PDF text and keeps the selected page and zoom across a lesson switch", async () => {
		const file = join(ctx.scratch, "Field guide.pdf");
		const fixture = await (ctx.browserContext ?? ctx.browser.defaultBrowserContext()).newPage();
		try {
			await fixture.setContent(`<style>article { break-after: page } @page { margin: 60px }</style>
				<article><h1>Field guide</h1><p>Chlorophyll captures sunlight.</p></article>
				<article><h1>Light reactions</h1><p>Chlorophyll converts light into chemical energy.</p></article>
				<div style="height:100px;background:#d3e2ca"></div>`);
			await fixture.pdf({ path: file, printBackground: true });
		} finally {
			await fixture.close();
		}
		await withEvidence(ctx, "local PDF search, selection, and tab state", async (page) => {
			await page.browserContext().overridePermissions(new URL(ctx.baseUrl).origin, ["clipboard-read", "clipboard-write", "clipboard-sanitized-write"]);
			await page.goto(ctx.baseUrl);
			await settle(page, scaled(30_000));
			await page.waitForSelector(lesson, { visible: true });
			await page.click(lesson);
			await page.waitForSelector("[data-session-surface]", { visible: true });
			await openFile(page, file, true);
			await find(page, "chlorophyll");
			await page.click(`${reader} [aria-label="Next match"]`);
			await page.waitForFunction((scope) => document.querySelector(`${scope} .textLayer`)?.textContent?.includes("Light reactions"), {}, reader);
			const points = await page.$eval(`${reader} .textLayer`, (layer) => {
				const span = Array.from(layer.querySelectorAll("span")).find((item) => item.textContent?.startsWith("Chlorophyll"));
				if (!span?.firstChild) throw new Error("Selectable PDF text is missing");
				const range = document.createRange();
				range.setStart(span.firstChild, 0);
				range.setEnd(span.firstChild, "Chlorophyll".length);
				const box = range.getBoundingClientRect();
				return { left: box.left, right: box.right, y: (box.top + box.bottom) / 2 };
			});
			await page.mouse.move(points.left + 1, points.y);
			await page.mouse.down();
			await page.mouse.move(points.right - 1, points.y, { steps: 10 });
			await page.mouse.up();
			assert.equal(await page.evaluate(() => getSelection()?.toString()), "Chlorophyll");
			if (process.platform === "darwin") {
				// Chromium headless has no native key binding translator on macOS.
				await page.keyboard.down(MOD_KEY);
				await page.keyboard.press("c", { commands: ["Copy"] });
				await page.keyboard.up(MOD_KEY);
			} else {
				await pressMod(page, "c");
			}
			await page.waitForFunction(async () => await navigator.clipboard.readText() === "Chlorophyll");
			await page.click(`${reader} [aria-label="Zoom in"]`);
			const scroller = `${reader} [aria-label="PDF page"]`;
			await page.waitForSelector(`${reader} .textLayer span`, { visible: true });
			await page.$eval(scroller, (element) => { element.scrollTop = 100; });
			await page.click(`${reader} [aria-label="Zoom in"]`);
			await page.waitForFunction((selector) => (document.querySelector(selector)?.scrollTop ?? 0) >= 110, {}, scroller);
			await page.click(lesson);
			await page.waitForSelector(reader, { hidden: true });
			await page.click('[data-document-row] button[title="Field guide.pdf"]');
			assert.equal(await page.$eval(`${reader} [aria-label="Go to page"]`, (input) => (input instanceof HTMLInputElement ? input.value : "")), "2");
			await page.waitForSelector(`${reader} [aria-label^="Zoom 150%"]`);

			await page.click(`${reader} [aria-label="Next page"]`);
			await page.waitForFunction(() => document.body.innerText.includes("This page has no selectable text"));
			await page.click('[aria-label="Close Field guide.pdf"]');
			await page.waitForSelector("[data-document-row]", { hidden: true });
			await page.waitForSelector("[data-session-surface]", { visible: true });
		});
	});

	it("retains Markdown source mode, finds LaTeX and plain text, and recovers from an unreadable file", async () => {
		const markdown = join(ctx.scratch, "Notes.markdown");
		const tex = join(ctx.scratch, "Notes.tex");
		const plain = join(ctx.scratch, "Notes.txt");
		const broken = join(ctx.scratch, "Damaged.pdf");
		await Promise.all([
			writeFile(markdown, "# Observations\n\n| Sample | Count |\n| --- | --- |\n| A | 12 |\n\n$N/t$\n\n<details><summary>Method</summary>Count twice</details>"),
			writeFile(tex, "\\section{Light}\n\\section{Results}\n"),
			writeFile(plain, "The light changes. The light returns."),
			writeFile(broken, "Unreadable PDF"),
		]);
		await withEvidence(ctx, "local Markdown, TeX, and text reading", async (page) => {
			await page.goto(ctx.baseUrl);
			await settle(page, scaled(30_000));
			await page.waitForSelector('[data-testid="new-menu-trigger"]', { visible: true });
			await openFile(page, markdown);
			await page.waitForSelector(`${reader} article table`, { visible: true });
			await page.waitForSelector(`${reader} article .katex`, { visible: true });
			await page.click("::-p-aria(Source)");
			await page.waitForSelector(`${reader} [aria-label="Document text"] pre`, { visible: true });
			assert.match(await page.$eval(`${reader} pre`, (pre) => pre.textContent ?? ""), /<summary>Method<\/summary>/);
			await openFile(page, tex);
			await find(page, "\\section");
			await page.click(`${reader} [aria-label="Next match"]`);
			await page.waitForFunction((scope) => document.querySelector(`${scope} output`)?.textContent === "2 / 2", {}, reader);
			await openFile(page, plain);
			await find(page, "light");
			await openFile(page, broken);
			await page.waitForFunction(() => document.body.innerText.includes("Could not read the PDF"));
			await page.click("::-p-aria(Close tab)");
			await page.waitForFunction((scope) => document.querySelector(`${scope} h1`)?.textContent === "Notes.txt", {}, reader);
			await page.click('[data-document-row] button[title="Notes.markdown"]');
			await page.waitForSelector(`${reader} [aria-label="Document text"] pre`, { visible: true });
			await pressMod(page, "g");
			await page.waitForSelector(reader, { hidden: true });
		});
	});

	it("keeps browser selections with the same name and metadata in distinct tabs", async () => {
		const folder = join(ctx.scratch, "other");
		await mkdir(folder, { recursive: true });
		const files = [join(ctx.scratch, "Duplicate.txt"), join(folder, "Duplicate.txt")];
		const date = new Date("2025-01-01T12:00:00Z");
		await Promise.all(files.map(async (file, index) => {
			await writeFile(file, index === 0 ? "alpha" : "bravo");
			await utimes(file, date, date);
		}));
		await withEvidence(ctx, "browser file identity", async (page) => {
			await page.goto(ctx.baseUrl);
			await settle(page, scaled(30_000));
			for (const [index, file] of files.entries()) {
				await openFile(page, file);
				await page.waitForFunction((scope, content) => document.querySelector(`${scope} pre`)?.textContent === content, {}, reader, index === 0 ? "alpha" : "bravo");
			}
			assert.equal((await page.$$('[data-document-row] button[title="Duplicate.txt"]')).length, 2);
		});
	});
});
