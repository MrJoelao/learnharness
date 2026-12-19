import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { findChrome, isolatedEnv } from "../../scripts/isolated-env.mjs";
import { loadScenario, prepareScenario } from "../../scripts/ui/scenario-registry.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const READY_TIMEOUT_MS = 240_000;
const CAPTURE_TIMEOUT_MS = 10_000;

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.on("error", reject);
		srv.listen(0, "127.0.0.1", () => {
			const address = srv.address();
			const port = typeof address === "object" && address ? address.port : 0;
			srv.close(() => resolve(port));
		});
	});
}

export type E2EContext = {
	baseUrl: string;
	dataDir: string;
	chromePath: string;
	browser: Browser;
	stop: () => Promise<void>;
};

function killTree(child: ChildProcess, signal: NodeJS.Signals): void {
	if (!child.pid) return;
	try {
		process.kill(-child.pid, signal);
	} catch {
		/* already gone */
	}
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
	return new Promise((resolve) => {
		if (child.exitCode !== null || child.signalCode !== null) return resolve(true);
		const timer = setTimeout(() => resolve(false), timeoutMs);
		child.once("exit", () => {
			clearTimeout(timer);
			resolve(true);
		});
	});
}

const WARM_UP_ROUTES = ["/chat/new", "/", "/activities"];
const WARM_UP_TIMEOUT_MS = 180_000;

// `next dev` compiles client chunks and API routes on first request; load each route once so tests run warm.
// networkidle2, not networkidle0: the app keeps the /api/events SSE stream open.
const NOTES_SWITCH = 'button[role="switch"][aria-label="Notes"]';

// concurrency 2 (networkidle2): the /api/events SSE stream (components/server-events.tsx) never closes, and after
// page.reload() Puppeteer still counts the pre-reload stream as in flight. With 0 it waits ~25s for the streams to drop.
export async function settle(page: Page, timeout: number): Promise<void> {
	await page.waitForNetworkIdle({ idleTime: 500, concurrency: 2, timeout });
}

