"use strict";

/**
 * In-process fast-boot loopback proxy for Electron desktop startup (Milestone 2+3).
 *
 * Eliminates the sequential "wait for Next.js child server + cold SSR" barrier:
 *   1. Binds immediately on 127.0.0.1:0 (<2 ms) so Electron can open BrowserWindow
 *      in parallel with Next.js standalone server boot.
 *   2. Serves static assets (`/_next/static/*`, `/fonts/*`, etc.) directly from
 *      disk with strict path-containment checks.
 *   3. Serves a cached `/` HTML snapshot (keyed by Next BUILD_ID + active theme)
 *      or an instant themed shell while the backend warms up in the background.
 *   4. Serves hot read-only boot endpoints (`/healthz`, `/__lh_ready`, and
 *      authenticated `/api/settings` while warming up) directly from DATA_DIR.
 *   5. Transparently reverse-proxies every other request (and all requests once
 *      warm, including SSE `/api/events` and streaming `/api/chat`) to the real
 *      Next.js standalone server on `backendPort`, queuing early requests until
 *      the backend is ready so the renderer never sees a 502.
 */

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const MIME_TYPES = {
	".js": "application/javascript; charset=utf-8",
	".mjs": "application/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".woff2": "font/woff2",
	".woff": "font/woff",
	".ttf": "font/ttf",
	".json": "application/json; charset=utf-8",
	".ico": "image/x-icon",
};

const PUBLIC_FAST_PREFIXES = ["/fonts/", "/siwc/", "/worklets/"];
const PUBLIC_FAST_EXACT = new Set(["/icon.svg", "/plugin-loader.js"]);
const MAX_CACHED_HTML_BYTES = 512 * 1024;

function readBuildId(serverDir) {
	try {
		return fs.readFileSync(path.join(serverDir, ".next", "BUILD_ID"), "utf8").trim() || "unknown";
	} catch {
		return "unknown";
	}
}

function safeResolveUnder(rootDir, relPath) {
	let decoded;
	try {
		decoded = decodeURIComponent(relPath);
	} catch {
		return null;
	}
	if (decoded.includes("\0")) return null;
	const resolvedRoot = path.resolve(rootDir);
	const target = path.resolve(resolvedRoot, decoded.replace(/^\/+/, ""));
	if (target !== resolvedRoot && !target.startsWith(resolvedRoot + path.sep)) return null;
	return target;
}

function tryServeStatic(req, res, serverDir, immutableStatCache) {
	if (req.method !== "GET" && req.method !== "HEAD") return false;
	const rawPath = (req.url || "/").split("?")[0];
	let pathname;
	try {
		pathname = new URL(req.url, "http://127.0.0.1").pathname;
	} catch {
		return false;
	}

	let filePath = null;
	let immutable = false;
	if (rawPath.startsWith("/_next/static/")) {
		filePath = safeResolveUnder(path.join(serverDir, ".next", "static"), rawPath.slice("/_next/static/".length));
		if (!filePath) {
			res.writeHead(400, { "Content-Type": "text/plain" });
			res.end("Invalid static path");
			return true;
		}
		immutable = true;
	} else if (PUBLIC_FAST_EXACT.has(pathname) || PUBLIC_FAST_PREFIXES.some((p) => rawPath.startsWith(p))) {
		filePath = safeResolveUnder(path.join(serverDir, "public"), rawPath.slice(1));
		if (!filePath) {
			res.writeHead(400, { "Content-Type": "text/plain" });
			res.end("Invalid static path");
			return true;
		}
	}
	if (!filePath) return false;

	let headers;
	const cached = immutable && immutableStatCache ? immutableStatCache.get(filePath) : null;
	if (cached) {
		headers = cached.headers;
	} else {
		let stat;
		try {
			stat = fs.statSync(filePath);
			if (!stat.isFile()) return false;
		} catch {
			return false;
		}

		const ext = path.extname(filePath).toLowerCase();
		headers = {
			"Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
			"Content-Length": String(stat.size),
			"Cache-Control": immutable ? "public, max-age=31536000, immutable" : "public, max-age=3600",
			"X-LH-Fast-Boot": "static",
		};
		if (immutable && immutableStatCache) {
			immutableStatCache.set(filePath, { size: stat.size, headers });
		}
	}
	res.writeHead(200, headers);
	if (req.method === "HEAD") {
		res.end();
		return true;
	}
	fs.createReadStream(filePath).pipe(res);
	return true;
}

