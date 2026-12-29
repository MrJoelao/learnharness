#!/usr/bin/env node
/**
 * Phantom standalone smoke + browser E2E verification.
 * Runs the curated standalone server in an isolated temp copy outside the repo
 * so missing dependencies cannot silently resolve from dev node_modules.
 *
 * Usage:
 *   node fork/phantom/smoke.mjs
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import puppeteer from "puppeteer-core";
import { findChrome } from "../../scripts/isolated-env.mjs";
import { needsNoSandbox } from "../../scripts/ui/chrome.mjs";
import { probeEnv, verifyDemoRuntime } from "../../scripts/smoke-demo-runtime.mjs";
import { verifyProviderRuntime } from "../../scripts/smoke-provider-runtime.mjs";
import { verifySyncRuntime } from "../../scripts/smoke-sync-runtime.mjs";
import { createPluginSmokeFixture, verifyPluginServer } from "../../scripts/smoke-plugin-runtime.mjs";
import { verifyCorePlugins } from "../../scripts/smoke-core-plugins.mjs";

const PHANTOM_DIR = import.meta.dirname;
const ROOT = path.resolve(PHANTOM_DIR, "../..");
const SOURCE_STANDALONE = path.join(ROOT, "dist", "phantom", "standalone");

if (!fs.existsSync(path.join(SOURCE_STANDALONE, "server.js"))) {
	console.error("[phantom:smoke] dist/phantom/standalone/server.js missing — run `node fork/phantom/build.mjs --standalone` first.");
	process.exit(1);
}

function freePort() {
	return new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.listen(0, "127.0.0.1", () => {
			const addr = srv.address();
			const port = typeof addr === "object" && addr ? addr.port : 3000;
			srv.close(() => resolve(port));
		});
		srv.on("error", reject);
	});
}

function requestRaw(url, options = {}) {
	return new Promise((resolve, reject) => {
		const u = new URL(url);
		const req = http.request(
			{
				hostname: u.hostname,
				port: u.port,
				path: u.pathname + u.search,
				method: options.method ?? "GET",
				headers: options.headers ?? {},
			},
			(res) => {
				const chunks = [];
				res.on("data", (c) => chunks.push(c));
				res.on("end", () =>
					resolve({
						status: res.statusCode ?? 0,
						headers: res.headers,
						body: Buffer.concat(chunks),
					})
				);
			}
		);
		req.on("error", reject);
		req.setTimeout(10_000, () => req.destroy(new Error(`timeout: ${url}`)));
		req.end();
	});
}

const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-phantom-isolated-"));
const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-phantom-smoke-"));
let child = null;
let browser = null;

try {
	const standalone = path.join(isolatedRoot, "standalone");
	fs.cpSync(SOURCE_STANDALONE, standalone, { recursive: true, verbatimSymlinks: true });

	// 1. Offline runtime dependency gates (same as scripts/smoke-server.mjs)
	verifyDemoRuntime(standalone, process.execPath, false, { pdf: true });
	verifyProviderRuntime(standalone, process.execPath);
	verifySyncRuntime(standalone, process.execPath);

	// 2. Boot isolated standalone server
	const port = await freePort();
	const url = `http://127.0.0.1:${port}`;
	const dataDir = path.join(home, "data");
	const authFile = path.join(home, "auth.json");
	fs.mkdirSync(dataDir, { recursive: true });
	fs.writeFileSync(authFile, "{}\n", "utf8");
	createPluginSmokeFixture(home);

	const tail = [];
	const tBoot = performance.now();
	child = spawn(process.execPath, [path.join(standalone, "server.js")], {
		cwd: standalone,
		env: {
			...probeEnv(process.env, home),
			NODE_ENV: "production",
			PORT: String(port),
			HOSTNAME: "127.0.0.1",
			LH_DATA_DIR: dataDir,
			LH_AUTH_FILE: authFile,
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	child.stdout.on("data", (d) => tail.push(d.toString()));
	child.stderr.on("data", (d) => tail.push(d.toString()));

	const deadline = Date.now() + 15_000;
	let booted = false;
	while (Date.now() < deadline) {
		if (child.exitCode !== null) throw new Error(`Server exited early (${child.exitCode})\n${tail.join("")}`);
		try {
			const r = await requestRaw(`${url}/healthz`);
			if (r.status === 204 || r.status === 200) {
				booted = true;
				break;
			}
		} catch {}
		await new Promise((r) => setTimeout(r, 25));
	}
	assert.ok(booted, `Server failed to boot\n${tail.join("")}`);
	console.log(`[phantom:smoke] isolated standalone booted in ${Math.round(performance.now() - tBoot)}ms`);

	// 3. HTTP parity checks: API routes, HEAD, redirect, brotli/gzip, SSE no-compress + abort
	for (const route of ["/", "/api/graph", "/api/models", "/api/settings", "/api/plugins", "/api/sync"]) {
		const r = await requestRaw(`${url}${route}`);
		assert.equal(r.status, 200, `GET ${route} -> ${r.status}`);
	}
	console.log("[phantom:smoke] GET core routes -> 200");

	const headHtml = await requestRaw(`${url}/`, { method: "HEAD" });
	assert.equal(headHtml.status, 200);
	assert.equal(headHtml.body.length, 0, "HEAD / should return empty body");

	const headApi = await requestRaw(`${url}/api/settings`, { method: "HEAD" });
	assert.equal(headApi.status, 200);
	assert.equal(headApi.body.length, 0, "HEAD /api/settings should return empty body");

	const redir = await requestRaw(`${url}/study-hub`);
	assert.equal(redir.status, 308);
	assert.equal(redir.headers.location, "/activities");

	const brCss = await requestRaw(`${url}/_phantom/tailwind.css`, { headers: { "accept-encoding": "br" } });
	assert.equal(brCss.status, 200);
	assert.equal(brCss.headers["content-encoding"], "br");
	const cssText = zlib.brotliDecompressSync(brCss.body).toString("utf8");
	assert.ok(cssText.includes("JetBrains Mono") && cssText.includes("Source Sans 3"), "local fonts missing in tailwind.css");

	const gzModels = await requestRaw(`${url}/api/models`, { headers: { "accept-encoding": "gzip" } });
	assert.equal(gzModels.status, 200);
	assert.equal(gzModels.headers["content-encoding"], "gzip");
	JSON.parse(zlib.gunzipSync(gzModels.body).toString("utf8"));

	// Verify SSE /api/events streams uncompressed and cleanly handles client disconnect
	await new Promise((resolve, reject) => {
		const req = http.get(`${url}/api/events`, { headers: { "accept-encoding": "gzip, br" } }, (res) => {
			try {
				assert.equal(res.statusCode, 200);
				assert.equal(res.headers["content-encoding"], undefined, "SSE must not be compressed");
				assert.ok(String(res.headers["content-type"]).includes("text/event-stream"));
				req.destroy();
				resolve();
			} catch (err) {
				req.destroy();
				reject(err);
			}
		});
		req.on("error", (err) => {
			if (err.code !== "ECONNRESET") reject(err);
		});
	});
	console.log("[phantom:smoke] HTTP parity passed (HEAD, 308 redirect, br/gzip, local fonts, SSE abort)");

	// 4. Core & external plugin verification (same as scripts/smoke-server.mjs)
	await verifyCorePlugins({ root: ROOT, standalone, dataDirectory: dataDir, url });
	await verifyPluginServer(url, home);
	console.log("[phantom:smoke] core & external plugin checks passed");

	// 5. Headless Chromium E2E flows (mirrors tests/e2e/smoke.e2e.ts)
	const chromePath = findChrome();
	assert.ok(chromePath, "Chrome/headless-shell not found");
	browser = await puppeteer.launch({
		executablePath: chromePath,
		headless: true,
		defaultViewport: { width: 1280, height: 800 },
		args: needsNoSandbox() ? ["--no-sandbox", "--disable-setuid-sandbox"] : [],
	});

	const page = await browser.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
	page.on("console", (m) => {
		if (m.type() === "error") errors.push(`console.error: ${m.text()}`);
	});

	// 5a. /chat/new composer + font check
	await page.goto(`${url}/chat/new`, { waitUntil: "domcontentloaded" });
	const composer = await page.waitForSelector('[role="textbox"][aria-label="What do you want to learn?"]', { timeout: 15_000 });
	assert.ok(composer, "composer textbox not found");
	await composer.click();
	await page.keyboard.type("phantom smoke text");
	await page.waitForFunction(
		() => document.querySelector('[role="textbox"][aria-label="What do you want to learn?"]')?.textContent?.includes("phantom smoke text"),
		{ timeout: 10_000 }
	);
	const loadedFonts = await page.evaluate(async () => {
		await document.fonts.ready;
		return [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family);
	});
	console.log(`[phantom:smoke] E2E /chat/new ok (loaded fonts: ${[...new Set(loadedFonts)].join(", ")})`);

	// 5b. /study-hub -> /activities redirect + empty state
	await page.goto(`${url}/study-hub`, { waitUntil: "domcontentloaded" });
	await page.waitForSelector("h1", { timeout: 10_000 });
	assert.equal(new URL(page.url()).pathname, "/activities");
	const h1 = await page.$eval("h1", (el) => el.textContent?.trim());
	assert.equal(h1, "Activities");
	await page.waitForFunction(() => document.body.innerText.includes("No activities available"), { timeout: 10_000 });
	console.log("[phantom:smoke] E2E /study-hub -> /activities ok");

	// 5c. Plugin page creation appears in sidebar
	const title = "Phantom E2E Plugin Page";
	const ppRes = await fetch(`${url}/api/plugin-pages`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ pluginId: "e2e-missing-plugin", viewId: "main", title }),
	});
	assert.equal(ppRes.status, 200);
	await page.goto(`${url}/chat/new`, { waitUntil: "domcontentloaded" });
	await page.waitForSelector(`[data-testid="plugin-page-row"][aria-label^="Plugin page: ${title}"]`, { timeout: 10_000 });
	console.log("[phantom:smoke] E2E plugin page sidebar row ok");

	// 5d. Settings toggle persists across reload
	await page.keyboard.down("Control");
	await page.keyboard.press("Comma");
	await page.keyboard.up("Control");
	const generalBtn = await page.waitForSelector("::-p-xpath(.//button[normalize-space()='General'])", { timeout: 10_000 });
	assert.ok(generalBtn);
	await generalBtn.click();
	const toggle = await page.waitForSelector('button[role="switch"][aria-label="Activities"]', { timeout: 10_000 });
	assert.ok(toggle);
	assert.equal(await toggle.evaluate((el) => el.getAttribute("aria-checked")), "true");
	await toggle.click();
	await page.waitForFunction(
		() => document.querySelector('button[role="switch"][aria-label="Activities"]')?.getAttribute("aria-checked") === "false",
		{ timeout: 10_000 }
	);
	await page.reload({ waitUntil: "domcontentloaded" });
	await page.waitForSelector('[role="textbox"]', { timeout: 10_000 });
	await page.keyboard.down("Control");
	await page.keyboard.press("Comma");
	await page.keyboard.up("Control");
	const generalBtn2 = await page.waitForSelector("::-p-xpath(.//button[normalize-space()='General'])", { timeout: 10_000 });
	await generalBtn2.click();
	const toggle2 = await page.waitForSelector('button[role="switch"][aria-label="Activities"]', { timeout: 10_000 });
	assert.equal(await toggle2.evaluate((el) => el.getAttribute("aria-checked")), "false");
	console.log("[phantom:smoke] E2E settings toggle persistence ok");

	assert.deepEqual(errors, [], `Browser errors detected:\n${errors.join("\n")}`);
	console.log("[phantom:smoke] ALL CHECKS PASSED (0 browser errors)");
} finally {
	if (browser) await browser.close().catch(() => {});
	if (child && child.exitCode === null) {
		child.kill("SIGTERM");
		await new Promise((r) => setTimeout(r, 200));
		if (child.exitCode === null) child.kill("SIGKILL");
	}
	fs.rmSync(isolatedRoot, { recursive: true, force: true });
	fs.rmSync(home, { recursive: true, force: true });
}
