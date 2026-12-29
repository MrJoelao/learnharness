#!/usr/bin/env node
/**
 * Phantom Next.js builder (zero Next.js runtime).
 *
 * Modes:
 *   node fork/phantom/build.mjs                       # Fast build -> dist/phantom/out/server.js
 *   node fork/phantom/build.mjs --watch               # Incremental watch mode + dev reload hook
 *   node fork/phantom/build.mjs --standalone [dir]    # Self-contained Electron-ready standalone payload
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import * as esbuild from "esbuild";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";
import ts from "typescript";

const args = process.argv.slice(2);
const WATCH_MODE = args.includes("--watch");
const STANDALONE_IDX = args.indexOf("--standalone");
const STANDALONE_MODE = STANDALONE_IDX >= 0;
const STANDALONE_CUSTOM_DIR =
	STANDALONE_MODE && args[STANDALONE_IDX + 1] && !args[STANDALONE_IDX + 1].startsWith("-")
		? path.resolve(args[STANDALONE_IDX + 1])
		: null;

const PHANTOM_DIR = import.meta.dirname;
const REPO = path.resolve(PHANTOM_DIR, "../..");
const APP_DIR = path.join(REPO, "app");
const BUILD_ROOT = path.join(REPO, "dist", "phantom");
const GEN_DIR = path.join(BUILD_ROOT, "generated");
const DIST_DIR = STANDALONE_MODE ? (STANDALONE_CUSTOM_DIR ?? path.join(BUILD_ROOT, "standalone")) : path.join(BUILD_ROOT, "out");
const PUBLIC_DIST = path.join(DIST_DIR, "phantom-public");
const SHIMS_DIR = path.join(PHANTOM_DIR, "next-shims");
const FONTS_DIR = path.join(PHANTOM_DIR, "fonts");

const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));

fs.mkdirSync(GEN_DIR, { recursive: true });
fs.rmSync(DIST_DIR, { recursive: true, force: true });
fs.mkdirSync(PUBLIC_DIST, { recursive: true });

// 1. Compile Tailwind v4 CSS + KaTeX CSS + local variable fonts
async function buildCss() {
	const tCss = performance.now();
	const globalsCss = fs.readFileSync(path.join(REPO, "app", "globals.css"), "utf-8");
	const katexCss = fs.readFileSync(path.join(REPO, "node_modules", "katex", "dist", "katex.min.css"), "utf-8");
	const fixedKatexCss = katexCss.replace(/url\(fonts\//g, "url(/_phantom/katex-fonts/");
	const fontsCssPath = path.join(FONTS_DIR, "fonts.css");
	const fontsCss = fs.existsSync(fontsCssPath) ? fs.readFileSync(fontsCssPath, "utf-8") : "";
	const cssResult = await postcss([tailwindcss({ base: REPO })]).process(globalsCss, {
		from: path.join(REPO, "app", "globals.css"),
	});
	const combinedCss = [fontsCss, fixedKatexCss, cssResult.css].filter(Boolean).join("\n");
	fs.writeFileSync(path.join(PUBLIC_DIST, "tailwind.css"), combinedCss);

	const katexTarget = path.join(PUBLIC_DIST, "katex-fonts");
	if (!fs.existsSync(katexTarget)) {
		const katexSrc = path.join(REPO, "node_modules", "katex", "dist", "fonts");
		if (STANDALONE_MODE) {
			fs.cpSync(katexSrc, katexTarget, { recursive: true });
		} else {
			fs.symlinkSync(katexSrc, katexTarget, process.platform === "win32" ? "junction" : "dir");
		}
	}

	if (fs.existsSync(FONTS_DIR)) {
		const fontsTarget = path.join(PUBLIC_DIST, "fonts");
		fs.mkdirSync(fontsTarget, { recursive: true });
		for (const file of fs.readdirSync(FONTS_DIR)) {
			if (file.endsWith(".woff2") || file.endsWith(".woff")) {
				fs.copyFileSync(path.join(FONTS_DIR, file), path.join(fontsTarget, file));
			}
		}
	}

	console.log(`[phantom] CSS compiled in ${Math.round(performance.now() - tCss)}ms (${(Buffer.byteLength(combinedCss) / 1024).toFixed(1)} KB)`);
}

await buildCss();

// 2. Discover all upstream API/healthz routes
function findRoutes(dir, base = "") {
	const results = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			results.push(...findRoutes(full, `${base}/${entry.name}`));
		} else if (entry.name === "route.ts") {
			results.push({ urlPath: base || "/", filePath: full });
		}
	}
	return results;
}

function generateRoutesManifest() {
	const routes = findRoutes(APP_DIR);
	function routeScore(urlPath) {
		const segs = urlPath.split("/").filter(Boolean);
		let score = 0;
		for (const s of segs) {
			if (s.startsWith("[...")) score += 1000;
			else if (s.startsWith("[")) score += 100;
			else score += 1;
		}
		return score * 100 - segs.length;
	}
	routes.sort((a, b) => routeScore(a.urlPath) - routeScore(b.urlPath));

	function compileRoute(urlPath) {
		const segs = urlPath.split("/").filter(Boolean);
		const paramNames = [];
		const catchAll = [];
		const parts = segs.map((seg) => {
			if (seg.startsWith("[...") && seg.endsWith("]")) {
				const name = seg.slice(4, -1);
				paramNames.push(name);
				catchAll.push(name);
				return "(.+)";
			}
			if (seg.startsWith("[") && seg.endsWith("]")) {
				const name = seg.slice(1, -1);
				paramNames.push(name);
				return "([^/]+)";
			}
			return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		});
		return { regex: `^/${parts.join("/")}$`, paramNames, catchAll };
	}

	const manifestLines = [
		`export interface RouteEntry {`,
		`  pattern: string;`,
		`  regex: RegExp;`,
		`  paramNames: string[];`,
		`  catchAll: string[];`,
		`  load: () => Promise<Record<string, unknown>>;`,
		`}`,
		`export const ROUTES: RouteEntry[] = [`,
	];
	for (const r of routes) {
		const { regex, paramNames, catchAll } = compileRoute(r.urlPath);
		const relImport = path.relative(GEN_DIR, r.filePath).split(path.sep).join("/");
		const specifier = relImport.startsWith(".") ? relImport : `./${relImport}`;
		manifestLines.push(
			`  { pattern: ${JSON.stringify(r.urlPath)}, regex: new RegExp(${JSON.stringify(regex)}), paramNames: ${JSON.stringify(paramNames)}, catchAll: ${JSON.stringify(catchAll)}, load: () => import(${JSON.stringify(specifier)}) },`
		);
	}
	manifestLines.push(`];`);
	fs.writeFileSync(path.join(GEN_DIR, "routes-manifest.ts"), manifestLines.join("\n") + "\n");
	return routes.length;
}

generateRoutesManifest();

// 3. Generate Phantom Server
const serverCode = `
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { Readable, pipeline } from "node:stream";
import { fileURLToPath } from "node:url";
import * as zlib from "node:zlib";
import { ROUTES } from "./routes-manifest.ts";

const DIST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PHANTOM_PUBLIC = path.join(DIST_DIR, "phantom-public");
const PUBLIC_CANDIDATES = [
	path.join(DIST_DIR, "public"),
	path.resolve(DIST_DIR, "../../..", "public"),
];

const MIME: Record<string, string> = {
	".js": "application/javascript; charset=utf-8",
	".mjs": "application/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".html": "text/html; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".ico": "image/x-icon",
	".woff2": "font/woff2",
	".woff": "font/woff",
	".ttf": "font/ttf",
	".zip": "application/zip",
	".txt": "text/plain; charset=utf-8",
};

const COMPRESS_THRESHOLD = 1024;
const DEV_RELOAD = process.env.PHANTOM_DEV_RELOAD === "1";
const devClients = new Set<http.ServerResponse>();
const moduleCache = new Map<string, Promise<Record<string, unknown>>>();

const STATIC_ROUTES = new Map<string, (typeof ROUTES)[number]>();
const DYNAMIC_ROUTES: (typeof ROUTES)[number][] = [];
for (const route of ROUTES) {
	if (route.paramNames.length === 0) STATIC_ROUTES.set(route.pattern, route);
	else DYNAMIC_ROUTES.push(route);
}

interface StaticFileMeta {
	size: number;
	contentType: string;
	cacheControl: string;
	brPath: string | null;
	brSize: number;
	gzPath: string | null;
	gzSize: number;
}
const staticMetaCache = new Map<string, StaticFileMeta | null>();

let authEnvReady: Promise<void> | null = null;
function ensureAuthEnv(): Promise<void> {
	if (!authEnvReady) {
		authEnvReady = import("@/src/server/keys").then(() => {});
	}
	return authEnvReady;
}

function isCompressibleContentType(ct: string | null | undefined): boolean {
	if (!ct) return false;
	const lower = ct.toLowerCase();
	if (lower.startsWith("text/event-stream")) return false;
	return (
		lower.startsWith("text/") ||
		lower.includes("application/json") ||
		lower.includes("application/javascript") ||
		lower.includes("image/svg+xml") ||
		lower.includes("application/xml")
	);
}

function pickEncoding(req: http.IncomingMessage): "br" | "gzip" | null {
	const accept = req.headers["accept-encoding"];
	if (typeof accept !== "string" || !accept) return null;
	if (/\\bbr\\b/i.test(accept)) return "br";
	if (/\\bgzip\\b/i.test(accept)) return "gzip";
	return null;
}

function applyInstanceHeader(res: http.ServerResponse) {
	if (process.env.NODE_ENV !== "production" && process.env.LH_INSTANCE_ID) {
		res.setHeader("x-lh-instance", process.env.LH_INSTANCE_ID);
	}
}

function sendBuffered(
	req: http.IncomingMessage,
	res: http.ServerResponse,
	status: number,
	headers: Record<string, string>,
	body: string | Buffer
) {
	const buf = typeof body === "string" ? Buffer.from(body, "utf8") : body;
	const isHead = req.method === "HEAD";
	const ct = headers["content-type"] ?? headers["Content-Type"];
	const cc = headers["cache-control"] ?? headers["Cache-Control"] ?? "";
	const enc =
		!isHead &&
		buf.length >= COMPRESS_THRESHOLD &&
		!cc.includes("no-transform") &&
		isCompressibleContentType(ct)
			? pickEncoding(req)
			: null;

	const outHeaders: Record<string, string> = { ...headers };
	let payload = buf;
	if (enc === "br") {
		payload = zlib.brotliCompressSync(buf, {
			params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 1 },
		});
		outHeaders["content-encoding"] = "br";
		outHeaders["vary"] = "accept-encoding";
	} else if (enc === "gzip") {
		payload = zlib.gzipSync(buf, { level: 1 });
		outHeaders["content-encoding"] = "gzip";
		outHeaders["vary"] = "accept-encoding";
	}
	outHeaders["content-length"] = String(payload.length);
	applyInstanceHeader(res);
	res.writeHead(status, outHeaders);
	if (isHead) res.end();
	else res.end(payload);
}

function matchRoute(pathname: string) {
	const clean = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
	const exact = STATIC_ROUTES.get(clean);
	if (exact) return { route: exact, params: {} as Record<string, string | string[]> };
	for (const route of DYNAMIC_ROUTES) {
		const m = route.regex.exec(clean);
		if (!m) continue;
		const params: Record<string, string | string[]> = {};
		for (let i = 0; i < route.paramNames.length; i++) {
			const name = route.paramNames[i]!;
			const raw = m[i + 1] ?? "";
			params[name] = route.catchAll.includes(name)
				? raw.split("/").map(decodeURIComponent)
				: decodeURIComponent(raw);
		}
		return { route, params };
	}
	return null;
}

function toWebRequest(req: http.IncomingMessage, host: string, signal: AbortSignal): Request {
	const url = new URL(req.url ?? "/", \`http://\${host}\`);
	const headers = new Headers();
	for (const [k, v] of Object.entries(req.headers)) {
		if (Array.isArray(v)) {
			for (const item of v) headers.append(k, item);
		} else if (v !== undefined) {
			headers.set(k, v);
		}
	}
	const method = req.method ?? "GET";
	const hasBody = method !== "GET" && method !== "HEAD";
	const init: RequestInit & { duplex?: string } = { method, headers, signal };
	if (hasBody) {
		init.body = Readable.toWeb(req) as unknown as BodyInit;
		init.duplex = "half";
	}
	return new Request(url, init);
}

async function sendWebResponse(req: http.IncomingMessage, res: http.ServerResponse, webRes: Response) {
	const isHead = req.method === "HEAD";
	const headersObj: Record<string, string | string[]> = {};
	webRes.headers.forEach((value, key) => {
		const lower = key.toLowerCase();
		const existing = headersObj[lower];
		if (existing === undefined) headersObj[lower] = value;
		else if (Array.isArray(existing)) existing.push(value);
		else headersObj[lower] = [existing, value];
	});

	applyInstanceHeader(res);

	if (isHead || !webRes.body || webRes.status === 204 || webRes.status === 304) {
		res.writeHead(webRes.status, headersObj);
		res.end();
		if (webRes.body) {
			try {
				await webRes.body.cancel();
			} catch {}
		}
		return;
	}

	const ct = webRes.headers.get("content-type");
	const cc = webRes.headers.get("cache-control") ?? "";
	const alreadyEncoded = webRes.headers.has("content-encoding");
	const rawLen = Number(webRes.headers.get("content-length") ?? "");
	const tooSmall = Number.isFinite(rawLen) && rawLen > 0 && rawLen < COMPRESS_THRESHOLD;
	const enc =
		!alreadyEncoded && !tooSmall && !cc.includes("no-transform") && isCompressibleContentType(ct)
			? pickEncoding(req)
			: null;

	const nodeStream = Readable.fromWeb(webRes.body as unknown as import("node:stream/web").ReadableStream);

	if (enc) {
		delete headersObj["content-length"];
		headersObj["content-encoding"] = enc;
		const existingVary = headersObj["vary"];
		if (!existingVary) headersObj["vary"] = "accept-encoding";
		else if (typeof existingVary === "string" && !existingVary.toLowerCase().includes("accept-encoding")) {
			headersObj["vary"] = \`\${existingVary}, accept-encoding\`;
		}
		res.writeHead(webRes.status, headersObj);
		const compressor =
			enc === "br"
				? zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 1 } })
				: zlib.createGzip({ level: 1 });
		await new Promise<void>((resolve) => {
			pipeline(nodeStream, compressor, res, () => resolve());
		});
		return;
	}

	res.writeHead(webRes.status, headersObj);
	await new Promise<void>((resolve) => {
		pipeline(nodeStream, res, () => resolve());
	});
}

function getStaticMeta(filePath: string): StaticFileMeta | null {
	if (!DEV_RELOAD && staticMetaCache.has(filePath)) {
		return staticMetaCache.get(filePath) ?? null;
	}
	let stat: fs.Stats;
	try {
		stat = fs.statSync(filePath);
	} catch {
		if (!DEV_RELOAD) staticMetaCache.set(filePath, null);
		return null;
	}
	if (!stat.isFile()) {
		if (!DEV_RELOAD) staticMetaCache.set(filePath, null);
		return null;
	}
	const ext = path.extname(filePath).toLowerCase();
	const contentType = MIME[ext] ?? "application/octet-stream";
	const cacheControl =
		ext === ".js" || ext === ".css" || ext === ".woff2" || ext === ".woff"
			? DEV_RELOAD
				? "no-cache"
				: "public, max-age=3600"
			: "no-cache";
	let brPath: string | null = null;
	let brSize = 0;
	let gzPath: string | null = null;
	let gzSize = 0;
	if (!DEV_RELOAD && stat.size >= COMPRESS_THRESHOLD && isCompressibleContentType(contentType)) {
		try {
			const s = fs.statSync(\`\${filePath}.br\`);
			if (s.isFile()) { brPath = \`\${filePath}.br\`; brSize = s.size; }
		} catch {}
		try {
			const s = fs.statSync(\`\${filePath}.gz\`);
			if (s.isFile()) { gzPath = \`\${filePath}.gz\`; gzSize = s.size; }
		} catch {}
	}
	const meta: StaticFileMeta = { size: stat.size, contentType, cacheControl, brPath, brSize, gzPath, gzSize };
	if (!DEV_RELOAD) staticMetaCache.set(filePath, meta);
	return meta;
}

function serveStaticFile(req: http.IncomingMessage, res: http.ServerResponse, filePath: string): boolean {
	const meta = getStaticMeta(filePath);
	if (!meta) return false;

	applyInstanceHeader(res);

	if (req.method === "HEAD") {
		res.writeHead(200, {
			"content-type": meta.contentType,
			"content-length": String(meta.size),
			"cache-control": meta.cacheControl,
		});
		res.end();
		return true;
	}

	const enc = meta.size >= COMPRESS_THRESHOLD && isCompressibleContentType(meta.contentType) ? pickEncoding(req) : null;
	if (enc === "br" && meta.brPath) {
		res.writeHead(200, {
			"content-type": meta.contentType,
			"content-encoding": "br",
			"content-length": String(meta.brSize),
			vary: "accept-encoding",
			"cache-control": meta.cacheControl,
		});
		pipeline(fs.createReadStream(meta.brPath), res, () => {});
		return true;
	}
	if (enc === "gzip" && meta.gzPath) {
		res.writeHead(200, {
			"content-type": meta.contentType,
			"content-encoding": "gzip",
			"content-length": String(meta.gzSize),
			vary: "accept-encoding",
			"cache-control": meta.cacheControl,
		});
		pipeline(fs.createReadStream(meta.gzPath), res, () => {});
		return true;
	}
	if (enc) {
		res.writeHead(200, {
			"content-type": meta.contentType,
			"content-encoding": enc,
			vary: "accept-encoding",
			"cache-control": meta.cacheControl,
		});
		const compressor =
			enc === "br"
				? zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 1 } })
				: zlib.createGzip({ level: 1 });
		pipeline(fs.createReadStream(filePath), compressor, res, () => {});
		return true;
	}

	res.writeHead(200, {
		"content-type": meta.contentType,
		"content-length": String(meta.size),
		"cache-control": meta.cacheControl,
	});
	pipeline(fs.createReadStream(filePath), res, () => {});
	return true;
}

let bootModsPromise: Promise<{
	boot: typeof import("@/src/server/boot");
	resolveSettings: typeof import("@/src/core/settings-resolution").resolveSettings;
	slotsConfigured: typeof import("@/src/core/settings").slotsConfigured;
}> | null = null;
function loadBootMods() {
	if (!bootModsPromise) {
		bootModsPromise = Promise.all([
			import("@/src/server/boot"),
			import("@/src/core/settings-resolution"),
			import("@/src/core/settings"),
		]).then(([boot, sr, s]) => ({ boot, resolveSettings: sr.resolveSettings, slotsConfigured: s.slotsConfigured }));
	}
	return bootModsPromise;
}

let sessionSeedPromise: Promise<typeof import("@/components/session-seed")> | null = null;
function loadSessionSeed() {
	if (!sessionSeedPromise) {
		sessionSeedPromise = import("@/components/session-seed");
	}
	return sessionSeedPromise;
}

let pluginModsPromise: Promise<{ plugins: typeof import("@/src/server/plugins"); directory: typeof import("@/src/server/directory") }> | null = null;
function loadPluginBootMods() {
	if (!pluginModsPromise) {
		pluginModsPromise = Promise.all([
			import("@/src/server/plugins"),
			import("@/src/server/directory"),
		]).then(([plugins, directory]) => ({ plugins, directory }));
	}
	return pluginModsPromise;
}

async function resolveRouteBoot(rawPath: string) {
	const { boot, resolveSettings, slotsConfigured } = await loadBootMods();
	const u = new URL(rawPath, "http://127.0.0.1");
	const pathname = u.pathname.length > 1 && u.pathname.endsWith("/") ? u.pathname.slice(0, -1) : u.pathname;

	if (pathname === "/") {
		const record = boot.readSettingsRecord();
		const rendering = resolveSettings(record ?? null).graph.rendering;
		return {
			kind: "home",
			props: {
				modelSeed: boot.firstComposerModelBoot(record?.models),
				initialConfigured: slotsConfigured(record?.models),
				rendering,
			},
		};
	}
	if (pathname === "/settings") {
		return { kind: "redirect", redirect: "/chat/new" };
	}
	if (pathname === "/study-hub") {
		return { kind: "redirect", redirect: \`/activities\${u.search}\` };
	}
	if (pathname === "/chat/new") {
		const record = boot.readSettingsRecord();
		return {
			kind: "chat-new",
			props: {
				modelSeed: boot.firstComposerModelBoot(record?.models),
				initialConfigured: slotsConfigured(record?.models),
				mode: u.searchParams.get("mode") === "practice" ? "practice" : "teach",
				folderId: u.searchParams.get("folderId") ?? null,
			},
		};
	}
	const chatMatch = /^\\/chat\\/([^/]+)$/.exec(pathname);
	if (chatMatch) {
		const id = decodeURIComponent(chatMatch[1]!);
		const chat = boot.getChatBoot(id);
		if (!chat) {
			const replacement = boot.replacementForBoot(id);
			if (replacement) return { kind: "redirect", redirect: \`/chat/\${replacement}?replaced=1\` };
			return { kind: "not-found", notFound: true };
		}
		const record = boot.readSettingsRecord();
		const isArchived = boot.isChatArchivedBoot(id);
		if (!isArchived && !chat.pendingStart) {
			boot.recoverOrphanedWidgetsBoot(id, chat.widgets);
		}
		const inFlight = boot.isTurnRunning(chat.id);
		const seed = await loadSessionSeed();
		const seedJson = seed.serializeSessionSeed({
			messages: boot.projectNativePoseMessagesBoot(chat, inFlight),
			jobs: boot.readDispatchJobStatusesBoot(chat.id),
			modelDisplay: boot.firstComposerModelBoot(record?.models, chat.settings),
			turns: chat.turns,
		});
		return {
			kind: "chat",
			props: {
				chatId: chat.id,
				title: chat.title,
				kind: chat.kind ?? "teach",
				isArchived,
				sourceDocuments: chat.sourceDocuments,
				pendingStart: chat.pendingStart,
				initialTeachingStyleId: chat.teachingStyle?.id,
				initialTeachingStyle: chat.teachingStyle
					? {
							id: chat.teachingStyle.id,
							name: chat.teachingStyle.name,
							...(chat.teachingStyle.requireQuestion !== undefined
								? { requireQuestion: chat.teachingStyle.requireQuestion }
								: {}),
						}
					: undefined,
				initialReferences: chat.references,
				seedJson,
				initialWidgets: chat.widgets,
				initialError: boot.turnFailure(chat.id),
				initialConfigured: slotsConfigured(record?.models),
				initialPrompt: u.searchParams.get("prompt") ?? undefined,
				initiallyInFlight: inFlight,
				initiallyCompacting: boot.compactionInFlightBoot(chat.id),
			},
		};
	}
	if (pathname === "/archive") {
		let initialFolders;
		let initialItems;
		let initialActiveFolders;
		try {
			const { plugins, directory } = await loadPluginBootMods();
			try {
				await plugins.initializePlugins();
			} catch {}
			const archived = directory.directoryService.readArchived();
			initialFolders = archived.archivedFolders;
			initialActiveFolders = archived.activeFolders;
			initialItems = archived.items.map((entry) => {
				if (entry.kind === "workspace" || entry.kind === "plugin-page") return entry;
				const { kind: _k, chatKind, ...rest } = entry;
				return chatKind ? { ...rest, kind: chatKind } : rest;
			});
		} catch {}
		return {
			kind: "archive",
			props: { initialFolders, initialItems, initialActiveFolders },
		};
	}
	const wsMatch = /^\\/workspaces\\/([^/]+)$/.exec(pathname);
	if (wsMatch) {
		const id = decodeURIComponent(wsMatch[1]!);
		let initialWorkspace = null;
		let initialAvailability: unknown = undefined;
		try {
			const { plugins } = await loadPluginBootMods();
			await plugins.initializePlugins();
			const host = await plugins.getPluginHost();
			if (host?.getWorkspace) {
				const result = host.getWorkspace(id);
				initialWorkspace = result.workspace;
				initialAvailability = result.availability;
			}
		} catch (err) {
			if (typeof err === "object" && err !== null && "status" in err && (err as { status: unknown }).status === 404) {
				initialAvailability = "not-found";
			}
		}
		return {
			kind: "workspace",
			props: { workspaceId: id, initialWorkspace, initialAvailability },
		};
	}
	return { kind: "client-only", props: {} };
}

function escapeInlineJson(obj: unknown): string {
	return JSON.stringify(obj).replace(/</g, "\\u003c");
}

function styleObjToCss(vars: Record<string, string>): string {
	return Object.entries(vars)
		.map(([k, v]) => \`\${k}:\${v}\`)
		.join(";");
}

async function renderHtmlShell(reqUrl: URL): Promise<{ status: number; location?: string; html?: string }> {
	const { boot } = await loadBootMods();
	const { appearance, theme, style, vars } = boot.readThemeBoot();
	const routeKey = \`\${reqUrl.pathname}\${reqUrl.search}\`;
	const initialBoot = await resolveRouteBoot(routeKey);
	if ("redirect" in initialBoot && initialBoot.redirect) {
		return { status: 307, location: initialBoot.redirect };
	}
	const html = \`<!DOCTYPE html>
<html lang="en" class="\${theme.mode}" data-style="\${style}" style="\${styleObjToCss(vars)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Learning Harness</title>
  <link rel="stylesheet" href="/_phantom/tailwind.css" />
  <link rel="stylesheet" href="/_phantom/app.css" />
</head>
<body class="min-h-dvh antialiased">
  <div id="root"></div>
  <script>
    window.process = window.process || { env: { NODE_ENV: "production" } };
    window.__PHANTOM_DEV_RELOAD__ = \${DEV_RELOAD ? "true" : "false"};
    window.__PHANTOM_THEME__ = \${escapeInlineJson({ appearance, theme })};
    window.__PHANTOM_INITIAL_BOOT__ = \${escapeInlineJson({ key: routeKey, data: initialBoot })};
  </script>
  <script type="module" src="/_phantom/app.js"></script>
</body>
</html>\`;
	return { status: "notFound" in initialBoot && initialBoot.notFound ? 404 : 200, html };
}

const host = process.env.HOSTNAME || "127.0.0.1";
const port = Number(process.env.PORT || "3000");

const server = http.createServer(async (req, res) => {
	try {
		const url = new URL(req.url ?? "/", \`http://\${host}:\${port}\`);
		const method = (req.method ?? "GET").toUpperCase();

		if (DEV_RELOAD && url.pathname === "/__phantom/dev-events") {
			res.writeHead(200, {
				"content-type": "text/event-stream",
				"cache-control": "no-cache, no-transform",
				connection: "keep-alive",
			});
			res.write(": connected\\n\\n");
			devClients.add(res);
			res.on("close", () => devClients.delete(res));
			return;
		}

		if (DEV_RELOAD && url.pathname === "/__phantom/dev-notify" && method === "POST") {
			const kind = url.searchParams.get("event") === "css" ? "css" : "reload";
			for (const client of devClients) {
				try {
					client.write(\`event: \${kind}\\ndata: 1\\n\\n\`);
				} catch {
					devClients.delete(client);
				}
			}
			res.writeHead(204);
			res.end();
			return;
		}

		if (url.pathname === "/study-hub" || url.pathname === "/study-hub/") {
			applyInstanceHeader(res);
			res.writeHead(308, { location: \`/activities\${url.search}\` });
			res.end();
			return;
		}

		if (url.pathname.startsWith("/_phantom/")) {
			const rel = decodeURIComponent(url.pathname.slice("/_phantom/".length));
			const safe = path.normalize(rel).replace(/^(\\.\\.(\\/|\\\\|$))+/, "");
			if (serveStaticFile(req, res, path.join(PHANTOM_PUBLIC, safe))) return;
			applyInstanceHeader(res);
			res.writeHead(404);
			res.end("Not found");
			return;
		}

		if (url.pathname === "/__phantom/boot") {
			const target = url.searchParams.get("path") ?? "/";
			const data = await resolveRouteBoot(target);
			sendBuffered(req, res, 200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }, JSON.stringify(data));
			return;
		}

		const match = matchRoute(url.pathname);
		if (match) {
			if (match.route.pattern !== "/healthz") {
				await ensureAuthEnv();
			}
			let modPromise = moduleCache.get(match.route.pattern);
			if (!modPromise) {
				modPromise = match.route.load();
				moduleCache.set(match.route.pattern, modPromise);
			}
			const mod = await modPromise;
			let handler = mod[method] as ((r: Request, ctx: { params: Promise<Record<string, string | string[]>> }) => Promise<Response> | Response) | undefined;
			if (typeof handler !== "function" && method === "HEAD") {
				handler = mod.GET as typeof handler;
			}
			if (typeof handler !== "function") {
				applyInstanceHeader(res);
				res.writeHead(405, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: "Method not allowed" }));
				return;
			}
			const ac = new AbortController();
			const onAbort = () => ac.abort();
			const onClose = () => {
				if (!res.writableFinished) ac.abort();
			};
			req.on("aborted", onAbort);
			res.on("close", onClose);
			try {
				const webReq = toWebRequest(req, \`\${host}:\${port}\`, ac.signal);
				const webRes = await handler(webReq, { params: Promise.resolve(match.params) });
				await sendWebResponse(req, res, webRes);
			} finally {
				req.off("aborted", onAbort);
				res.off("close", onClose);
			}
			return;
		}

		if ((method === "GET" || method === "HEAD") && url.pathname !== "/") {
			const rel = decodeURIComponent(url.pathname.slice(1));
			const safe = path.normalize(rel).replace(/^(\\.\\.(\\/|\\\\|$))+/, "");
			for (const pubDir of PUBLIC_CANDIDATES) {
				if (serveStaticFile(req, res, path.join(pubDir, safe))) return;
			}
		}

		if (method === "GET" || method === "HEAD") {
			const rendered = await renderHtmlShell(url);
			if (rendered.location) {
				applyInstanceHeader(res);
				res.writeHead(rendered.status, { location: rendered.location });
				res.end();
				return;
			}
			sendBuffered(req, res, rendered.status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }, rendered.html ?? "");
			return;
		}

		applyInstanceHeader(res);
		res.writeHead(404, { "content-type": "application/json" });
		res.end(JSON.stringify({ error: "Not found" }));
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		if (!res.headersSent) {
			applyInstanceHeader(res);
			res.writeHead(500, { "content-type": "application/json" });
		}
		if (!res.writableEnded) {
			res.end(JSON.stringify({ error: message }));
		}
	}
});

server.listen(port, host, () => {
	console.log(\`[phantom] listening on http://\${host}:\${port} (\${ROUTES.length} API routes + SPA)\`);
});
`;

fs.writeFileSync(path.join(GEN_DIR, "phantom-server.ts"), serverCode.trimStart());

const clientOptions = {
	entryPoints: [path.join(PHANTOM_DIR, "app.tsx")],
	outdir: PUBLIC_DIST,
	entryNames: "app",
	bundle: true,
	splitting: true,
	format: "esm",
	platform: "browser",
	target: ["es2022", "chrome120"],
	jsx: "automatic",
	minify: !WATCH_MODE,
	tsconfig: path.join(REPO, "tsconfig.json"),
	define: {
		"process.env.NODE_ENV": WATCH_MODE ? '"development"' : '"production"',
		"process.env.LH_VERSION": JSON.stringify(pkg.version ?? "0.0.0"),
		"process.env.LH_HOMEPAGE": JSON.stringify(pkg.homepage ?? ""),
	},
	alias: {
		"@": REPO,
		"next/navigation": path.join(SHIMS_DIR, "navigation.tsx"),
		"next/link": path.join(SHIMS_DIR, "link.tsx"),
		"next/dynamic": path.join(SHIMS_DIR, "dynamic.tsx"),
	},
	plugins: [
		{
			name: "browser-node-stub",
			setup(build) {
				build.onResolve({ filter: /^node:/ }, (args) => ({
					path: args.path,
					namespace: "node-stub",
				}));
				build.onLoad({ filter: /.*/, namespace: "node-stub" }, () => ({
					contents: "export function createHash() { throw new Error('node:crypto unavailable in browser'); } export default {};",
					loader: "js",
				}));
			},
		},
	],
	loader: {
		".woff2": "file",
		".woff": "file",
		".ttf": "file",
		".svg": "dataurl",
		".png": "dataurl",
	},
	publicPath: "/_phantom/",
	metafile: true,
	logLevel: "warning",
};

