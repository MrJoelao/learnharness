#!/usr/bin/env node
/**
 * Phantom Next.js launcher (zero Next.js runtime).
 *
 * Usage:
 *   node fork/phantom/run.mjs              # Auto-builds if needed, launches Electron desktop app
 *   node fork/phantom/run.mjs --watch      # Dev watch mode (auto-rebuild + live reload)
 *   node fork/phantom/run.mjs --standalone # Build & launch self-contained Electron standalone payload
 *   node fork/phantom/run.mjs --sandbox    # Launches with isolated temporary LH_DATA_DIR
 *   node fork/phantom/run.mjs --browser    # Runs server only and prints http://127.0.0.1:<port>
 *   node fork/phantom/run.mjs --rebuild    # Force rebuild before starting
 *   node fork/phantom/run.mjs --port 3456  # Bind to a specific port
 */
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

const PHANTOM_DIR = import.meta.dirname;
const REPO = path.resolve(PHANTOM_DIR, "../..");
const BUILD_SCRIPT = path.join(PHANTOM_DIR, "build.mjs");
const ELECTRON_BIN = path.join(
	REPO,
	"node_modules",
	".bin",
	process.platform === "win32" ? "electron.cmd" : "electron"
);

const args = process.argv.slice(2);
const browserOnly = args.includes("--browser");
const sandbox = args.includes("--sandbox");
const rebuild = args.includes("--rebuild");
const watchMode = args.includes("--watch");
const standaloneMode = args.includes("--standalone");
const portIdx = args.indexOf("--port");
const explicitPort = portIdx >= 0 ? Number(args[portIdx + 1]) : 0;

const SERVER_DIR = path.join(REPO, "dist", "phantom", standaloneMode ? "standalone" : "out");
const SERVER_ENTRY = path.join(SERVER_DIR, "server.js");

if (rebuild || !fs.existsSync(SERVER_ENTRY)) {
	console.log(`[phantom] building ${standaloneMode ? "standalone payload" : "SPA + API routes"}...`);
	const buildArgs = [BUILD_SCRIPT, ...(standaloneMode ? ["--standalone"] : [])];
	const res = spawnSync(process.execPath, buildArgs, { cwd: REPO, stdio: "inherit" });
	if (res.status !== 0) process.exit(res.status ?? 1);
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

function waitForHealthz(url, child, timeoutMs = 15000) {
	const deadline = performance.now() + timeoutMs;
	return new Promise((resolve, reject) => {
		const poll = () => {
			if (child.exitCode !== null) {
				reject(new Error(`Phantom server exited early (${child.exitCode})`));
				return;
			}
			if (performance.now() > deadline) {
				reject(new Error("Timed out waiting for Phantom server /healthz"));
				return;
			}
			const req = http.get(`${url}/healthz`, (res) => {
				res.resume();
				if (res.statusCode === 204 || res.statusCode === 200) resolve();
				else setTimeout(poll, 10);
			});
			req.on("error", () => setTimeout(poll, 10));
		};
		poll();
	});
}

const port = explicitPort || (await freePort());
const url = `http://127.0.0.1:${port}`;

let sandboxDir = null;
const env = {
	...process.env,
	NODE_ENV: watchMode ? "development" : "production",
	HOSTNAME: "127.0.0.1",
	PORT: String(port),
	...(watchMode ? { PHANTOM_DEV_RELOAD: "1" } : {}),
};

if (sandbox) {
	sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-phantom-sandbox-"));
	env.LH_DATA_DIR = path.join(sandboxDir, "data");
	env.LH_AUTH_FILE = path.join(sandboxDir, "auth.json");
	fs.mkdirSync(env.LH_DATA_DIR, { recursive: true });
	fs.writeFileSync(env.LH_AUTH_FILE, "{}\n");
	console.log(`[phantom] sandbox mode: ${sandboxDir}`);
}

const t0 = performance.now();
const serverChild = spawn(process.execPath, ["--optimize-for-size", SERVER_ENTRY], {
	cwd: standaloneMode ? SERVER_DIR : REPO,
	env,
	stdio: "inherit",
});

let watchChild = null;
if (watchMode && !standaloneMode) {
	watchChild = spawn(process.execPath, [BUILD_SCRIPT, "--watch"], {
		cwd: REPO,
		env: { ...env, PHANTOM_DEV_URL: url },
		stdio: "inherit",
	});
}

const cleanup = () => {
	if (watchChild && watchChild.exitCode === null) watchChild.kill("SIGTERM");
	if (serverChild.exitCode === null) serverChild.kill("SIGTERM");
	if (sandboxDir) {
		try {
			fs.rmSync(sandboxDir, { recursive: true, force: true });
		} catch {}
	}
};
process.on("SIGINT", () => {
	cleanup();
	process.exit(0);
});
process.on("SIGTERM", () => {
	cleanup();
	process.exit(0);
});

await waitForHealthz(url, serverChild);
console.log(`[phantom] server ready at ${url} in ${Math.round(performance.now() - t0)}ms`);

if (browserOnly) {
	console.log(`[phantom] open ${url} in your browser (Ctrl+C to stop)`);
} else {
	console.log(`[phantom] launching Electron desktop window -> ${url}`);
	const electronChild = spawn(ELECTRON_BIN, [REPO], {
		cwd: REPO,
		env: { ...env, LH_DEV_URL: url },
		stdio: "inherit",
		shell: process.platform === "win32",
	});
	electronChild.on("exit", (code) => {
		cleanup();
		process.exit(code ?? 0);
	});
}
