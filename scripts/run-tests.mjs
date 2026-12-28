#!/usr/bin/env node
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as module from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { computeGlobalSalt, computeTestFileHash, readTestCache, shouldUseTestCache, writeTestCache } from "./lib/test-cache.mjs";
import { normalizeConcurrency, oomMessage, parseMemoryMax, probeScope, stopScope, takeScopeResult, wrapCommand } from "./lib/test-memory-cap.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

process.env.NODE_ENV = "test";
if (!process.env.NODE_V8_COVERAGE && !process.argv.includes("--experimental-test-coverage") && !process.env.NODE_OPTIONS?.includes("--experimental-test-coverage")) {
	process.env.NODE_COMPILE_CACHE ??= path.join(os.tmpdir(), "learnharness-node-compile-cache");
}

// 2. Ensure reasonable heap size for V8 workers (2GB per worker prevents delayed GC ballooning)
const existingNodeOptions = process.env.NODE_OPTIONS || "";
if (!existingNodeOptions.includes("--max-old-space-size")) {
	process.env.NODE_OPTIONS = `${existingNodeOptions} --max-old-space-size=2048`.trim();
}

// 3. Concurrency control: default to 2 workers to prevent CPU fan noise and keep RAM usage under ~3GB.
// Resolved once; exactly one --test-concurrency flag is forwarded, so the memory cap and the runner agree.
const { concurrency: effectiveConcurrency, args: rawArgs } = normalizeConcurrency(process.argv.slice(2), process.env.TEST_CONCURRENCY);

// Full suites share one per-user lock, including across independent checkouts.
if (process.platform === "linux" && !process.env.LH_TEST_FULL_LOCKED && !rawArgs.some((arg) => !arg.startsWith("-"))) {
	const lockDir = path.join(os.homedir(), ".cache", "learnharness");
	fs.mkdirSync(lockDir, { recursive: true, mode: 0o700 });
	console.error("run-tests: waiting for the per-user full-suite lock");
	let queued;
	for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => queued?.kill(signal));
	queued = spawn("flock", ["--no-fork", path.join(lockDir, "full-suite.lock"), process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
		stdio: "inherit",
		env: { ...process.env, LH_TEST_FULL_LOCKED: "1" },
	});
	queued.on("error", (error) => { console.error(`run-tests: cannot acquire full-suite lock: ${error.message}`); process.exit(1); });
	queued.on("exit", (code, signal) => process.exit(signal ? 128 + (os.constants.signals[signal] ?? 1) : code ?? 1));
} else {

// Create the isolated directory only after acquiring the full-suite lock.
const ownTemp = !process.env.LH_DATA_DIR;
const dataDir = process.env.LH_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "lh-test-data-"));
process.env.LH_DATA_DIR = dataDir;

// 4. Test timeout: default to 30s to prevent hung tests from blocking indefinitely
const DEFAULT_TIMEOUT_MS = 30000;
const hasTimeoutArg = rawArgs.some((arg) => arg.startsWith("--test-timeout"));
const timeoutMs = process.env.TEST_TIMEOUT || DEFAULT_TIMEOUT_MS;

const forwardArgs = [`--test-concurrency=${effectiveConcurrency}`];
if (!hasTimeoutArg) {
	forwardArgs.push(`--test-timeout=${timeoutMs}`);
}

const fileArgs = [];
for (const arg of rawArgs) {
	if (arg === "--cache" || arg === "--no-cache") continue;
	if (arg.startsWith("-")) {
		forwardArgs.push(arg);
	} else {
		fileArgs.push(arg);
	}
}
const useTestCache = shouldUseTestCache({ env: process.env, args: rawArgs, explicitFiles: fileArgs.length > 0 });

let selectedFiles;
if (fileArgs.length === 0) {
	const testDir = path.join(ROOT, "tests");
	selectedFiles = fs
		.readdirSync(testDir)
		.filter((f) => f.endsWith(".test.ts") || f.endsWith(".test.tsx"))
		.sort()
		.map((f) => path.join("tests", f));
} else {
	selectedFiles = fileArgs;
}

const cachePath = path.join(ROOT, ".cache", "test-cache-v1.json");
let cacheEntries = null;
let computedHashes = null;
if (useTestCache) {
	cacheEntries = readTestCache(cachePath);
	computedHashes = new Map();
	const shared = { fileCache: new Map(), depsCache: new Map(), globalSalt: computeGlobalSalt(ROOT) };
	const uncached = [];
	for (const rel of selectedFiles) {
		const h = computeTestFileHash(ROOT, rel, shared);
		computedHashes.set(rel, h);
		if (cacheEntries[rel] !== h) uncached.push(rel);
	}
	const skippedCached = selectedFiles.length - uncached.length;
	if (uncached.length === 0) {
		console.log(`[test-cache] all ${selectedFiles.length} test file(s) up-to-date (cached)`);
		if (ownTemp) {
			try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
		}
		process.exit(0);
	}
	if (skippedCached > 0) {
		console.log(`[test-cache] ${skippedCached} cached, running ${uncached.length} changed test file(s)`);
	}
	selectedFiles = uncached;
}
forwardArgs.push(...selectedFiles);