// Build static export map for src/server/index.ts so route handlers import
// concrete leaf modules directly instead of pulling the entire server barrel.
function resolveTsModule(fromFile, specifier) {
	const base = path.resolve(path.dirname(fromFile), specifier);
	for (const candidate of [
		base,
		`${base}.ts`,
		`${base}.tsx`,
		`${base}.mjs`,
		`${base}.cjs`,
		path.join(base, "index.ts"),
	]) {
		if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
	}
	return null;
}

function collectModuleExports(filePath, seen = new Set()) {
	const map = new Map();
	if (seen.has(filePath) || !fs.existsSync(filePath)) return map;
	seen.add(filePath);
	const text = fs.readFileSync(filePath, "utf8");
	const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);

	for (const stmt of sf.statements) {
		if (ts.isExportDeclaration(stmt)) {
			if (stmt.isTypeOnly) continue;
			const spec = stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier) ? stmt.moduleSpecifier.text : null;
			const targetFile = spec ? resolveTsModule(filePath, spec) : filePath;
			if (!targetFile) continue;
			if (!stmt.exportClause) {
				// export * from "./sub"
				for (const [k, v] of collectModuleExports(targetFile, seen)) {
					if (!map.has(k)) map.set(k, v);
				}
			} else if (ts.isNamedExports(stmt.exportClause)) {
				for (const el of stmt.exportClause.elements) {
					if (el.isTypeOnly) continue;
					const exportedName = el.name.text;
					const origName = el.propertyName ? el.propertyName.text : exportedName;
					if (spec) {
						map.set(exportedName, { file: targetFile, origName });
					} else {
						map.set(exportedName, { file: filePath, origName: exportedName });
					}
				}
			}
		} else if (stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
			if (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isEnumDeclaration(stmt)) {
				if (stmt.name) map.set(stmt.name.text, { file: filePath, origName: stmt.name.text });
			} else if (ts.isVariableStatement(stmt)) {
				for (const decl of stmt.declarationList.declarations) {
					if (ts.isIdentifier(decl.name)) {
						map.set(decl.name.text, { file: filePath, origName: decl.name.text });
					}
				}
			}
		}
	}
	return map;
}