/** Open the settings dialog (mod+,), select General and return the Notes switch. */
export async function openSettingsGeneral(page: Page, timeout: number) {
	await page.waitForSelector('[role="textbox"]', { timeout });
	await settle(page, timeout);
	const generalSelector = "::-p-xpath(.//button[normalize-space()='General'])";
	let general = null;
	for (let attempt = 0; attempt < 5 && !general; attempt++) {
		await page.keyboard.down("Control");
		await page.keyboard.press("Comma");
		await page.keyboard.up("Control");
		general = await page.waitForSelector(generalSelector, { timeout: 5000 }).catch(() => null);
	}
	if (!general) throw new Error("settings dialog (mod+,) with a General tab did not open");
	await general.click();
	const toggle = await page.waitForSelector(NOTES_SWITCH, { timeout });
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
	for (const route of WARM_UP_ROUTES) {
		const page = await browser.newPage();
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

export async function startContext(scenarioName = "empty"): Promise<E2EContext> {
	const chromePath = findChrome();
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-e2e-"));
	const dataDir = path.join(tmp, "data");
	const authFile = path.join(tmp, "auth.json");
	fs.mkdirSync(dataDir);
	fs.writeFileSync(authFile, "{}");
	const scenario = await loadScenario(scenarioName);
	const { env: scenarioEnv } = await prepareScenario(scenario, { scratch: tmp, dataDir });

	const nextEnvPath = path.join(ROOT, "next-env.d.ts");
	const nextEnvSnapshot = fs.existsSync(nextEnvPath) ? fs.readFileSync(nextEnvPath, "utf8") : null;
	// Content Next wrote during our run; restore only if nobody changed it since (concurrent sessions).
	let nextEnvWritten: string | null = null;
	const restoreNextEnv = () => {
		if (nextEnvSnapshot === null) return;
		try {
			const current = fs.readFileSync(nextEnvPath, "utf8");
			if (current === nextEnvSnapshot) return;
			if (nextEnvWritten === null || current === nextEnvWritten) {
				fs.writeFileSync(nextEnvPath, nextEnvSnapshot, "utf8");
			}
		} catch {
			/* ignore if unreadable */
		}
	};

	const port = await freePort();
	const baseUrl = `http://localhost:${port}`;
	let log = "";
	const child: ChildProcess = spawn("npm", ["run", "dev", "--", "--port", String(port)], {
		cwd: ROOT,
		env: isolatedEnv({ dataDir, authFile, extra: scenarioEnv }),
		detached: true,
		stdio: ["ignore", "pipe", "pipe"],
	});
	const collect = (chunk: Buffer) => {
		log = (log + chunk.toString()).slice(-8000);
	};
	child.stdout?.on("data", collect);
	child.stderr?.on("data", collect);

	let browser: Browser | undefined;
	let stopped = false;

	const cleanupSync = () => {
		if (stopped) return;
		stopped = true;
		const browserPid = browser?.process()?.pid;
		if (browserPid) {
			try {
				process.kill(browserPid, "SIGKILL");
			} catch {
				/* already gone */
			}
		}
		killTree(child, "SIGKILL");
		fs.rmSync(tmp, { recursive: true, force: true });
		restoreNextEnv();
	};

	const onExit = () => cleanupSync();
	const onSigint = () => {
		cleanupSync();
		process.exit(130);
	};
	const onSigterm = () => {
		cleanupSync();
		process.exit(143);
	};
	process.once("exit", onExit);
	process.once("SIGINT", onSigint);
	process.once("SIGTERM", onSigterm);

	const stop = async () => {
		if (stopped) return;
		stopped = true;
		process.off("exit", onExit);
		process.off("SIGINT", onSigint);
		process.off("SIGTERM", onSigterm);
		await browser?.close().catch(() => undefined);
		killTree(child, "SIGTERM");
		if (!(await waitForExit(child, 5000))) killTree(child, "SIGKILL");
		fs.rmSync(tmp, { recursive: true, force: true });
		restoreNextEnv();
	};

	try {
		const deadline = Date.now() + READY_TIMEOUT_MS;
		for (;;) {
			if (child.exitCode !== null) {
				throw new Error(`dev server exited early (code ${child.exitCode}). Log tail:\n${log}`);
			}
			if (Date.now() > deadline) {
				throw new Error(`dev server not ready after ${READY_TIMEOUT_MS}ms. Log tail:\n${log}`);
			}
			try {
				const res = await fetch(`${baseUrl}/chat/new`);
				if (res.ok) break;
			} catch {
				/* not listening yet */
			}
			await new Promise((r) => setTimeout(r, 500));
		}
		browser = await puppeteer.launch({
			executablePath: chromePath,
			headless: true,
			args: ["--no-sandbox", "--disable-gpu"],
		});
		await warmUp(browser, baseUrl);
		try {
			nextEnvWritten = fs.readFileSync(nextEnvPath, "utf8");
		} catch {
			/* no next-env.d.ts */
		}
	} catch (error) {
		await stop();
		throw error;
	}
	return { baseUrl, dataDir, chromePath, browser, stop };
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
	/** Every console error/pageerror text and every >=400 same-origin response (status + path), expected or not. */
	evidence: { console: string[]; failedResponses: string[] };
	/** Same-origin requests started and not yet finished or failed (method + path only). */
	pendingRequests: () => string[];
};

export const RUN_ID = new Date().toISOString().replace(/[:.]/g, "-");

function slug(name: string): string {
	return name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 80) || "test";
}

/**
 * Write failure evidence to artifacts/ui/e2e/<run-id>/<test-name>/. Never throws: the original test error stays the reported one.
 * Captures no request bodies, cookies or storage.
 */
export async function captureEvidence(watch: PageWatch, testName: string, error: unknown): Promise<string | null> {
	const dir = path.join(ROOT, "artifacts", "ui", "e2e", RUN_ID, slug(testName));
	try {
		fs.mkdirSync(dir, { recursive: true });
		const { page } = watch;
		const step = async (fn: () => Promise<void>) => {
			try {
				await fn();
			} catch (error) {
				fs.appendFileSync(path.join(dir, "capture-errors.txt"), `${String(error)}\n`);
			}
		};
		await step(async () => {
			const viewport = page.viewport();
			fs.writeFileSync(
				path.join(dir, "evidence.json"),
				JSON.stringify(
					{ test: testName, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error), url: page.url(), viewport, problems: watch.problems, ...watch.evidence, pendingRequests: watch.pendingRequests() },
					null,
					2,
				),
			);
		});
		// A hung page must not turn the original failure into a suite timeout.
		const capture = (what: string, fn: () => Promise<void>) =>
			step(() => Promise.race([fn(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${what} timed out after ${CAPTURE_TIMEOUT_MS}ms`)), CAPTURE_TIMEOUT_MS).unref())]));
		await capture("screenshot", async () => {
			await page.screenshot({ path: path.join(dir, "screenshot.png"), fullPage: true });
		});
		await capture("a11y snapshot", async () => {
			const snapshot = await page.accessibility.snapshot({ interestingOnly: false });
			fs.writeFileSync(path.join(dir, "a11y-snapshot.json"), JSON.stringify(snapshot, null, 2));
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
	try {
		await fn(watch.page, watch);
		watch.assertClean();
	} catch (error) {
		const dir = await captureEvidence(watch, testName, error);
		if (dir) console.error(`[e2e] failure evidence: ${dir}`);
		throw error;
	} finally {
		await watch.page.close().catch(() => undefined);
	}
}

export async function openWatchedPage(ctx: E2EContext): Promise<PageWatch> {
	const page = await ctx.browser.newPage();
	await page.setViewport({ width: 1280, height: 900 });
	const problems: string[] = [];
	const evidence = { console: [] as string[], failedResponses: [] as string[] };
	const origin = new URL(ctx.baseUrl).origin;
	page.on("pageerror", (err) => {
		const text = err instanceof Error ? err.message : String(err);
		evidence.console.push(`uncaught: ${text}`);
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
		if (url.origin === origin) pending.set(req, `${req.method()} ${url.pathname}`);
	});
	page.on("requestfinished", (req) => pending.delete(req));
	page.on("requestfailed", (req) => pending.delete(req));
	page.on("response", (res) => {
		const url = new URL(res.url());
		if (url.origin !== origin || res.status() < 400) return;
		evidence.failedResponses.push(`${res.status()} ${url.pathname}`);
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

const SETTINGS_ENTRY = '[data-testid="settings-entry"]';

/** Open settings from the sidebar entry and wait for the dialog. The entry is server-rendered before hydration, so retry the click. */
export async function openSettingsFromSidebar(page: Page, timeout: number) {
	await settle(page, timeout);
	for (let attempt = 0; attempt < 5; attempt++) {
		// The Next dev indicator badge sits over the bottom-left entry, so a pointer click lands on it; focus + Enter does not.
		await page.$eval(SETTINGS_ENTRY, (el) => (el as HTMLElement).focus());
		await page.keyboard.press("Enter");
		const dialog = await page.waitForSelector('[role="dialog"]', { timeout: 5000 }).catch(() => null);
		if (dialog) return dialog;
	}
	throw new Error("settings dialog did not open from settings-entry");
}