// Run the CLI through node: `.bin/tsx` is a POSIX shim that fails with ENOENT on Windows.
const tsxCli = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");

let cleanedUp = !ownTemp;
function cleanup() {
	if (cleanedUp) return;
	cleanedUp = true;
	try {
		fs.rmSync(dataDir, { recursive: true, force: true });
	} catch {
		/* ignore cleanup failures on shutdown */
	}
}

process.on("exit", () => {
	cleanup();
});

// Keeps failing assert.* calls on DOM nodes from inspecting the whole document graph.
const domSafeAssert = pathToFileURL(path.join(ROOT, "tests", "support", "dom-safe-assert.ts")).href;

// Prefer Node's synchronous module.registerHooks + esbuild cache (~4.4x faster process boot than tsx).
// Fall back to tsx when LH_USE_TSX=1 or on runtimes without registerHooks.
const useFastLoader = process.env.LH_USE_TSX !== "1" && typeof module.registerHooks === "function";
const fastLoader = pathToFileURL(path.join(ROOT, "scripts", "lib", "fast-ts-loader.mjs")).href;
const nodeArgs = useFastLoader
	? ["--import", fastLoader, "--import", domSafeAssert, "--test", ...forwardArgs]
	: [tsxCli, "--import", domSafeAssert, "--test", ...forwardArgs];

// 5. Hard memory backstop (Linux): the V8 heap cap above does not cover off-heap allocations.
let command = process.execPath;
let commandArgs = nodeArgs;
const { cap: memoryCap, invalid: capInvalid } = parseMemoryMax(process.env.TEST_MEMORY_MAX, effectiveConcurrency);
let activeCap = null;
let scopeUnit = null;
if (process.platform === "linux" && memoryCap) {
	if (capInvalid) {
		console.error(`run-tests: ignoring invalid TEST_MEMORY_MAX=${process.env.TEST_MEMORY_MAX} (need at least 256M), using ${memoryCap}`);
	}
	if (probeScope(memoryCap)) {
		scopeUnit = `lh-tests-${process.pid}`;
		({ command, args: commandArgs } = wrapCommand(memoryCap, process.execPath, nodeArgs, scopeUnit));
		activeCap = memoryCap;
	} else {
		console.error("run-tests: systemd user scope unavailable, running without a memory cap");
	}
}

const child = spawn(command, commandArgs, {
	cwd: ROOT,
	stdio: "inherit",
	env: process.env,
});

// Stop the whole scope (or the bare child) on SIGINT/SIGTERM, then exit once it is gone.
let pendingSignal = null;
let killTimer = null;
function forward(signal) {
	if (pendingSignal) return;
	pendingSignal = signal;
	if (scopeUnit) stopScope(scopeUnit);
	else child.kill(signal);
	killTimer = setTimeout(() => child.kill("SIGKILL"), 5000);
	killTimer.unref();
}
process.on("SIGINT", () => forward("SIGINT"));
process.on("SIGTERM", () => forward("SIGTERM"));

child.on("exit", (code, signal) => {
	if (killTimer) clearTimeout(killTimer);
	const failed = Boolean(signal) || (code ?? 0) !== 0;
	const scopeResult = scopeUnit ? takeScopeResult(scopeUnit) : null;
	if (useTestCache && !failed && cacheEntries && computedHashes) {
		for (const rel of selectedFiles) {
			const h = computedHashes.get(rel);
			if (h) cacheEntries[rel] = h;
		}
		try {
			writeTestCache(cachePath, cacheEntries);
		} catch {
			/* ignore cache write failures */
		}
	}
	cleanup();
	if (pendingSignal) process.exit(128 + (os.constants.signals[pendingSignal] ?? 1));
	// Only the cgroup OOM killer counts; a plain SIGKILL or exit 137 is not a memory-cap kill.
	if (activeCap && failed && scopeResult === "oom-kill") {
		console.error(oomMessage(activeCap, effectiveConcurrency));
		process.exit(137);
	}
	if (signal) {
		process.exit(128 + (os.constants.signals[signal] ?? 1));
	}
	process.exit(code ?? 0);
});
}
