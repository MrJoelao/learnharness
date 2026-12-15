/** Exercise finished widgets the same way whatever built them, and screenshot them. judge.ts <outDir> <files…> */
import { mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import puppeteer, { type Page } from "puppeteer-core";
import { withWidgetContentPolicy } from "../../../src/core/widgets.ts";

const [out, ...files] = process.argv.slice(2) as [string, ...string[]];
mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/chromium", headless: true, args: ["--no-sandbox", "--disable-gpu"] });

/** What the learner sees, as a string: markup plus canvas pixels. */
const snapshot = (page: Page) => page.evaluate(() => {
	const copy = document.body.cloneNode(true) as HTMLElement;
	for (const script of copy.querySelectorAll("script")) script.replaceWith("");
	return copy.innerHTML + [...document.querySelectorAll("canvas")].map((canvas) => canvas.toDataURL()).join();
});

for (const file of files) {
	const page = await browser.newPage();
	await page.setViewport({ width: 720, height: 600 });
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error instanceof Error ? error.message : String(error)));
	page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
	const html = readFileSync(file, "utf8").replace("</head>", "<style>html{background:#16161a}</style></head>");
	await page.setContent(withWidgetContentPolicy(html), { waitUntil: "load" });
	await wait(600);
	const name = basename(file, ".html");
	const shot = async (stage: string) => {
		const height = await page.evaluate(() => Math.min(1200, Math.ceil(document.body.scrollHeight) + 10));
		await page.setViewport({ width: 720, height: Math.max(height, 100) });
		await page.screenshot({ path: join(out, `${name}.${stage}.png`) as `${string}.png` });
	};
	await shot("0");
	const dead: string[] = [];
	const ranges = await page.$$("input[type=range]");
	for (const [index, range] of ranges.entries()) {
		for (const edge of ["min", "max"] as const) {
			const before = await snapshot(page);
			await range.evaluate((element, side) => {
				const input = element as HTMLInputElement;
				input.value = input[side];
				input.dispatchEvent(new Event("input", { bubbles: true }));
				input.dispatchEvent(new Event("change", { bubbles: true }));
			}, edge);
			await wait(80);
			if (await snapshot(page) === before) dead.push(`range${index}:${edge}`);
		}
	}
	await shot("ranges");
	const count = (await page.$$("button")).length;
	for (let index = 0; index < count; index++) {
		const before = await snapshot(page);
		const label = await page.evaluate((at) => {
			const button = document.querySelectorAll("button")[at];
			if (!button || button.disabled) return null;
			button.click();
			return button.name || button.textContent || button.ariaLabel || "?";
		}, index);
		await wait(250);
		if (label && await snapshot(page) === before) dead.push(`button:${label.trim()}`);
	}
	await wait(500);
	await shot("end");
	const checks = await page.evaluate(() => ({
		nan: /NaN|undefined|Infinity/.test(document.body.innerText + [...document.querySelectorAll("svg *")].map((element) => [...element.attributes].map((attribute) => attribute.value).join()).join()),
		overflow: document.documentElement.scrollWidth > innerWidth + 2,
		controls: document.querySelectorAll("button,input,select").length,
	}));
	console.log(JSON.stringify({ name, errors, dead, ...checks }));
	await page.close();
}
await browser.close();
