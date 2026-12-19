#!/usr/bin/env node
// Headless check of a running LearnHarness instance.
//
//   npm run ui:check -- --url http://localhost:3105 \
//     [--out DIR] [--steps steps.mjs] [--width 1440 --height 900] [--allow-unregistered] / /settings
//
// --url must be loopback and the port of the QA instance recorded by the lifecycle lock
// (scripts/ui/instance.mjs); --allow-unregistered skips only the lock check.
// --out defaults to artifacts/ui/<timestamp>-<shortid>/ (git-ignored).
//
// For each route: load it, wait for network idle, run the optional steps
// module (`export default async (page, route) => {}`), screenshot to --out,
// and record console errors, uncaught page errors, failed requests, HTTP >= 400
// responses and in-app error states ("Plugin Error" rendered in the page body,
// naming the plugin and mode). Prints a JSON report; exits 1 if anything was recorded.
// Known keyless-instance noise (KNOWN_NOISE) is reported under `ignored`;
// add more with --ignore REGEX (matched against the URL / message).
// Chrome: CHROME_PATH, else common install paths.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import puppeteer from "puppeteer-core";
import { randomBytes } from "node:crypto";
import { findChrome } from "../isolated-env.mjs";
import { needsNoSandbox } from "./chrome.mjs";
import { buildEvidence, scratchName, writeEvidence } from "./evidence.mjs";
import { ROOT, lockPath, readLock } from "./instance.mjs";
import { readScenarioRecord } from "./scenario-registry.mjs";
import { assertAllowedTarget, resolveRoute } from "./target-guard.mjs";

// Expected on a scratch instance with no keys: no favicon route, and dictation
// token minting answers 503 without DEEPGRAM_API_KEY.
export const KNOWN_NOISE = [/\/favicon\.ico$/, /\/api\/stt\/token$/];

// In-app errors never reach the console. A study mode whose plugin failed shows this text on its card.
export const IN_APP_ERROR_TEXT = "Plugin Error";

// Runs in the page. Returns one hit per text node containing `text` in the body, naming the nearest
// plugin (data-plugin-id / data-mode-id) and test id, so the report says which plugin shows it.
export function findInAppErrors(text) {
	const hits = [];
	const walker = globalThis.document.createTreeWalker(globalThis.document.body, globalThis.NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const parent = node.parentElement;
		if (!parent || parent.closest("script, style, noscript, template") || !node.nodeValue.includes(text)) continue;
		const owner = parent.closest("[data-plugin-id]");
		hits.push({
			pluginId: owner?.dataset.pluginId ?? null,
			modeId: owner?.dataset.modeId ?? null,
			testId: parent.closest("[data-testid]")?.dataset.testid ?? null,
		});
	}
	return hits;
}

export function describeInAppError(hit, route) {
	const where = hit.pluginId ? `plugin "${hit.pluginId}"${hit.modeId ? ` mode "${hit.modeId}"` : ""}` : `route ${route}`;
	return `${IN_APP_ERROR_TEXT} shown by ${where}${hit.testId ? ` (testid ${hit.testId})` : ""}`;
}

/**
 * Attach console / page error / failed request / HTTP >= 400 / off-origin navigation collectors to `page`, filling the
 * lists of `r` (consoleErrors, pageErrors, failedRequests, badResponses, ignored). Returns `record` for adding more entries.
 * @param {import("puppeteer-core").Page} page
 * @param {{ consoleErrors: string[], pageErrors: string[], failedRequests: string[], badResponses: string[], ignored: string[] }} r
 * @param {{ ignore: RegExp[], origin: string }} options
 */
export function collectPageIssues(page, r, { ignore, origin }) {
	const noise = (...texts) => texts.some((t) => t && ignore.some((re) => re.test(t)));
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
	page.on("framenavigated", (f) => {
		if (f === page.mainFrame() && new URL(f.url()).origin !== origin) r.pageErrors.push(`check: navigated to ${f.url()} (leaves ${origin})`);
	});
	return { record };
}

function parseArgs(argv) {
	const opts = { url: null, out: null, steps: null, ignore: [...KNOWN_NOISE], width: 1440, height: 900, routes: [], allowUnregistered: false };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--url") opts.url = argv[++i];
		else if (a === "--out") opts.out = argv[++i];
		else if (a === "--steps") opts.steps = argv[++i];
		else if (a === "--ignore") opts.ignore.push(new RegExp(argv[++i]));
		else if (a === "--width") opts.width = Number(argv[++i]);
		else if (a === "--allow-unregistered") opts.allowUnregistered = true;
		else if (a === "--height") opts.height = Number(argv[++i]);
		else if (a.startsWith("--")) throw new Error(`unknown flag ${a}`);
		else opts.routes.push(a);
	}
	if (!opts.url) throw new Error("--url is required");
	opts.out ??= path.join(ROOT, "artifacts", "ui", `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`);
	if (opts.routes.length === 0) opts.routes.push("/");
	return opts;
}

