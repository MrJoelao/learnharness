#!/usr/bin/env node
// Headless check of a running LearnHarness instance.
//
//   node .claude/skills/run/scripts/check.mjs --url http://localhost:3105 \
//     --out "$SCRATCH/shots" [--steps steps.mjs] [--width 1440 --height 900] / /settings
//
// For each route: load it, wait for network idle, run the optional steps
// module (`export default async (page, route) => {}`), screenshot to --out,
// and record console errors, uncaught page errors, failed requests and
// HTTP >= 400 responses. Prints a JSON report; exits 1 if anything was recorded.
// Known keyless-instance noise (KNOWN_NOISE) is reported under `ignored`;
// add more with --ignore REGEX (matched against the URL / message).
// Chrome: CHROME_PATH, else common install paths.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import puppeteer from "puppeteer-core";

const CHROME_CANDIDATES = [
	process.env.CHROME_PATH,
	"/usr/bin/google-chrome",
	"/usr/bin/google-chrome-stable",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	"/Applications/Chromium.app/Contents/MacOS/Chromium",
	"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];

// Expected on a scratch instance with no keys: no favicon route, and dictation
// token minting answers 503 without DEEPGRAM_API_KEY.
const KNOWN_NOISE = [/\/favicon\.ico$/, /\/api\/stt\/token$/];

function parseArgs(argv) {
	const opts = { url: null, out: null, steps: null, ignore: [...KNOWN_NOISE], width: 1440, height: 900, routes: [] };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--url") opts.url = argv[++i];
		else if (a === "--out") opts.out = argv[++i];
		else if (a === "--steps") opts.steps = argv[++i];
		else if (a === "--ignore") opts.ignore.push(new RegExp(argv[++i]));
		else if (a === "--width") opts.width = Number(argv[++i]);
		else if (a === "--height") opts.height = Number(argv[++i]);
		else if (a.startsWith("--")) throw new Error(`unknown flag ${a}`);
		else opts.routes.push(a);
	}
	if (!opts.url || !opts.out) throw new Error("--url and --out are required");
	if (opts.routes.length === 0) opts.routes.push("/");
	return opts;
}

const opts = parseArgs(process.argv.slice(2));
const executablePath = CHROME_CANDIDATES.find((p) => p && fs.existsSync(p));
if (!executablePath) {
	console.error("No Chrome/Chromium found; set CHROME_PATH.");
	process.exit(2);
}
fs.mkdirSync(opts.out, { recursive: true });
const steps = opts.steps ? (await import(pathToFileURL(path.resolve(opts.steps)).href)).default : null;

const browser = await puppeteer.launch({
	executablePath,
	headless: true,
	args: ["--no-first-run", "--no-default-browser-check"],
});
const report = [];
let failed = false;
try {
	for (const route of opts.routes) {
		const page = await browser.newPage();
		await page.setViewport({ width: opts.width, height: opts.height });
		const r = { route, status: null, finalUrl: null, consoleErrors: [], pageErrors: [], failedRequests: [], badResponses: [], ignored: [], screenshot: null };
		const noise = (...texts) => texts.some((t) => t && opts.ignore.some((re) => re.test(t)));
		const record = (list, entry, ...match) => (noise(entry, ...match) ? r.ignored : list).push(entry);
		page.on("console", (m) => {
			if (m.type() === "error") record(r.consoleErrors, m.text(), m.location()?.url);
		});
		page.on("pageerror", (e) => record(r.pageErrors, String(e?.message ?? e)));
		page.on("requestfailed", (q) => {
			const reason = q.failure()?.errorText ?? "failed";
			// Navigations and streams cancelled by the next page load are noise.
			if (reason !== "net::ERR_ABORTED") record(r.failedRequests, `${reason} ${q.url()}`, q.url());
		});
		page.on("response", (s) => {
			if (s.status() >= 400) record(r.badResponses, `${s.status()} ${s.url()}`, s.url());
		});
		try {
			const res = await page.goto(new URL(route, opts.url).href, { waitUntil: "networkidle2", timeout: 120_000 });
			r.status = res?.status() ?? null;
			if (steps) await steps(page, route);
		} catch (e) {
			r.pageErrors.push(`check: ${e?.message ?? e}`);
		}
		r.finalUrl = page.url();
		const name = route.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "home";
		r.screenshot = path.join(opts.out, `${name}.png`);
		await page.screenshot({ path: r.screenshot, fullPage: true }).catch((e) => r.pageErrors.push(`screenshot: ${e.message}`));
		if (r.consoleErrors.length || r.pageErrors.length || r.failedRequests.length || r.badResponses.length) failed = true;
		report.push(r);
		await page.close();
	}
} finally {
	await browser.close();
}
console.log(JSON.stringify(report, null, 2));
process.exit(failed ? 1 : 0);