function readCachedHtml(cacheFile, buildId, themeKey) {
	if (!cacheFile) return null;
	try {
		const raw = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
		if (raw && raw.buildId === buildId && raw.themeKey === themeKey && typeof raw.html === "string" && raw.html.includes("<html")) {
			return raw.html;
		}
	} catch {
		/* cache absent or stale */
	}
	return null;
}

async function writeCachedHtml(cacheFile, buildId, themeKey, html) {
	if (!cacheFile || !html || html.length > MAX_CACHED_HTML_BYTES || !html.includes("<html")) return;
	try {
		await fs.promises.mkdir(path.dirname(cacheFile), { recursive: true });
		await fs.promises.writeFile(cacheFile, JSON.stringify({ buildId, themeKey, html }));
	} catch {
		/* best effort cache */
	}
}

function renderInstantShell(colors) {
	const bg = colors?.color ?? "#0b0c0f";
	const fg = colors?.symbolColor ?? "#eceef2";
	return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Learning Harness</title><style>html,body{margin:0;height:100%;background:${bg};color:${fg};font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;display:flex;align-items:center;justify-content:center;-webkit-app-region:drag}.lh-boot{opacity:.7;letter-spacing:.04em}</style></head><body><div class="lh-boot">Learning Harness</div><script>(function poll(){fetch("/__lh_ready").then(function(r){return r.json();}).then(function(d){if(d&&d.ready)location.replace("/");else setTimeout(poll,25);}).catch(function(){setTimeout(poll,50);});})();</script></body></html>`;
}

function readFastSettingsJson(dataDir) {
	try {
		const settings = JSON.parse(fs.readFileSync(path.join(dataDir, "settings.json"), "utf8"));
		return JSON.stringify({ settings });
	} catch {
		return JSON.stringify({ settings: null });
	}
}

function hasValidDesktopSecret(req, secret) {
	if (!secret) return true;
	const header = req.headers["x-lh-desktop-secret"] ?? req.headers["x-lh-desktop-api-secret"];
	return header === secret;
}

/**
 * Start the in-process fast-boot loopback proxy.
 * @param {{
 *   serverDir: string,
 *   dataDir: string,
 *   cacheFile?: string | null,
 *   getAppearanceColors: () => { color: string, symbolColor: string },
 *   getThemeKey: () => string,
 *   desktopAPISecret?: string | null,
 *   log?: (line: string) => void,
 * }} options
 */
async function createFastBootProxy({
	serverDir,
	dataDir,
	cacheFile = null,
	getAppearanceColors,
	getThemeKey,
	desktopAPISecret = null,
	log = () => {},
}) {
	const buildId = readBuildId(serverDir);
	const immutableStatCache = new Map();
	let backendPort = null;
	let backendReady = false;
	let resolveReady;
	let rejectReady;
	const readyPromise = new Promise((resolve, reject) => {
		resolveReady = resolve;
		rejectReady = reject;
	});
	// Prevent unhandled rejection if backend fails before any request awaits it.
	readyPromise.catch(() => {});

	const markBackendReady = (port) => {
		backendPort = port;
		backendReady = true;
		resolveReady(port);
	};

	const markBackendFailed = (err) => {
		if (!backendReady) rejectReady(err);
	};

	const proxyToBackend = (req, res, { captureHomeHtml = false, themeKey = "" } = {}) => {
		const forward = (port) => {
			if (res.writableEnded || req.destroyed) return;
			const upstream = http.request(
				{
					hostname: "127.0.0.1",
					port,
					method: req.method,
					path: req.url,
					headers: { ...req.headers, host: `127.0.0.1:${port}` },
				},
				(upRes) => {
					res.writeHead(upRes.statusCode ?? 502, upRes.headers);
					if (captureHomeHtml && upRes.statusCode === 200 && String(upRes.headers["content-type"] ?? "").includes("text/html")) {
						const chunks = [];
						let total = 0;
						upRes.on("data", (chunk) => {
							if (total + chunk.length <= MAX_CACHED_HTML_BYTES) chunks.push(chunk);
							total += chunk.length;
							res.write(chunk);
						});
						upRes.on("end", () => {
							res.end();
							if (total <= MAX_CACHED_HTML_BYTES && chunks.length > 0) {
								void writeCachedHtml(cacheFile, buildId, themeKey, Buffer.concat(chunks).toString("utf8"));
							}
						});
					} else {
						upRes.pipe(res);
					}
				},
			);
			upstream.on("error", (err) => {
				log(`fast-boot proxy upstream error (${req.url}): ${err?.message ?? err}`);
				if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain" });
				if (!res.writableEnded) res.end("Backend unavailable");
			});
			req.on("aborted", () => upstream.destroy());
			if (req.readableEnded || req.complete || req.method === "GET" || req.method === "HEAD") {
				upstream.end();
			} else {
				req.pipe(upstream);
			}
		};

		if (backendReady && backendPort) {
			forward(backendPort);
		} else {
			readyPromise.then(forward, () => {
				if (!res.headersSent) res.writeHead(503, { "Content-Type": "text/plain" });
				if (!res.writableEnded) res.end("Backend failed to start");
			});
		}
	};

	const server = http.createServer((req, res) => {
		const urlPath = (req.url || "/").split("?")[0];

		if (urlPath === "/healthz") {
			res.writeHead(204, { "Cache-Control": "no-store", "X-LH-Fast-Boot": "healthz" });
			res.end();
			return;
		}
		if (urlPath === "/__lh_ready") {
			res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
			res.end(JSON.stringify({ ready: backendReady }));
			return;
		}

		// Direct disk fast-path for immutable Next static assets and public assets.
		if (tryServeStatic(req, res, serverDir, immutableStatCache)) return;

		// While backend is still booting, serve cached HTML snapshot (or themed shell) for `/`
		// and direct disk read for GET /api/settings so first paint + initial state never stall.
		if (!backendReady && req.method === "GET") {
			if (urlPath === "/") {
				const themeKey = getThemeKey();
				const cached = readCachedHtml(cacheFile, buildId, themeKey);
				const html = cached ?? renderInstantShell(getAppearanceColors());
				res.writeHead(200, {
					"Content-Type": "text/html; charset=utf-8",
					"Cache-Control": "no-store",
					"X-LH-Fast-Boot": cached ? "html-cache" : "shell",
				});
				res.end(html);
				return;
			}
			if (urlPath === "/api/settings" && hasValidDesktopSecret(req, desktopAPISecret)) {
				res.writeHead(200, {
					"Content-Type": "application/json; charset=utf-8",
					"Cache-Control": "no-store",
					"X-LH-Fast-Boot": "settings-disk",
				});
				res.end(readFastSettingsJson(dataDir));
				return;
			}
		}

		const captureHomeHtml = req.method === "GET" && urlPath === "/";
		proxyToBackend(req, res, { captureHomeHtml, themeKey: captureHomeHtml ? getThemeKey() : "" });
	});

	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});

	const { port } = server.address();
	return {
		port,
		url: `http://127.0.0.1:${port}`,
		markBackendReady,
		markBackendFailed,
		close: () =>
			new Promise((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections?.();
			}),
	};
}

module.exports = { createFastBootProxy };
