// Lifecycle of an isolated LearnHarness dev instance (scratch dir, lock, process tree, next-env.d.ts).
// Used by scripts/ui/cli.mjs; the environment comes from scripts/isolated-env.mjs.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedEnv } from "../isolated-env.mjs";
import { seedProfile } from "./profiles.mjs";
import { installBundles, planBundles, stageBundles } from "./local-plugins.mjs";
import { SAMPLE_MODES, seedSampleModes } from "./sample-modes.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const RESERVED_PORTS = [3000, 3001, 3002, 3003, 3004];
export const FIRST_PORT = 3105;
export const SCRATCH_PREFIX = "lh-run.";
const LOCK_NAME = "lh-ui-instance.json";
const STOP_GRACE_MS = 10_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @typedef {{ pid: number, scratch: string, port: number | null, restarting?: boolean }} LockRecord
 * @typedef {{ port: number, url: string, scratch: string, pid: number, plugins: string[] }} Instance
 */

// ---- ports -----------------------------------------------------------------

/** @param {number} port @param {string} host @returns {Promise<boolean>} */
function connects(port, host) {
	return new Promise((resolve) => {
		const socket = net.connect({ port, host });
		socket.setTimeout(1000);
		socket.once("connect", () => (socket.destroy(), resolve(true)));
		socket.once("error", () => resolve(false));
		socket.once("timeout", () => (socket.destroy(), resolve(false)));
	});
}

/**
 * `next dev -H localhost` may bind only ::1, so probe both stacks.
 * @param {number} port
 * @returns {Promise<boolean>}
 */
export async function isPortBusy(port) {
	return (await connects(port, "127.0.0.1")) || (await connects(port, "::1"));
}

/**
 * First usable port at or after `start`, skipping reserved and busy ones.
 * @param {{ start?: number, isBusy?: (port: number) => Promise<boolean>, reserved?: number[] }} [options]
 * @returns {Promise<number>}
 */
export async function pickFreePort({ start = FIRST_PORT, isBusy = isPortBusy, reserved = RESERVED_PORTS } = {}) {
	for (let port = start; port <= 65535; port++) {
		if (!reserved.includes(port) && !(await isBusy(port))) return port;
	}
	throw new Error(`no free port from ${start}`);
}

/**
 * Validate an explicit `--port`; throws a clear message when unusable.
 * @param {number} port
 * @param {{ isBusy?: (port: number) => Promise<boolean>, reserved?: number[] }} [options]
 */
export async function assertPortUsable(port, { isBusy = isPortBusy, reserved = RESERVED_PORTS } = {}) {
	if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`invalid port ${port}`);
	if (reserved.includes(port)) throw new Error(`port ${port} is reserved (3000-3004 belong to standing instances)`);
	if (await isBusy(port)) throw new Error(`port ${port} is already in use`);
}

// ---- one instance per checkout (lock file in the git dir) --------------------

/** @param {number} pid */
export function isPidAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return /** @type {NodeJS.ErrnoException} */ (error).code === "EPERM";
	}
}

export function lockPath(root = ROOT) {
	const gitDir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: root, encoding: "utf8" }).trim();
	return path.join(gitDir, LOCK_NAME);
}

/** @param {string} file @returns {LockRecord | null} */
export function readLock(file) {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return null;
	}
}

/**
 * Take the per-checkout lock. A lock whose holder is dead is stale and replaced.
 * @param {string} file
 * @param {LockRecord} record
 * @param {(pid: number) => boolean} [alive]
 */
export function acquireLock(file, record, alive = isPidAlive) {
	const held = readLock(file);
	if (held && alive(held.pid)) {
		const where = held.port ? ` on port ${held.port}` : "";
		throw new Error(
			`an isolated instance is already running in this checkout (pid ${held.pid}${where}, ${held.scratch}); stop it first`,
		);
	}
	fs.rmSync(file, { force: true });
	fs.writeFileSync(file, JSON.stringify(record), { flag: "wx" });
}

/** @param {string} file @param {LockRecord} record */
export function updateLock(file, record) {
	fs.writeFileSync(file, JSON.stringify(record));
}

