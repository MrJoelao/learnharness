/** Defects the host's own checks measure in finished widgets. checks.ts <files…> */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import puppeteer from "puppeteer-core";
import { runDemoOnPage } from "../../../src/agent/subagents/headless.ts";
import { EXERCISE } from "../../../src/agent/subagents/widget-exercise.ts";

const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/chromium", headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 720, height: 600 } });
const page = await browser.newPage();
for (const file of process.argv.slice(2)) {
	const started = performance.now();
	const result = await runDemoOnPage(page, readFileSync(file, "utf8"), { widget: true, settleMs: 100, probe: EXERCISE });
	console.log(JSON.stringify({ name: basename(file, ".html"), ms: Math.round(performance.now() - started), ok: result.ok, errors: [...result.pageErrors, ...result.consoleErrors], defects: result.probeResult }));
}
await browser.close();
