import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { type Browser, type BrowserContext, type Page } from "puppeteer-core";
import { findChrome } from "../../scripts/isolated-env.mjs";
import { needsNoSandbox } from "../../scripts/ui/chrome.mjs";
import { buildEvidence, scratchName, writeEvidence } from "../../scripts/ui/evidence.mjs";
import { readScenarioRecord } from "../../scripts/ui/scenario-registry.mjs";
import { copyServerEvidence, setupScenario, startInstance, stopInstance, writeFailureReport } from "../../scripts/ui/instance.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const rawScale = Number(process.env.LH_E2E_TIMEOUT_SCALE ?? 1);
/** Multiplier for every e2e timeout (`LH_E2E_TIMEOUT_SCALE`, default 1): slow CI runners set it above 1. */
export const TIMEOUT_SCALE = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1;

export const scaled = (ms: number): number => Math.round(ms * TIMEOUT_SCALE);

/** Puppeteer's default wait and navigation timeouts are 30 s; scale them like every other timeout. */
export async function openPage(browser: Browser | BrowserContext): Promise<Page> {
	const page = await browser.newPage();
	page.setDefaultTimeout(scaled(30_000));
	page.setDefaultNavigationTimeout(scaled(30_000));
	return page;
}
const CAPTURE_TIMEOUT_MS = scaled(10_000);

export type E2EContext = {
	baseUrl: string;
	scenario: string;
	dataDir: string;
	/** Scratch dir of the instance (server.log, scenario.json); deleted by `stop`. */
	scratch: string;
	chromePath: string;
	browser: Browser;
	browserContext?: BrowserContext;
	readOnlyExceptStudy?: boolean;
	stop: () => Promise<void>;
};

/** The platform modifier of the app's "Mod" shortcuts (the dispatcher accepts either; Meta is the native one on macOS). */
export const MOD_KEY = process.platform === "darwin" ? "Meta" : "Control";

/** Press `key` while holding the platform modifier (and optional extra modifiers). */
export async function pressMod(page: Page, key: string, extra: string[] = []): Promise<void> {
	const held = [MOD_KEY, ...extra];
	for (const k of held) await page.keyboard.down(k as never);
	await page.keyboard.press(key as never);
	for (const k of [...held].reverse()) await page.keyboard.up(k as never);
}

const WARM_UP_ROUTES = ["/chat/new", "/", "/activities"];
const WARM_UP_TIMEOUT_MS = scaled(180_000);
const WARM_UP_FETCH_TIMEOUT_MS = scaled(240_000);

// `next dev` compiles client chunks and API routes on first request; load each route once so tests run warm.
// networkidle2, not networkidle0: the app keeps the /api/events SSE stream open.
const ACTIVITIES_SWITCH = 'button[role="switch"][aria-label="Activities"]';

// concurrency 2 (networkidle2): the /api/events SSE stream (components/server-events.tsx) never closes, and after
// page.reload() Puppeteer still counts the pre-reload stream as in flight. With 0 it waits ~25s for the streams to drop.
export async function settle(page: Page, timeout: number): Promise<void> {
	await page.waitForNetworkIdle({ idleTime: 500, concurrency: 2, timeout });
}

/** Open the settings dialog (mod+,), select General and return the Activities switch. */
export async function openSettingsGeneral(page: Page, timeout: number) {
	await page.waitForSelector('[role="textbox"]', { timeout });
	await settle(page, timeout);
	const generalSelector = "::-p-xpath(.//button[normalize-space()='General'])";
	let general = null;
	for (let attempt = 0; attempt < 5 && !general; attempt++) {
		await page.keyboard.down("Control");
		await page.keyboard.press("Comma");
		await page.keyboard.up("Control");
		general = await page.waitForSelector(generalSelector, { timeout: scaled(5000) }).catch(() => null);
	}
	if (!general) throw new Error("settings dialog (mod+,) with a General tab did not open");
	await general.click();
	const toggle = await page.waitForSelector(ACTIVITIES_SWITCH, { timeout });
	await settle(page, timeout);
	return toggle;
}