/** Release only a lock that still belongs to `scratch`. */
export function releaseLock(file, scratch) {
	if (readLock(file)?.scratch === scratch) fs.rmSync(file, { force: true });
}

// ---- next-env.d.ts ------------------------------------------------------------

/**
 * `next dev` rewrites next-env.d.ts. Restore the snapshot only when the file still
 * holds what Next wrote during our run (or we never recorded it): never clobber a
 * concurrent session's change.
 * @param {{ snapshot: string | null, written: string | null, current: string | null }} state
 */
export function shouldRestoreNextEnv({ snapshot, written, current }) {
	if (snapshot === null || current === null || current === snapshot) return false;
	return written === null || current === written;
}

/** @param {string} file @returns {string | null} */
function readOrNull(file) {
	try {
		return fs.readFileSync(file, "utf8");
	} catch {
		return null;
	}
}

// ---- process tree ---------------------------------------------------------------

/** @param {number} pid @param {NodeJS.Signals | 0} signal */
function signalGroup(pid, signal) {
	try {
		process.kill(-pid, signal);
		return true;
	} catch {
		return false;
	}
}

/** TERM the whole group (npm -> next -> workers), KILL after the grace period. @param {number} pid */
export async function stopGroup(pid) {
	if (!signalGroup(pid, "SIGTERM")) return;
	const deadline = Date.now() + STOP_GRACE_MS;
	while (Date.now() < deadline && signalGroup(pid, 0)) await sleep(250);
	signalGroup(pid, "SIGKILL");
}

// ---- start / stop -----------------------------------------------------------------

/**
 * Create the scratch dir, seed it, spawn `npm run dev` in its own process group and
 * wait until `GET /` answers. On any failure everything is cleaned up.
 * `signal` aborts the boot (then the same cleanup as a failed boot runs and the abort reason is thrown).
 * `plugins` are local bundle dirs (see local-plugins.mjs); they are checked before anything is created.
 * @param {{ profile?: import("./profiles.mjs").Profile, port?: number, sampleModes?: boolean, plugins?: string[], readyTimeoutMs?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<Instance>}
 */
export async function startInstance({ profile = "empty", port, sampleModes = false, plugins = [], readyTimeoutMs = 240_000, signal } = {}) {
	signal?.throwIfAborted();
	const bundles = planBundles(plugins, { reservedIds: reservedPluginIds(sampleModes) });
	const lock = lockPath();
	// Random start: concurrent launchers (separate worktrees) would otherwise both scan from FIRST_PORT and pick the same free port.
	const autoPort = port === undefined;
	if (autoPort) port = await pickFreePort({ start: FIRST_PORT + Math.floor(Math.random() * 1000) });
	else await assertPortUsable(port);

	const scratch = fs.mkdtempSync(path.join(os.tmpdir(), SCRATCH_PREFIX));
	try {
		acquireLock(lock, { pid: process.pid, scratch, port });
	} catch (error) {
		fs.rmSync(scratch, { recursive: true, force: true });
		throw error;
	}
	try {
		return await boot({ scratch, lock, profile, port, autoPort, sampleModes, bundles, readyTimeoutMs, signal });
	} catch (error) {
		try {
			await stopInstance(scratch);
		} catch (cleanupError) {
			console.error(`cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : cleanupError}`);
			if (error instanceof Object) Object.assign(error, { cleanupFailed: true });
		}
		throw error;
	}
}

/** Built-in plugin ids (core-plugins.json) plus, with --sample-modes, the sample ones. */
function reservedPluginIds(sampleModes) {
	const core = JSON.parse(fs.readFileSync(path.join(ROOT, "core-plugins.json"), "utf8"));
	return sampleModes ? [...core, ...SAMPLE_MODES] : core;
}

