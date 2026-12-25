import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const { createFastBootProxy } = createRequire(import.meta.url)("../electron/fast-boot-proxy.cjs") as {
	createFastBootProxy: (options: {
		serverDir: string;
		dataDir: string;
		cacheFile?: string | null;
		getAppearanceColors: () => { color: string; symbolColor: string };
		getThemeKey: () => string;
		desktopAPISecret?: string | null;
		log?: (line: string) => void;
	}) => Promise<{
		port: number;
		url: string;
		markBackendReady: (port: number) => void;
		markBackendFailed: (err: Error) => void;
		close: () => Promise<void>;
	}>;
};

function request(url: string, headers: Record<string, string> = {}) {
	return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
		const req = http.get(url, { headers, agent: false }, (res) => {
			let body = "";
			res.on("data", (c) => (body += c.toString("utf8")));
			res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
		});
		req.on("error", reject);
	});
}

describe("electron fast-boot proxy", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fast-boot-test-"));
	const serverDir = path.join(root, "standalone");
	const dataDir = path.join(root, "data");
	const cacheFile = path.join(root, "boot-html-cache.json");

	fs.mkdirSync(path.join(serverDir, ".next", "static", "chunks"), { recursive: true });
	fs.mkdirSync(path.join(serverDir, "public", "fonts"), { recursive: true });
	fs.mkdirSync(dataDir, { recursive: true });
	fs.writeFileSync(path.join(serverDir, ".next", "BUILD_ID"), "test-build-1");
	fs.writeFileSync(path.join(serverDir, ".next", "static", "chunks", "app.js"), "console.log('ok');");
	fs.writeFileSync(path.join(serverDir, "public", "icon.svg"), "<svg></svg>");
	fs.writeFileSync(path.join(dataDir, "settings.json"), JSON.stringify({ appearance: { theme: "dark" } }));

	after(() => fs.rmSync(root, { recursive: true, force: true }));

	it("serves /healthz, static assets, instant shell, and disk settings before backend is ready, then caches and proxies", async () => {
		const proxy = await createFastBootProxy({
			serverDir,
			dataDir,
			cacheFile,
			getAppearanceColors: () => ({ color: "#111111", symbolColor: "#eeeeee" }),
			getThemeKey: () => "dark:default",
		});

		const backend = http.createServer((req, res) => {
			if (req.url === "/") {
				res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
				res.end("<!DOCTYPE html><html><body>SSR Real Home</body></html>");
				return;
			}
			if (req.url === "/api/echo") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ ok: true }));
				return;
			}
			res.writeHead(404);
			res.end();
		});
		await new Promise<void>((r) => backend.listen(0, "127.0.0.1", () => r()));
		const backendPort = (backend.address() as { port: number }).port;

		try {
			// 1. Before backend ready: /healthz is 204 immediately
			const healthz = await request(`${proxy.url}/healthz`);
			assert.equal(healthz.status, 204);
			assert.equal(healthz.headers["x-lh-fast-boot"], "healthz");

			// 2. Static assets served directly from disk (and immutable stats cached across requests)
			const js = await request(`${proxy.url}/_next/static/chunks/app.js`);
			assert.equal(js.status, 200);
			assert.equal(js.headers["x-lh-fast-boot"], "static");
			assert.equal(js.body, "console.log('ok');");

			const jsRepeat = await request(`${proxy.url}/_next/static/chunks/app.js`);
			assert.equal(jsRepeat.status, 200);
			assert.equal(jsRepeat.headers["x-lh-fast-boot"], "static");
			assert.equal(jsRepeat.headers["content-length"], js.headers["content-length"]);
			assert.equal(jsRepeat.body, "console.log('ok');");

			// 3. Path traversal is refused immediately (not served from disk)
			const traversal = await request(`${proxy.url}/_next/static/..%2f..%2fdata/settings.json`);
			assert.equal(traversal.status, 400);
			assert.notEqual(traversal.headers["x-lh-fast-boot"], "static");

			// 4. First cold `/` before cache exists serves instant themed shell
			const shell = await request(`${proxy.url}/`);
			assert.equal(shell.status, 200);
			assert.equal(shell.headers["x-lh-fast-boot"], "shell");
			assert.ok(shell.body.includes("#111111"));

			// 5. Hot read-only /api/settings served from disk before backend ready
			const settings = await request(`${proxy.url}/api/settings`);
			assert.equal(settings.status, 200);
			assert.equal(settings.headers["x-lh-fast-boot"], "settings-disk");
			assert.deepEqual(JSON.parse(settings.body), { settings: { appearance: { theme: "dark" } } });

			// 6. Non-fast-path request queues cleanly until backendReady (zero 502)
			const queuedReq = request(`${proxy.url}/api/echo`);
			proxy.markBackendReady(backendPort);
			const echo = await queuedReq;
			assert.equal(echo.status, 200);
			assert.deepEqual(JSON.parse(echo.body), { ok: true });

			// 7. Once backend is ready, `/` proxies real SSR and populates HTML cache asynchronously
			const realHome = await request(`${proxy.url}/`);
			assert.equal(realHome.status, 200);
			assert.ok(realHome.body.includes("SSR Real Home"));
			for (let i = 0; i < 100 && !fs.existsSync(cacheFile); i++) {
				await new Promise((r) => setTimeout(r, 10));
			}
			assert.ok(fs.existsSync(cacheFile), "HTML cache written after real SSR");
		} finally {
			await proxy.close();
			backend.closeAllConnections?.();
			await new Promise<void>((r) => backend.close(() => r()));
		}

		// 8. Next launch (before backend ready!) serves cached real HTML immediately
		const proxy2 = await createFastBootProxy({
			serverDir,
			dataDir,
			cacheFile,
			getAppearanceColors: () => ({ color: "#111111", symbolColor: "#eeeeee" }),
			getThemeKey: () => "dark:default",
		});
		try {
			const cachedHome = await request(`${proxy2.url}/`);
			assert.equal(cachedHome.status, 200);
			assert.equal(cachedHome.headers["x-lh-fast-boot"], "html-cache");
			assert.ok(cachedHome.body.includes("SSR Real Home"));
		} finally {
			await proxy2.close();
		}
	});
});