const BARREL_MAPS = new Map([
	["@/src/server", collectModuleExports(path.join(REPO, "src", "server", "index.ts"))],
	["@/src/core", collectModuleExports(path.join(REPO, "src", "core", "index.ts"))],
]);

function createServerDebarrelPlugin() {
	const appPrefix = `${APP_DIR}${path.sep}`;
	return {
		name: "phantom-server-debarrel",
		setup(build) {
			build.onLoad({ filter: /\.ts$/ }, (args) => {
				if (!args.path.startsWith(appPrefix)) return null;
				const src = fs.readFileSync(args.path, "utf8");
				if (!src.includes("@/src/server") && !src.includes("@/src/core")) return null;
				const sf = ts.createSourceFile(args.path, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
				const replacements = [];

				for (const stmt of sf.statements) {
					if (!ts.isImportDeclaration(stmt)) continue;
					if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue;
					const barrelSpec = stmt.moduleSpecifier.text;
					const exportMap = BARREL_MAPS.get(barrelSpec);
					if (!exportMap) continue;
					const clause = stmt.importClause;
					if (!clause || clause.isTypeOnly || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue;

					const byFile = new Map();
					const fallback = [];
					for (const el of clause.namedBindings.elements) {
						if (el.isTypeOnly) continue;
						const importedName = el.propertyName ? el.propertyName.text : el.name.text;
						const localName = el.name.text;
						const resolved = exportMap.get(importedName);
						if (!resolved) {
							fallback.push(el.propertyName ? `${importedName} as ${localName}` : localName);
							continue;
						}
						let list = byFile.get(resolved.file);
						if (!list) {
							list = [];
							byFile.set(resolved.file, list);
						}
						list.push(resolved.origName === localName ? localName : `${resolved.origName} as ${localName}`);
					}

					const lines = [];
					for (const [targetFile, specs] of byFile) {
						lines.push(`import { ${specs.join(", ")} } from ${JSON.stringify(targetFile)};`);
					}
					if (fallback.length > 0) {
						lines.push(`import { ${fallback.join(", ")} } from ${JSON.stringify(barrelSpec)};`);
					}
					replacements.push({ start: stmt.getStart(sf), end: stmt.getEnd(), text: lines.join("\n") });
				}

				if (replacements.length === 0) return null;
				let out = src;
				for (let i = replacements.length - 1; i >= 0; i--) {
					const r = replacements[i];
					out = out.slice(0, r.start) + r.text + out.slice(r.end);
				}
				return { contents: out, loader: "ts", resolveDir: path.dirname(args.path) };
			});
		},
	};
}

function precompressStaticAssets() {
	const tPre = performance.now();
	const coreNames = new Set(["app.js", "app.css", "tailwind.css"]);
	let count = 0;
	for (const entry of fs.readdirSync(PUBLIC_DIST, { withFileTypes: true })) {
		if (!entry.isFile()) continue;
		const full = path.join(PUBLIC_DIST, entry.name);
		const buf = fs.readFileSync(full);
		const isCore = coreNames.has(entry.name);
		const isBigChunk = (entry.name.endsWith(".js") || entry.name.endsWith(".css")) && buf.length >= 65536;
		if (!isCore && !isBigChunk) continue;
		if (buf.length < 1024) continue;
		fs.writeFileSync(
			`${full}.br`,
			zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } })
		);
		fs.writeFileSync(`${full}.gz`, zlib.gzipSync(buf, { level: 6 }));
		count++;
	}
	console.log(`[phantom] Pre-compressed ${count} static assets (.br/.gz) in ${Math.round(performance.now() - tPre)}ms`);
}