async function boot({ scratch, lock, profile, port, autoPort, sampleModes, bundles, readyTimeoutMs, signal }) {
	const dataDir = path.join(scratch, "data");
	const authFile = path.join(scratch, "auth.json");
	fs.mkdirSync(dataDir);
	fs.mkdirSync(path.join(scratch, "shots"));
	fs.writeFileSync(authFile, "{}", { mode: 0o600 });
	const nextEnv = path.join(ROOT, "next-env.d.ts");
	const snapshot = readOrNull(nextEnv);
	if (snapshot !== null) fs.writeFileSync(path.join(scratch, "next-env.d.ts.orig"), snapshot);

	await seedProfile(profile, dataDir);
	if (sampleModes) seedSampleModes(ROOT, dataDir);
	installBundles({ root: ROOT, scratch, dataDir, bundles });
	signal?.throwIfAborted();
	const plugins = bundles.map((b) => b.id);
	// The port was free when picked; another launcher may bind it first. Retry on a new port (auto-picked only).
	for (let attempt = 1; ; attempt++) {
		try {
			return await spawnServer({ scratch, lock, port, readyTimeoutMs, signal, plugins });
		} catch (error) {
			if (!autoPort || attempt >= 3 || signal?.aborted || !logTail(path.join(scratch, "server.log"), 200).includes("EADDRINUSE")) throw error;
			const failedPid = Number(readOrNull(path.join(scratch, "server.pid")));
			if (failedPid > 0) await stopGroup(failedPid);
			fs.truncateSync(path.join(scratch, "server.log"));
			port = await pickFreePort({ start: FIRST_PORT + Math.floor(Math.random() * 1000) });
		}
	}
}

/** Spawn `npm run dev` in its own process group on the scratch's data and wait for `GET /`. */
async function spawnServer({ scratch, lock, port, readyTimeoutMs, signal, plugins }) {
	const dataDir = path.join(scratch, "data");
	const authFile = path.join(scratch, "auth.json");
	const nextEnv = path.join(ROOT, "next-env.d.ts");
	const snapshot = readOrNull(path.join(scratch, "next-env.d.ts.orig"));

	const logPath = path.join(scratch, "server.log");
	const log = fs.openSync(logPath, "a");
	// Loopback only: `npm run dev` passes -H localhost. detached = own process group, so stop reaches every worker.
	const child = spawn("npm", ["run", "dev", "--", "--port", String(port)], {
		cwd: ROOT,
		env: isolatedEnv({ dataDir, authFile }),
		detached: true,
		stdio: ["ignore", log, log],
	});
	fs.closeSync(log);
	const pid = /** @type {number} */ (child.pid);
	fs.writeFileSync(path.join(scratch, "server.pid"), String(pid));
	updateLock(lock, { pid, scratch, port });
	let exited = false;
	child.once("exit", () => {
		exited = true;
	});
	child.unref();

	const url = `http://localhost:${port}`;
	await waitReady(url, () => exited, logPath, readyTimeoutMs, signal);
	if (snapshot !== null) {
		const written = readOrNull(nextEnv);
		if (written !== null) fs.writeFileSync(path.join(scratch, "next-env.d.ts.ran"), written);
	}
	return { port, url, scratch, pid, plugins };
}

/**
 * Validate the given bundles first (an invalid rebuild leaves the running server and previous bundles untouched), then stop the
 * owned server but keep its scratch (data dir, workspaces, plugin storage), swap the bundles in (revision changes after a rebuild)
 * and boot again on the same port.
 * On a failed boot the server is stopped again and the scratch is kept, still owned by the lock.
 * @param {string} scratchArg
 * @param {{ plugins?: string[], readyTimeoutMs?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<Instance>}
 */
export async function restartInstance(scratchArg, { plugins = [], readyTimeoutMs = 240_000, signal } = {}) {
	const lock = lockPath();
	const scratch = resolveScratch(scratchArg);
	const record = readLock(lock);
	assertOwnedScratch(scratch, record);
	const port = record?.port;
	if (!port) throw new Error(`no port recorded for ${scratch}`);
	const bundles = planBundles(plugins, { reservedIds: reservedPluginIds(fs.existsSync(path.join(scratch, "data", "plugins", SAMPLE_MODES[0]))) });
	const stageDir = bundles.length ? stageBundles({ root: ROOT, scratch, bundles }) : undefined;
	const pid = Number(readOrNull(path.join(scratch, "server.pid")));
	// Hold the lock with this (alive) CLI while the old server is down, so a concurrent `start` cannot see a dead pid and claim it.
	updateLock(lock, { pid: process.pid, scratch, port, restarting: true });
	try {
		if (pid > 0) await stopGroup(pid);
		installBundles({ root: ROOT, scratch, dataDir: path.join(scratch, "data"), bundles, stageDir });
		await assertPortUsable(port);
		return await spawnServer({ scratch, lock, port, readyTimeoutMs, signal, plugins: bundles.map((b) => b.id) });
	} catch (error) {
		const failedPid = Number(readOrNull(path.join(scratch, "server.pid")));
		if (failedPid > 0 && failedPid !== pid) await stopGroup(failedPid);
		throw error;
	}
}