async function warmUp(browser: Browser, baseUrl: string): Promise<void> {
	// PUT /api/settings/[section] is only reached by toggling a setting; compiled cold mid-test it stalls the page.
	// An empty body resets the section to defaults.
	const put = await fetch(`${baseUrl}/api/settings/general`, {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: "{}",
	});
	if (!put.ok) throw new Error(`warm-up PUT /api/settings/general failed: ${put.status} ${await put.text()}`);
	// /chat/[id] and its chat-only APIs (side-chats, jobs, stream) are not behind /chat/new; cold under CI load they
	// stalled the first chat test's reload past the UI timeout. Warm them through an existing chat when the scenario has one.
	const listed: { chats?: Array<{ id: string }> } = await (await fetch(`${baseUrl}/api/chats`)).json();
	const firstChat = listed.chats?.[0]?.id;
	if (firstChat) {
		// Plain GETs, not a browser load: the chat page keeps /api/events open, so a navigation can outlast any timeout
		// while Next compiles cold. Each response is only awaited, the compiled route is the point.
		for (const route of [`/chat/${firstChat}`, `/api/chats/${firstChat}`, `/api/chats/${firstChat}/side-chats`]) {
			const res = await fetch(`${baseUrl}${route}`, { signal: AbortSignal.timeout(WARM_UP_FETCH_TIMEOUT_MS) });
			await res.arrayBuffer();
		}
	}
	for (const route of WARM_UP_ROUTES) {
		const page = await openPage(browser);
		try {
			await page.goto(`${baseUrl}${route}`, { waitUntil: "networkidle2", timeout: WARM_UP_TIMEOUT_MS });
			// The settings dialog fetches /api/keys, /api/custom-provider, ... on first open; a cold compile there made
			// the settings test time out in settle() because those requests stayed pending past the 30s UI timeout.
			if (route === "/chat/new") await openSettingsGeneral(page, WARM_UP_TIMEOUT_MS);
		} finally {
			await page.close().catch(() => undefined);
		}
	}
}

const portOf = (baseUrl: string): number | null => Number(new URL(baseUrl).port) || null;

function scenarioRecord(scratch: string, fallback: string) {
	const record = readScenarioRecord(scratch);
	return { name: record?.name ?? fallback, testProvider: record?.testProvider ?? false };
}

export async function startContext(scenarioName = "empty", options: { testProviderScript?: string } = {}): Promise<E2EContext> {
	const chromePath = findChrome();
	const bootFailureDir = path.join(ROOT, "artifacts", "ui", "e2e", RUN_ID, `boot-failure-${scenarioName}`);
	const instance = await startInstance({
		scenario: scenarioName,
		testProviderScript: options.testProviderScript,
		onBootFailure: (scratch, error) => writeFailureReport({ scratch }, error, { kept: false, dir: bootFailureDir }),
	});
	const { scratch, url: baseUrl, pid } = instance;
	let browser: Browser | undefined;
	let stopped = false;

	const killSync = () => {
		const browserPid = browser?.process()?.pid;
		if (browserPid) {
			try {
				process.kill(browserPid, "SIGKILL");
			} catch {
				/* already gone */
			}
		}
		try {
			process.kill(-pid, "SIGKILL");
		} catch {
			/* already gone */
		}
	};
	const stop = async () => {
		if (stopped) return;
		stopped = true;
		process.off("exit", onExit);
		process.off("SIGINT", onSigint);
		process.off("SIGTERM", onSigterm);
		await browser?.close().catch(() => undefined);
		await stopInstance(scratch);
	};
	// A synchronous exit cannot await stopInstance: kill the server group and leave the scratch to the next start's sweeper.
	const onExit = () => {
		if (!stopped) killSync();
	};
	const onSignal = (code: number) => () => {
		void stop().finally(() => process.exit(code));
	};
	const onSigint = onSignal(130);
	const onSigterm = onSignal(143);
	process.once("exit", onExit);
	process.once("SIGINT", onSigint);
	process.once("SIGTERM", onSigterm);

	try {
		await setupScenario(scratch, baseUrl);
		browser = await puppeteer.launch({
			executablePath: chromePath,
			headless: true,
			// Puppeteer's CDP default (180 s) is unscaled: on slow runners it fired before the scaled waits.
			protocolTimeout: scaled(180_000),
			args: [...(needsNoSandbox() ? ["--no-sandbox"] : []), "--disable-gpu"],
		});
		// Best-effort: a slow cold compile must not abort the run, the tests surface real problems with their own waits.
		await warmUp(browser, baseUrl).catch((error) => console.warn(`e2e warm-up failed (continuing): ${error instanceof Error ? error.message : String(error)}`));
	} catch (error) {
		const copiedLog = copyServerEvidence(scratch, bootFailureDir);
		writeEvidence(
			bootFailureDir,
			buildEvidence({
				kind: "boot-failure",
				name: `e2e boot: ${scenarioName}`,
				status: "failed",
				scenario: scenarioRecord(scratch, scenarioName),
				lifecycle: { state: "boot-failed", port: portOf(baseUrl), scratchName: scratchName(scratch) },
				files: { screenshots: [], ...(copiedLog && { serverLog: "server.log" }) },
				notes: [`error: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`],
			}),
		);
		await stop();
		throw error;
	}
	return { baseUrl, scenario: scenarioName, dataDir: path.join(scratch, "data"), scratch, chromePath, browser, stop };
}

