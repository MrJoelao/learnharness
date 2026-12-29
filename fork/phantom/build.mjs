import * as fs from "node:fs";
import * as path from "node:path";
import * as esbuild from "esbuild";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";

const PHANTOM_DIR = import.meta.dirname;
const REPO = path.resolve(PHANTOM_DIR, "../..");
const APP_DIR = path.join(REPO, "app");
const BUILD_ROOT = path.join(REPO, "dist", "phantom");
const GEN_DIR = path.join(BUILD_ROOT, "generated");
const DIST_DIR = path.join(BUILD_ROOT, "out");
const PUBLIC_DIST = path.join(DIST_DIR, "public");
const SHIMS_DIR = path.join(PHANTOM_DIR, "next-shims");

fs.mkdirSync(GEN_DIR, { recursive: true });
fs.rmSync(DIST_DIR, { recursive: true, force: true });
fs.mkdirSync(PUBLIC_DIST, { recursive: true });

// 1. Compile Tailwind v4 CSS + KaTeX CSS
const tCss = performance.now();
const globalsCss = fs.readFileSync(path.join(REPO, "app", "globals.css"), "utf-8");
const katexCss = fs.readFileSync(path.join(REPO, "node_modules", "katex", "dist", "katex.min.css"), "utf-8");
const fixedKatexCss = katexCss.replace(/url\(fonts\//g, "url(/_phantom/katex-fonts/");
const cssResult = await postcss([tailwindcss({ base: REPO })]).process(globalsCss, {
	from: path.join(REPO, "app", "globals.css"),
});
fs.writeFileSync(path.join(PUBLIC_DIST, "tailwind.css"), fixedKatexCss + "\n" + cssResult.css);
fs.symlinkSync(
	path.join(REPO, "node_modules", "katex", "dist", "fonts"),
	path.join(PUBLIC_DIST, "katex-fonts"),
	process.platform === "win32" ? "junction" : "dir"
);
console.log(`[phantom] CSS compiled in ${Math.round(performance.now() - tCss)}ms (${(Buffer.byteLength(cssResult.css) / 1024).toFixed(1)} KB)`);

// 2. Build React Client SPA bundle with esbuild
const tClient = performance.now();
const clientResult = await esbuild.build({
	entryPoints: [path.join(PHANTOM_DIR, "app.tsx")],
	outdir: PUBLIC_DIST,
	entryNames: "app",
	bundle: true,
	splitting: true,
	format: "esm",
	platform: "browser",
	target: ["es2022", "chrome120"],
	jsx: "automatic",
	minify: true,
	tsconfig: path.join(REPO, "tsconfig.json"),
	define: {
		"process.env.NODE_ENV": '"production"',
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
});
const clientBytes = Object.values(clientResult.metafile.outputs).reduce((s, o) => s + o.bytes, 0);
console.log(
	`[phantom] Client SPA built in ${Math.round(performance.now() - tClient)}ms (${Object.keys(clientResult.metafile.outputs).length} chunks, ${(clientBytes / 1024).toFixed(1)} KB total)`
);

// 3. Discover all upstream API/healthz routes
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

// 4. Generate Phantom Server
const serverCode = `
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { ROUTES } from "./routes-manifest.ts";

const DIST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PHANTOM_PUBLIC = path.join(DIST_DIR, "public");
const REPO_ROOT = path.resolve(DIST_DIR, "../../..");
const REPO_PUBLIC = path.join(REPO_ROOT, "public");

const MIME: Record<string, string> = {
	".js": "application/javascript; charset=utf-8",
	".mjs": "application/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".html": "text/html; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".webp": "image/webp",
	".ico": "image/x-icon",
	".woff2": "font/woff2",
	".woff": "font/woff",
	".ttf": "font/ttf",
};

const moduleCache = new Map<string, Promise<Record<string, unknown>>>();

function matchRoute(pathname: string) {
	const clean = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
	for (const route of ROUTES) {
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

function toWebRequest(req: http.IncomingMessage, host: string): Request {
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
	const init: RequestInit & { duplex?: string } = { method, headers };
	if (hasBody) {
		init.body = Readable.toWeb(req) as unknown as BodyInit;
		init.duplex = "half";
	}
	return new Request(url, init);
}

async function sendWebResponse(res: http.ServerResponse, webRes: Response) {
	const headersObj: Record<string, string | string[]> = {};
	webRes.headers.forEach((value, key) => {
		const existing = headersObj[key];
		if (existing === undefined) headersObj[key] = value;
		else if (Array.isArray(existing)) existing.push(value);
		else headersObj[key] = [existing, value];
	});
	res.writeHead(webRes.status, headersObj);
	if (!webRes.body) {
		res.end();
		return;
	}
	const nodeStream = Readable.fromWeb(webRes.body as unknown as import("node:stream/web").ReadableStream);
	await new Promise<void>((resolve, reject) => {
		nodeStream.on("error", reject);
		res.on("close", resolve);
		res.on("finish", resolve);
		nodeStream.pipe(res);
	});
}

function serveStaticFile(res: http.ServerResponse, filePath: string): boolean {
	if (!fs.existsSync(filePath)) return false;
	const stat = fs.statSync(filePath);
	if (!stat.isFile()) return false;
	const ext = path.extname(filePath).toLowerCase();
	res.writeHead(200, {
		"content-type": MIME[ext] ?? "application/octet-stream",
		"content-length": String(stat.size),
		"cache-control": ext === ".js" || ext === ".css" || ext === ".woff2" ? "public, max-age=3600" : "no-cache",
	});
	fs.createReadStream(filePath).pipe(res);
	return true;
}

let bootModsPromise: Promise<{ boot: typeof import("@/src/server/boot"); core: typeof import("@/src/core"); server: typeof import("@/src/server"); seed: typeof import("@/components/session-seed") }> | null = null;
function loadBootMods() {
	if (!bootModsPromise) {
		bootModsPromise = Promise.all([
			import("@/src/server/boot"),
			import("@/src/core"),
			import("@/src/server"),
			import("@/components/session-seed"),
		]).then(([boot, core, server, seed]) => ({ boot, core, server, seed }));
	}
	return bootModsPromise;
}

async function resolveRouteBoot(rawPath: string) {
	const { boot, core, server, seed } = await loadBootMods();
	const u = new URL(rawPath, "http://127.0.0.1");
	const pathname = u.pathname.length > 1 && u.pathname.endsWith("/") ? u.pathname.slice(0, -1) : u.pathname;

	if (pathname === "/") {
		const record = boot.readSettingsRecord();
		const rendering = core.resolveSettings(record ?? null).graph.rendering;
		return {
			kind: "home",
			props: {
				modelSeed: boot.firstComposerModelBoot(record?.models),
				initialConfigured: core.slotsConfigured(record?.models),
				rendering,
			},
		};
	}
	if (pathname === "/settings") {
		return { kind: "redirect", redirect: "/chat/new" };
	}
	if (pathname === "/chat/new") {
		const record = boot.readSettingsRecord();
		return {
			kind: "chat-new",
			props: {
				modelSeed: boot.firstComposerModelBoot(record?.models),
				initialConfigured: core.slotsConfigured(record?.models),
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
				initialConfigured: core.slotsConfigured(record?.models),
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
			try {
				await server.initializePlugins();
			} catch {}
			const archived = server.directoryService.readArchived();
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
			await server.initializePlugins();
			const host = await server.getPluginHost();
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
  <title>Learning Harness (Phantom)</title>
  <link rel="stylesheet" href="/_phantom/tailwind.css" />
  <link rel="stylesheet" href="/_phantom/app.css" />
</head>
<body class="min-h-dvh antialiased">
  <div id="root"></div>
  <script>
    window.process = window.process || { env: { NODE_ENV: "production" } };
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

		if (url.pathname.startsWith("/_phantom/")) {
			const rel = decodeURIComponent(url.pathname.slice("/_phantom/".length));
			const safe = path.normalize(rel).replace(/^(\\.\\.(\\/|\\\\|$))+/, "");
			if (serveStaticFile(res, path.join(PHANTOM_PUBLIC, safe))) return;
			res.writeHead(404);
			res.end("Not found");
			return;
		}

		if (url.pathname === "/__phantom/boot") {
			const target = url.searchParams.get("path") ?? "/";
			const data = await resolveRouteBoot(target);
			res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
			res.end(JSON.stringify(data));
			return;
		}

		const match = matchRoute(url.pathname);
		if (match) {
			let modPromise = moduleCache.get(match.route.pattern);
			if (!modPromise) {
				modPromise = match.route.load();
				moduleCache.set(match.route.pattern, modPromise);
			}
			const mod = await modPromise;
			const method = (req.method ?? "GET").toUpperCase();
			const handler = mod[method] as ((r: Request, ctx: { params: Promise<Record<string, string | string[]>> }) => Promise<Response> | Response) | undefined;
			if (typeof handler !== "function") {
				res.writeHead(405, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: "Method not allowed" }));
				return;
			}
			const webReq = toWebRequest(req, \`\${host}:\${port}\`);
			const webRes = await handler(webReq, { params: Promise.resolve(match.params) });
			await sendWebResponse(res, webRes);
			return;
		}

		if (req.method === "GET" && url.pathname !== "/") {
			const rel = decodeURIComponent(url.pathname.slice(1));
			const safe = path.normalize(rel).replace(/^(\\.\\.(\\/|\\\\|$))+/, "");
			if (serveStaticFile(res, path.join(REPO_PUBLIC, safe))) return;
		}

		if (req.method === "GET") {
			const rendered = await renderHtmlShell(url);
			if (rendered.location) {
				res.writeHead(rendered.status, { location: rendered.location });
				res.end();
				return;
			}
			res.writeHead(rendered.status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
			res.end(rendered.html);
			return;
		}

		res.writeHead(404, { "content-type": "application/json" });
		res.end(JSON.stringify({ error: "Not found" }));
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		if (!res.headersSent) {
			res.writeHead(500, { "content-type": "application/json" });
		}
		res.end(JSON.stringify({ error: message }));
	}
});

server.listen(port, host, () => {
	console.log(\`[phantom] listening on http://\${host}:\${port} (\${ROUTES.length} API routes + SPA)\`);
});
`;

fs.writeFileSync(path.join(GEN_DIR, "phantom-server.ts"), serverCode.trimStart());

const tSrv = performance.now();
const srvResult = await esbuild.build({
	entryPoints: [path.join(GEN_DIR, "phantom-server.ts")],
	outdir: DIST_DIR,
	bundle: true,
	splitting: true,
	format: "esm",
	platform: "node",
	target: "node24",
	packages: "external",
	tsconfig: path.join(REPO, "tsconfig.json"),
	alias: { "@": REPO },
	banner: {
		js: `import { createRequire as __phantomCreateRequire } from "node:module"; const require = __phantomCreateRequire(import.meta.url);`,
	},
	metafile: true,
	logLevel: "warning",
});
fs.copyFileSync(
	path.join(REPO, "src", "agent", "antigravity-provider.cjs"),
	path.join(DIST_DIR, "antigravity-provider.cjs")
);
const dirType = process.platform === "win32" ? "junction" : "dir";
for (const dirAsset of ["src", "plugins"]) {
	fs.symlinkSync(path.join(REPO, dirAsset), path.join(DIST_DIR, dirAsset), dirType);
}
fs.copyFileSync(path.join(REPO, "package.json"), path.join(DIST_DIR, "package.json"));
console.log(`[phantom] Server built in ${Math.round(performance.now() - tSrv)}ms (${Object.keys(srvResult.metafile.outputs).length} chunks)`);