const serverOptions = {
	entryPoints: { server: path.join(GEN_DIR, "phantom-server.ts") },
	outdir: DIST_DIR,
	bundle: true,
	splitting: true,
	format: "esm",
	platform: "node",
	target: "node24",
	packages: "external",
	tsconfig: path.join(REPO, "tsconfig.json"),
	alias: { "@": REPO },
	plugins: [createServerDebarrelPlugin()],
	banner: {
		js: `import { createRequire as __phantomCreateRequire } from "node:module"; const require = __phantomCreateRequire(import.meta.url);`,
	},
	metafile: true,
	logLevel: "warning",
};

function setupDevLinks() {
	fs.copyFileSync(
		path.join(REPO, "src", "agent", "antigravity-provider.cjs"),
		path.join(DIST_DIR, "antigravity-provider.cjs")
	);
	const dirType = process.platform === "win32" ? "junction" : "dir";
	for (const dirAsset of ["src", "plugins", "core-plugins"]) {
		const srcPath = path.join(REPO, dirAsset);
		const dstPath = path.join(DIST_DIR, dirAsset);
		if (fs.existsSync(srcPath) && !fs.existsSync(dstPath)) {
			fs.symlinkSync(srcPath, dstPath, dirType);
		}
	}
	fs.copyFileSync(path.join(REPO, "package.json"), path.join(DIST_DIR, "package.json"));
}