/**
 * Poll `GET /` (never the persistent SSE stream /api/events) until it answers ok.
 * @param {string} url
 * @param {() => boolean} hasExited
 * @param {string} logPath
 * @param {number} timeoutMs
 * @param {AbortSignal} [signal]
 */
async function waitReady(url, hasExited, logPath, timeoutMs, signal) {
	const deadline = Date.now() + timeoutMs;
	const timeout = (/** @type {number} */ ms) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));
	for (;;) {
		signal?.throwIfAborted();
		if (hasExited()) throw new Error(`server exited before ready; tail of ${logPath}:\n${logTail(logPath)}`);
		if (Date.now() > deadline) throw new Error(`not ready after ${timeoutMs / 1000}s; see ${logPath}`);
		try {
			const res = await fetch(`${url}/`, { signal: timeout(60_000) });
			await res.body?.cancel();
			if (res.ok) {
				if (hasExited()) throw new Error(`our server exited but something else answers on ${url}; tail of ${logPath}:\n${logTail(logPath)}`);
				return;
			}
		} catch (error) {
			if (signal?.aborted || (error instanceof Error && error.message.startsWith("our server exited"))) throw error;
		}
		await sleep(1000);
	}
}

/** @param {string} file */
export function logTail(file, lines = 30) {
	return (readOrNull(file) ?? "").split("\n").slice(-lines).join("\n");
}

/** Resolve and validate that `scratch` is one of ours: a direct child of the tmp dir named lh-run.*. */
export function resolveScratch(scratch) {
	let resolved;
	try {
		resolved = fs.realpathSync(scratch);
	} catch {
		throw new Error(`no such scratch dir ${scratch}`);
	}
	const owned =
		path.basename(resolved).startsWith(SCRATCH_PREFIX) && path.dirname(resolved) === fs.realpathSync(os.tmpdir());
	if (!owned) throw new Error(`refusing to touch ${scratch}`);
	return resolved;
}

/**
 * `stop` may only touch the instance this checkout's lock records. A dead recorded pid is fine: stopInstance then only cleans up.
 * @param {string} scratch resolved scratch path
 * @param {LockRecord | null} lock
 */
export function assertOwnedScratch(scratch, lock) {
	const real = (/** @type {string} */ p) => {
		try {
			return fs.realpathSync(p);
		} catch {
			return p;
		}
	};
	if (!lock || real(lock.scratch) !== scratch) throw new Error(`refusing to stop ${scratch}: it is not the instance recorded in this checkout's lock`);
}

/**
 * Stop the owned instance only: kill its process group, restore next-env.d.ts, drop lock and scratch.
 * Works from files in `scratch`, so it also serves the detached `stop` command.
 * @param {string} scratch
 */
export async function stopInstance(scratch) {
	const pid = Number(readOrNull(path.join(scratch, "server.pid")));
	if (pid > 0) await stopGroup(pid);
	const nextEnv = path.join(ROOT, "next-env.d.ts");
	const snapshot = readOrNull(path.join(scratch, "next-env.d.ts.orig"));
	const state = {
		snapshot,
		written: readOrNull(path.join(scratch, "next-env.d.ts.ran")),
		current: readOrNull(nextEnv),
	};
	if (snapshot !== null && shouldRestoreNextEnv(state)) fs.writeFileSync(nextEnv, snapshot);
	releaseLock(lockPath(), scratch);
	fs.rmSync(scratch, { recursive: true, force: true });
}