/**
 * Same-origin responses that are expected in an isolated, key-less instance.
 * Anything else with status >= 400 fails the test.
 */
const EXPECTED_HTTP_FAILURES: Array<{ status: number; pathname: string; why: string }> = [
	{ status: 404, pathname: "/favicon.ico", why: "dev server ships no favicon" },
	{ status: 503, pathname: "/api/stt/token", why: "dictation token needs a Deepgram key; none in the isolated instance" },
];

export type PageWatch = {
	page: Page;
	problems: string[];
	assertClean: () => void;
	/** Console errors, uncaught page errors and every >=400 same-origin response (status + path), expected or not. */
	evidence: { console: string[]; httpErrors: string[]; jsErrors: string[] };
	/** Same-origin requests started and not yet finished or failed (method + path only). */
	pendingRequests: () => string[];
};

export const RUN_ID = new Date().toISOString().replace(/[:.]/g, "-");

function slug(name: string): string {
	return name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 80) || "test";
}

/**
 * Write failure evidence (standard evidence.json plus screenshot, a11y snapshot, server.log) to artifacts/ui/e2e/<run-id>/<test-name>/.
 * Never throws: the original test error stays the reported one. Captures no request bodies, cookies or storage.
 */
export async function captureEvidence(ctx: E2EContext, watch: PageWatch, testName: string, error: unknown, startedAt: string): Promise<string | null> {
	const dir = path.join(ROOT, "artifacts", "ui", "e2e", RUN_ID, slug(testName));
	try {
		fs.mkdirSync(dir, { recursive: true });
		const copiedLog = copyServerEvidence(ctx.scratch, dir);
		const { page } = watch;
		const files: { screenshots: string[]; a11ySnapshot?: string; serverLog?: string } = { screenshots: [], ...(copiedLog && { serverLog: "server.log" }) };
		const step = async (fn: () => Promise<void>) => {
			try {
				await fn();
			} catch (error) {
				fs.appendFileSync(path.join(dir, "capture-errors.txt"), `${String(error)}\n`);
			}
		};
		// A hung page must not turn the original failure into a suite timeout.
		const capture = (what: string, fn: () => Promise<void>) =>
			step(() => Promise.race([fn(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${what} timed out after ${CAPTURE_TIMEOUT_MS}ms`)), CAPTURE_TIMEOUT_MS).unref())]));
		await capture("screenshot", async () => {
			await page.screenshot({ path: path.join(dir, "screenshot.png"), fullPage: true });
			files.screenshots.push("screenshot.png");
		});
		await capture("a11y snapshot", async () => {
			const snapshot = await page.accessibility.snapshot({ interestingOnly: false });
			fs.writeFileSync(path.join(dir, "a11y-snapshot.json"), JSON.stringify(snapshot, null, 2));
			files.a11ySnapshot = "a11y-snapshot.json";
		});
		const viewport = page.viewport();
		await step(async () => {
			writeEvidence(
				dir,
				buildEvidence({
					kind: "e2e-test",
					name: testName,
					status: "failed",
					startedAt,
					scenario: scenarioRecord(ctx.scratch, ctx.scenario),
					viewport: viewport && { width: viewport.width, height: viewport.height },
					lifecycle: { state: "ready", port: portOf(ctx.baseUrl), scratchName: scratchName(ctx.scratch) },
					files,
					console: watch.evidence.console,
					httpErrors: watch.evidence.httpErrors,
					jsErrors: watch.evidence.jsErrors,
					notes: [
						`error: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`,
						`url: ${page.url()}`,
						...watch.problems.map((p) => `problem: ${p}`),
						...watch.pendingRequests().map((r) => `pending: ${r}`),
					],
				}),
			);
		});
		return dir;
	} catch {
		return null;
	}
}

/** Open a watched page, run `fn`, assert no problems; on any failure capture evidence before closing the page. */
export async function withEvidence(
	ctx: E2EContext,
	testName: string,
	fn: (page: Page, watch: PageWatch) => Promise<void>,
): Promise<void> {
	const watch = await openWatchedPage(ctx);
	const startedAt = new Date().toISOString();
	try {
		await fn(watch.page, watch);
		watch.assertClean();
	} catch (error) {
		const dir = await captureEvidence(ctx, watch, testName, error, startedAt);
		if (dir) console.error(`[e2e] failure evidence: ${dir}`);
		throw error;
	} finally {
		await watch.page.close().catch(() => undefined);
	}
}

export async function openWatchedPage(ctx: E2EContext): Promise<PageWatch> {
	const page = await openPage(ctx.browserContext ?? ctx.browser);
	await page.setViewport({ width: 1280, height: 900 });
	const problems: string[] = [];
	const evidence = { console: [] as string[], httpErrors: [] as string[], jsErrors: [] as string[] };
	const origin = new URL(ctx.baseUrl).origin;
	page.on("pageerror", (err) => {
		const text = err instanceof Error ? err.message : String(err);
		evidence.jsErrors.push(text);
		problems.push(`uncaught: ${text}`);
	});
	page.on("console", (msg) => {
		if (msg.type() !== "error") return;
		evidence.console.push(msg.text());
		// Resource-load noise is reported precisely (with URL) by the response/requestfailed hooks.
		if (msg.text().startsWith("Failed to load resource")) return;
		problems.push(`console.error: ${msg.text()}`);
	});
	page.on("requestfailed", (req) => {
		const url = new URL(req.url());
		if (url.origin !== origin) return;
		// Navigations and reloads abort in-flight fetches; that is not a defect.
		if (req.failure()?.errorText === "net::ERR_ABORTED") return;
		problems.push(`request failed: ${req.url()} (${req.failure()?.errorText})`);
	});
	const pending = new Map<unknown, string>();
	page.on("request", (req) => {
		const url = new URL(req.url());
		if (url.origin === origin) {
			pending.set(req, `${req.method()} ${url.pathname}`);
			if (ctx.readOnlyExceptStudy && !["GET", "HEAD", "OPTIONS"].includes(req.method()) && !(req.method() === "POST" && url.pathname === "/api/study")) {
				problems.push(`unexpected shared-server mutation: ${req.method()} ${url.pathname}`);
			}
		}
	});
	page.on("requestfinished", (req) => pending.delete(req));
	page.on("requestfailed", (req) => pending.delete(req));
	page.on("response", (res) => {
		const url = new URL(res.url());
		if (url.origin !== origin || res.status() < 400) return;
		evidence.httpErrors.push(`${res.status()} ${url.pathname}`);
		if (EXPECTED_HTTP_FAILURES.some((e) => e.status === res.status() && e.pathname === url.pathname)) return;
		problems.push(`HTTP ${res.status()}: ${url.pathname}`);
	});
	return {
		page,
		problems,
		evidence,
		pendingRequests: () => [...pending.values()],
		assertClean: () => {
			if (problems.length > 0) {
				throw new Error(`Page reported ${problems.length} problem(s):\n  - ${problems.join("\n  - ")}`);
			}
		},
	};
}

/**
 * A server-rendered trigger can accept a click before React hydrates it.
 * Retry activation until the resulting control is visible.
 */
export async function activateUntilVisible(page: Page, selector: string, activate: () => Promise<void>) {
	for (let attempt = 0; attempt < 5; attempt++) {
		await activate();
		const target = await page.waitForSelector(selector, { visible: true, timeout: scaled(5000) })
			.catch(error => {
				if (error instanceof Error && error.name === "TimeoutError") return null;
				throw error;
			});
		if (target) return;
	}
	throw new Error(`Activation did not reveal ${selector}`);
}

const SETTINGS_ENTRY = '[data-testid="settings-entry"]';

/** Open settings from the sidebar entry and wait for the dialog. The entry is server-rendered before hydration, so retry the click. */
export async function openSettingsFromSidebar(page: Page, timeout: number) {
	await settle(page, timeout);
	// Below 928px the sidebar is a closed overlay (inert): open it first.
	await page.evaluate(() => {
		if (window.innerWidth < 928 && document.querySelector('aside[aria-hidden="true"]')) document.querySelector<HTMLElement>('button[aria-label="Open sidebar"]')?.click();
	});
	for (let attempt = 0; attempt < 5; attempt++) {
		// The Next dev indicator badge sits over the bottom-left entry, so a pointer click lands on it; focus + Enter does not.
		await page.$eval(SETTINGS_ENTRY, (el) => (el as HTMLElement).focus());
		await page.keyboard.press("Enter");
		const dialog = await page.waitForSelector('[role="dialog"]', { timeout: scaled(5000) }).catch(() => null);
		if (dialog) return dialog;
	}
	throw new Error("settings dialog did not open from settings-entry");
}