function packageNameFromSpecifier(spec) {
	if (!spec || spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("node:") || spec.startsWith("@/")) return null;
	const parts = spec.split("/");
	if (spec.startsWith("@") && parts.length >= 2) return `${parts[0]}/${parts[1]}`;
	return parts[0];
}

function collectRuntimeNodeModules(serverMetafile) {
	const roots = new Set([
		"@earendil-works/pi-ai",
		"@earendil-works/pi-agent-core",
		"@cortexkit/antigravity-auth-core",
		"@cortexkit/private-files",
		"pdfjs-dist",
		"@napi-rs/canvas",
		"@resvg/resvg-js",
		"@silvia-odwyer/photon-node",
		"sherpa-onnx-node",
		"puppeteer-core",
		"@puppeteer/browsers",
		"@googleapis/drive",
		"chokidar",
		"p-queue",
		"p-retry",
		"gcp-metadata",
		"json-bigint",
		"bignumber.js",
	]);

	// Add every external bare package imported by the bundled server
	for (const out of Object.values(serverMetafile.outputs)) {
		for (const imp of out.imports ?? []) {
			if (!imp.external) continue;
			const name = packageNameFromSpecifier(imp.path);
			if (name) roots.add(name);
		}
	}

	// Add platform-specific native optional packages
	for (const [scope, prefix] of [
		["@napi-rs", "canvas-"],
		["@resvg", "resvg-js-"],
	]) {
		const scopeDir = path.join(REPO, "node_modules", scope);
		if (fs.existsSync(scopeDir)) {
			for (const entry of fs.readdirSync(scopeDir)) {
				if (entry.startsWith(`${prefix}${process.platform}-${process.arch}`) || (process.platform === "darwin" && entry === `${prefix}darwin-universal`)) {
					roots.add(`${scope}/${entry}`);
				}
			}
		}
	}
	const sherpaPlatform = `sherpa-onnx-${process.platform === "win32" ? "win" : process.platform}-${process.arch}`;
	if (fs.existsSync(path.join(REPO, "node_modules", sherpaPlatform))) {
		roots.add(sherpaPlatform);
	}

	// Exclude build/dev-only packages if accidentally referenced
	const blocked = new Set(["next", "electron", "typescript", "eslint", "tailwindcss", "@tailwindcss/postcss"]);
	for (const b of blocked) roots.delete(b);

	// BFS over package.json dependencies + optionalDependencies
	const visited = new Set();
	const queue = [...roots];
	const nmRoot = path.join(REPO, "node_modules");

	const enqueueManifestDeps = (manifestPath) => {
		try {
			const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
			for (const depMap of [manifest.dependencies, manifest.optionalDependencies]) {
				if (!depMap || typeof depMap !== "object") continue;
				for (const dep of Object.keys(depMap)) {
					if (!visited.has(dep) && !blocked.has(dep)) queue.push(dep);
				}
			}
		} catch {}
	};

	const scanNestedNodeModules = (dir) => {
		const nested = path.join(dir, "node_modules");
		if (!fs.existsSync(nested)) return;
		for (const entry of fs.readdirSync(nested, { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			const full = path.join(nested, entry.name);
			if (entry.name.startsWith("@")) {
				for (const scoped of fs.readdirSync(full, { withFileTypes: true })) {
					if (!scoped.isDirectory()) continue;
					const sub = path.join(full, scoped.name);
					enqueueManifestDeps(path.join(sub, "package.json"));
					scanNestedNodeModules(sub);
				}
			} else {
				enqueueManifestDeps(path.join(full, "package.json"));
				scanNestedNodeModules(full);
			}
		}
	};

	while (queue.length > 0) {
		const pkgName = queue.shift();
		if (!pkgName || visited.has(pkgName) || blocked.has(pkgName)) continue;
		const pkgDir = path.join(nmRoot, ...pkgName.split("/"));
		const pkgJsonPath = path.join(pkgDir, "package.json");
		if (!fs.existsSync(pkgJsonPath)) continue;
		visited.add(pkgName);
		enqueueManifestDeps(pkgJsonPath);
		scanNestedNodeModules(pkgDir);
	}
	return [...visited].sort();
}

function curateStandalonePayload(serverMetafile) {
	const tPack = performance.now();
	const copyTree = (relSrc, relDst = relSrc) => {
		const src = path.join(REPO, relSrc);
		const dst = path.join(DIST_DIR, relDst);
		if (!fs.existsSync(src)) {
			throw new Error(`Required standalone asset missing: ${relSrc}`);
		}
		fs.mkdirSync(path.dirname(dst), { recursive: true });
		fs.cpSync(src, dst, { recursive: true });
	};

	// Ensure core-plugins & plugin-authoring exist
	if (!fs.existsSync(path.join(REPO, "core-plugins"))) {
		const r = spawnSync("npm", ["run", "plugins:build-core"], { cwd: REPO, stdio: "inherit", shell: process.platform === "win32" });
		if (r.status !== 0) throw new Error("npm run plugins:build-core failed");
	}
	if (!fs.existsSync(path.join(REPO, "public", "plugin-authoring", "learnharness-plugins.zip"))) {
		const r = spawnSync("npm", ["run", "plugins:build-authoring"], { cwd: REPO, stdio: "inherit", shell: process.platform === "win32" });
		if (r.status !== 0) throw new Error("npm run plugins:build-authoring failed");
	}

	// Minimal runtime package.json
	fs.writeFileSync(
		path.join(DIST_DIR, "package.json"),
		JSON.stringify(
			{
				name: pkg.name,
				version: pkg.version,
				type: "module",
				private: true,
				homepage: pkg.homepage,
			},
			null,
			2
		) + "\n"
	);

	// Copy static + worker + prompt runtime assets
	copyTree("public");
	copyTree("core-plugins");
	copyTree("scripts/plugin-loader.cjs");
	fs.copyFileSync(
		path.join(REPO, "src", "agent", "antigravity-provider.cjs"),
		path.join(DIST_DIR, "antigravity-provider.cjs")
	);
	copyTree("src/agent/antigravity-provider.cjs");
	copyTree("src/agent/system-prompt.md");
	copyTree("src/agent/prompts");
	copyTree("src/agent/image-processing");
	copyTree("src/server/session-query/worker.cjs");
	copyTree("src/server/session-query/sqlite.cjs");
	copyTree("src/server/session-query/grep.cjs");
	copyTree("src/server/local-stt/worker.cjs");
	copyTree("src/server/local-stt/split.cjs");

	// Copy pruned runtime node_modules closure
	const packages = collectRuntimeNodeModules(serverMetafile);
	const nmDst = path.join(DIST_DIR, "node_modules");
	fs.mkdirSync(nmDst, { recursive: true });
	const skipDirNames = new Set(["test", "tests", "__tests__", "docs", "example", "examples"]);
	for (const pkgName of packages) {
		const src = path.join(REPO, "node_modules", ...pkgName.split("/"));
		const dst = path.join(nmDst, ...pkgName.split("/"));
		fs.mkdirSync(path.dirname(dst), { recursive: true });
		fs.cpSync(src, dst, {
			recursive: true,
			filter: (filePath) => {
				if (filePath.endsWith(".map")) return false;
				const rel = path.relative(src, filePath);
				if (!rel) return true;
				const parts = rel.split(path.sep);
				return !parts.some((p) => skipDirNames.has(p));
			},
		});
	}

	// Safety guards matching scripts/build-server.mjs
	for (const forbidden of ["data", "auth.json", ".env", ".env.local", path.join("node_modules", "electron"), path.join("node_modules", "next")]) {
		if (fs.existsSync(path.join(DIST_DIR, forbidden))) {
			throw new Error(`REFUSING: standalone contains forbidden entry: ${forbidden}`);
		}
	}

	console.log(`[phantom] Standalone payload curated in ${Math.round(performance.now() - tPack)}ms (${packages.length} runtime packages) -> ${DIST_DIR}`);
}

if (WATCH_MODE) {
	const notifyUrl = process.env.PHANTOM_DEV_URL;
	const notify = (event) => {
		if (!notifyUrl) return;
		fetch(`${notifyUrl}/__phantom/dev-notify?event=${event}`, { method: "POST" }).catch(() => {});
	};

	const clientCtx = await esbuild.context({
		...clientOptions,
		plugins: [
			...clientOptions.plugins,
			{
				name: "phantom-client-notify",
				setup(build) {
					build.onEnd((result) => {
						if (result.errors.length === 0) {
							console.log(`[phantom:watch] client rebuilt (${new Date().toLocaleTimeString()})`);
							notify("reload");
						}
					});
				},
			},
		],
	});
	const serverCtx = await esbuild.context({
		...serverOptions,
		plugins: [
			...serverOptions.plugins,
			{
				name: "phantom-server-notify",
				setup(build) {
					build.onEnd((result) => {
						if (result.errors.length === 0) {
							console.log(`[phantom:watch] server rebuilt (${new Date().toLocaleTimeString()})`);
						}
					});
				},
			},
		],
	});

	await clientCtx.rebuild();
	await serverCtx.rebuild();
	setupDevLinks();
	await clientCtx.watch();
	await serverCtx.watch();

	let cssTimer = null;
	const scheduleCss = () => {
		if (cssTimer) clearTimeout(cssTimer);
		cssTimer = setTimeout(async () => {
			try {
				await buildCss();
				notify("css");
			} catch (err) {
				console.error("[phantom:watch] CSS rebuild failed:", err);
			}
		}, 150);
	};
	for (const watchDir of [path.join(REPO, "app"), path.join(REPO, "components")]) {
		fs.watch(watchDir, { recursive: true }, (_ev, file) => {
			if (file && (file.endsWith(".css") || file.endsWith(".tsx") || file.endsWith(".ts"))) {
				scheduleCss();
			}
		});
	}
	console.log("[phantom:watch] watching client, server, and Tailwind CSS...");
} else {
	const tClient = performance.now();
	const clientResult = await esbuild.build(clientOptions);
	const clientBytes = Object.values(clientResult.metafile.outputs).reduce((s, o) => s + o.bytes, 0);
	console.log(
		`[phantom] Client SPA built in ${Math.round(performance.now() - tClient)}ms (${Object.keys(clientResult.metafile.outputs).length} chunks, ${(clientBytes / 1024).toFixed(1)} KB total)`
	);
	precompressStaticAssets();

	const tSrv = performance.now();
	const srvResult = await esbuild.build(serverOptions);
	console.log(`[phantom] Server built in ${Math.round(performance.now() - tSrv)}ms (${Object.keys(srvResult.metafile.outputs).length} chunks)`);

	if (STANDALONE_MODE) {
		curateStandalonePayload(srvResult.metafile);
	} else {
		setupDevLinks();
	}
}