/** One standard evidence.json per route, in <out>/<route-name>/ (the screenshot stays at <out>/<route-name>.png). */
function writeRouteEvidence(r, opts, startedAt, name) {
	const dir = path.join(opts.out, name);
	const url = new URL(opts.url);
	const lock = readLock(lockPath());
	const registered = lock && !lock.corrupt && String(lock.port) === url.port;
	const scenario = registered ? readScenarioRecord(lock.scratch) : null;
	const clean = !(r.consoleErrors.length || r.pageErrors.length || r.failedRequests.length || r.badResponses.length || r.inAppErrors.length);
	writeEvidence(
		dir,
		buildEvidence({
			kind: "ui-check",
			name: `ui:check ${r.route}`,
			status: clean ? "passed" : "failed",
			startedAt,
			scenario: scenario && { name: scenario.name, testProvider: scenario.testProvider },
			viewport: { width: opts.width, height: opts.height },
			lifecycle: { state: registered ? lock.state : "unregistered", port: url.port ? Number(url.port) : null, scratchName: registered ? scratchName(lock.scratch) : "" },
			files: { screenshots: r.screenshot ? [path.relative(dir, r.screenshot)] : [] },
			console: r.consoleErrors,
			httpErrors: [...r.badResponses, ...r.failedRequests],
			jsErrors: r.pageErrors,
			inAppErrors: r.inAppErrors,
			notes: [`route: ${r.route}`, `status: ${r.status}`, `finalUrl: ${r.finalUrl}`, ...r.ignored.map((i) => `ignored: ${i}`)],
		}),
	);
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	let executablePath;
	try {
		assertAllowedTarget(opts.url, { allowUnregistered: opts.allowUnregistered });
		for (const route of opts.routes) resolveRoute(route, opts.url);
		executablePath = findChrome();
	} catch (e) {
		console.error(`error: ${e.message}`);
		process.exit(2);
	}
	fs.mkdirSync(opts.out, { recursive: true });
	const steps = opts.steps ? (await import(pathToFileURL(path.resolve(opts.steps)).href)).default : null;

	const browser = await puppeteer.launch({
		executablePath,
		headless: true,
		// Same as tests/e2e/harness.ts: unprivileged-userns-restricted Linux hosts cannot sandbox Chrome.
		args: ["--no-first-run", "--no-default-browser-check", ...(needsNoSandbox() ? ["--no-sandbox"] : [])],
	});
	const report = [];
	let failed = false;
	const startedAt = new Date().toISOString();
	try {
		for (const route of opts.routes) {
			const page = await browser.newPage();
			await page.setViewport({ width: opts.width, height: opts.height });
			const r = { route, status: null, finalUrl: null, consoleErrors: [], pageErrors: [], failedRequests: [], badResponses: [], inAppErrors: [], ignored: [], screenshot: null };
			const origin = new URL(opts.url).origin;
			const { record } = collectPageIssues(page, r, { ignore: opts.ignore, origin });
			const leftOrigin = () => new URL(page.url()).origin !== origin;
			try {
				const res = await page.goto(resolveRoute(route, opts.url).href, { waitUntil: "networkidle2", timeout: 120_000 });
				r.status = res?.status() ?? null;
				if (steps) await steps(page, route);
				if (leftOrigin()) r.pageErrors.push(`check: ended on ${page.url()} (leaves ${origin})`);
			} catch (e) {
				r.pageErrors.push(`check: ${e?.message ?? e}`);
			}
			r.finalUrl = page.url();
			try {
				for (const hit of await page.evaluate(findInAppErrors, IN_APP_ERROR_TEXT)) {
					const entry = describeInAppError(hit, route);
					record(r.inAppErrors, entry, hit.pluginId ?? "", hit.testId ?? "");
				}
			} catch (e) {
				r.pageErrors.push(`check: in-app error scan failed: ${e?.message ?? e}`);
			}
			const name = route.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "home";
			r.screenshot = path.join(opts.out, `${name}.png`);
			await page.screenshot({ path: r.screenshot, fullPage: true }).catch((e) => r.pageErrors.push(`screenshot: ${e.message}`));
			if (r.consoleErrors.length || r.pageErrors.length || r.failedRequests.length || r.badResponses.length || r.inAppErrors.length) failed = true;
			report.push(r);
			writeRouteEvidence(r, opts, startedAt, name);
			await page.close();
		}
	} finally {
		await browser.close();
	}
	console.error(`screenshots: ${opts.out}`);
	console.log(JSON.stringify(report, null, 2));
	process.exit(failed ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) await main();
