// Lifecycle of an isolated LearnHarness dev instance (scratch dir, lock, process tree, next-env.d.ts).
// Used by scripts/ui/cli.mjs; the environment comes from scripts/isolated-env.mjs.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { isolatedEnv } from "../isolated-env.mjs";
import { buildEvidence, redact, redactLog, scratchName, writeEvidence } from "./evidence.mjs";
import { DEFAULT_SCENARIO, loadScenario, prepareScenario, readScenarioRecord, runScenarioHook } from "./scenario-registry.mjs";
import { installBundles, planBundles, stageBundles } from "./local-plugins.mjs";
import { SAMPLE_MODES, seedSampleModes } from "./sample-modes.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const RESERVED_PORTS = [3000, 3001, 3002, 3003, 3004];
export const FIRST_PORT = 3105;
/** Ports `next dev` refuses ("reserved-port"): the Fetch spec "bad ports" list, copied from KNOWN_RESERVED_PORTS in next@16.4.6 (node_modules/next/dist/lib/helpers/get-reserved-port.js). */
export const REFUSED_PORTS = new Set([
	1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135,
	137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719,
	1720, 1723, 2049, 3659, 4045, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080,
]);
export const SCRATCH_PREFIX = "lh-run.";
const LOCK_NAME = "lh-ui-instance.json";
const KEPT = "kept";
const PORT_FILE = "server.port";
const SETUP_DONE = "setup.done";
const TEARDOWN_DONE = "teardown.done";
const START_OPTIONS = new Set(["scenario", "testProviderScript", "port", "sampleModes", "plugins", "readyTimeoutMs", "signal", "onBootFailure"]);
/** The launcher passes the lock token to the server in this env var; next.config.ts echoes it in the INSTANCE_HEADER response header. */
export const INSTANCE_ENV = "LH_INSTANCE_ID";
export const INSTANCE_HEADER = "x-lh-instance";
const STOP_GRACE_MS = 10_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @typedef {{ port: number, url: string, scratch: string, pid: number, plugins: string[], scenario: string }} Instance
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
 * First usable port at or after `start`, skipping reserved, Next-refused and busy ones.
 * @param {{ start?: number, isBusy?: (port: number) => Promise<boolean>, reserved?: number[] }} [options]
 * @returns {Promise<number>}
 */
export async function pickFreePort({ start = FIRST_PORT, isBusy = isPortBusy, reserved = RESERVED_PORTS } = {}) {
	for (let port = start; port <= 65535; port++) {
		if (!reserved.includes(port) && !REFUSED_PORTS.has(port) && !(await isBusy(port))) return port;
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
	if (REFUSED_PORTS.has(port)) throw new Error(`port ${port} is refused by Next.js and browsers (reserved-port); pick another`);
	if (await isBusy(port)) throw new Error(`port ${port} is already in use`);
}

// ---- one instance per checkout (lock file in the git dir) --------------------

/**
 * Lock record v2. `pid` is the process whose death frees the lock (the launcher while booting, the server's group leader once
 * spawned); `owner` repeats it with its start identity so a reused pid is not mistaken for the holder. v1 records (pid, scratch,
 * port, restarting?) are still read and treated as owned by pid only. `corrupt` marks an existing but unparseable file.
 * @typedef {"booting" | "ready" | "restarting" | "stopping"} LockState
 * @typedef {{ version: number, token: string, createdAt: number, pid: number, owner: { pid: number, start: string | null }, state: LockState, scratch: string, port: number | null, corrupt?: boolean }} LockRecord
 */

const MUTEX_STALE_MS = 30_000;
const MUTEX_WAIT_MS = 10_000;

/** @param {number} ms */
function sleepSync(ms) {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** @param {number} pid */
export function isPidAlive(pid) {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return /** @type {NodeJS.ErrnoException} */ (error).code === "EPERM";
	}
}

/**
 * Opaque identity of a process incarnation, stable for its lifetime and different for a later process reusing the pid.
 * Linux: starttime (field 22 of /proc/<pid>/stat). macOS: `ps -o lstart=`. null when it cannot be read.
 * @param {number} pid
 * @returns {string | null}
 */
export function processStartId(pid) {
	try {
		if (process.platform === "linux") {
			const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
			return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;
		}
		return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
	} catch {
		return null;
	}
}

/** Alive and, when a start identity was recorded and is readable now, still the same incarnation. @param {number} pid @param {string | null | undefined} start */
function identityAlive(pid, start) {
	if (!isPidAlive(pid)) return false;
	if (!start) return true;
	const now = processStartId(pid);
	return now === null || now === start;
}

/** @param {LockRecord | null} lock */
export function isLockOwnerAlive(lock) {
	return lock !== null && !lock.corrupt && identityAlive(lock.owner.pid, lock.owner.start);
}

/** @param {number} pid */
const holder = (pid) => ({ pid, owner: { pid, start: processStartId(pid) } });

/** @param {string} root */
function gitDirOf(root) {
	return execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: root, encoding: "utf8" }).trim();
}

export function lockPath(root = ROOT) {
	return path.join(gitDirOf(root), LOCK_NAME);
}

/** @type {LockRecord} */
const CORRUPT = { version: 0, token: "", createdAt: 0, pid: 0, owner: { pid: 0, start: null }, state: "booting", scratch: "", port: null, corrupt: true };

/** @param {any} raw @returns {LockRecord} */
function normalizeLock(raw) {
	if (typeof raw?.pid !== "number" || typeof raw.scratch !== "string") throw new Error("not a lock record");
	if (raw.version === 2) return raw;
	return { version: 1, token: "", createdAt: 0, pid: raw.pid, owner: { pid: raw.pid, start: null }, state: raw.restarting ? "restarting" : "ready", scratch: raw.scratch, port: raw.port ?? null };
}

/**
 * null only when no lock file exists. An existing file that stays unparseable after a few retries yields a `corrupt` record,
 * never null, so nobody mistakes it for "free".
 * @param {string} file @returns {LockRecord | null}
 */
export function readLock(file) {
	for (let attempt = 0; attempt < 5; attempt++) {
		let text;
		try {
			text = fs.readFileSync(file, "utf8");
		} catch (error) {
			if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return null;
			throw error;
		}
		try {
			return normalizeLock(JSON.parse(text));
		} catch {
			sleepSync(20);
		}
	}
	return CORRUPT;
}

/** Readers never see a partial file: write a sibling temp file, then rename over the target. */
function writeLockAtomic(file, lock) {
	const tmp = `${file}.tmp-${process.pid}-${randomUUID()}`;
	fs.writeFileSync(tmp, JSON.stringify(lock));
	fs.renameSync(tmp, file);
}

/**
 * Run `fn` holding the mutex directory `<file>.d`. mkdir is atomic: exactly one process creates it, the others get EEXIST and wait.
 * A mutex older than MUTEX_STALE_MS (holder crashed inside the few-millisecond critical section) is renamed away, then retried.
 */
function withMutex(file, fn) {
	const dir = `${file}.d`;
	const deadline = Date.now() + MUTEX_WAIT_MS;
	for (;;) {
		try {
			fs.mkdirSync(dir);
			break;
		} catch (error) {
			if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EEXIST") throw error;
		}
		try {
			if (Date.now() - fs.statSync(dir).mtimeMs > MUTEX_STALE_MS) {
				const aside = `${dir}.stale-${randomUUID()}`;
				fs.renameSync(dir, aside);
				fs.rmSync(aside, { recursive: true, force: true });
				continue;
			}
		} catch {
			continue;
		}
		if (Date.now() > deadline) throw new Error(`lock mutex ${dir} is busy; another launcher is acquiring the lock`);
		sleepSync(15);
	}
	try {
		return fn();
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

/**
 * Take the per-checkout lock. A lock whose holder is dead is stale and replaced.
 * Atomic: read, judge and replace all happen inside the `<file>.d` mutex, so two launchers that see the same stale lock cannot both
 * win; the first-ever creation uses O_EXCL, a replacement uses rename (readers never see a gap or a partial file).
 * @param {string} file
 * @param {{ pid: number, scratch: string, port: number | null }} record
 * @param {(lock: LockRecord) => boolean} [alive]
 * @returns {LockRecord}
 */
export function acquireLock(file, record, alive = isLockOwnerAlive) {
	return withMutex(file, () => {
		const held = readLock(file);
		if (held?.corrupt && Date.now() - fs.statSync(file).mtimeMs < MUTEX_STALE_MS) throw new Error(`lock file ${file} is unreadable; retry in a moment or remove it`);
		if (held && !held.corrupt && alive(held)) {
			const where = held.port ? ` on port ${held.port}` : "";
			throw new Error(
				`an isolated instance is already running in this checkout (pid ${held.pid}${where}, ${held.scratch}); stop it first`,
			);
		}
		/** @type {LockRecord} */
		const lock = { version: 2, token: randomUUID(), createdAt: Date.now(), state: "booting", ...holder(record.pid), scratch: record.scratch, port: record.port };
		if (held) writeLockAtomic(file, lock);
		else fs.writeFileSync(file, JSON.stringify(lock), { flag: "wx" });
		return lock;
	});
}

/**
 * Change fields of the lock this caller owns (matched by token). The whole read-modify-write runs inside the mutex, so concurrent
 * updaters (stop, restart, the booting launcher) never overwrite each other's fields.
 * "stopping" is terminal: once a stop marked it, no other patch may change the lock (a racing restart gets an error instead of
 * resurrecting the instance). Throws when the lock was replaced or released meanwhile.
 * `guard` runs on the current record inside the same mutex, so a check and its patch are one compare-and-swap.
 * @param {string} file @param {string} token @param {Partial<LockRecord>} patch @param {(current: LockRecord) => void} [guard]
 */
export function updateLock(file, token, patch, guard) {
	return withMutex(file, () => {
		const current = readLock(file);
		if (!current || current.corrupt || current.token !== token) throw new Error("the instance lock was replaced or released");
		if (current.state === "stopping" && patch.state !== "stopping") throw new Error("the instance is being stopped");
		guard?.(current);
		const next = { ...current, version: 2, ...patch };
		writeLockAtomic(file, next);
		return next;
	});
}

/**
 * What the foreground `dev` monitor should do given the lock: "up" (keep going), "restarting" (another process is swapping the
 * server, so the watched pid is expected to change), "kept" (a failed restart stopped the server and kept the scratch for retry:
 * leave it alone), or "gone" (the lock no longer names this scratch or its holder is dead).
 * @param {LockRecord | null} lock @param {string} scratch @returns {"up" | "restarting" | "kept" | "gone"}
 */
export function foregroundVerdict(lock, scratch) {
	if (lock?.corrupt) return "restarting";
	if (!lockOwnsScratch(lock, scratch) || !lock || !isLockOwnerAlive(lock)) return fs.existsSync(path.join(scratch, KEPT)) ? "kept" : "gone";
	return lock.state === "restarting" ? "restarting" : "up";
}

/** Release only the lock this caller owns: matched by `token` when given, else by `scratch`. Runs inside the mutex so a fresh lock is never removed. */
export function releaseLock(file, scratch, token) {
	withMutex(file, () => {
		const lock = readLock(file);
		if (lock && !lock.corrupt && (token ? lock.token === token : lock.scratch === scratch)) fs.rmSync(file, { force: true });
	});
}

/** Does the lock record exactly this resolved scratch? @param {LockRecord | null} lock @param {string} scratch */
export function lockOwnsScratch(lock, scratch) {
	return lock !== null && !lock.corrupt && realOrSelf(lock.scratch) === scratch;
}

/** The canonical tmp dir (macOS: /var/folders is a symlink to /private/var/folders), so every scratch path compares equal. */
function tmpRoot() {
	return fs.realpathSync(os.tmpdir());
}

/** Create a scratch dir under the canonical tmp dir. */
export function createScratch() {
	return fs.mkdtempSync(path.join(tmpRoot(), SCRATCH_PREFIX));
}

/** @param {string} p */
function realOrSelf(p) {
	try {
		return fs.realpathSync(p);
	} catch {
		return p;
	}
}

/**
 * Refuse to stop an instance another live process is booting or restarting (deleting its scratch would break it), unless forced.
 * @param {LockRecord | null} lock @param {string} scratch @param {{ force?: boolean }} [options]
 */
export function assertStoppable(lock, scratch, { force = false } = {}) {
	if (force || !lockOwnsScratch(lock, scratch) || !lock) return;
	if ((lock.state === "booting" || lock.state === "restarting") && isLockOwnerAlive(lock) && lock.owner.pid !== process.pid) {
		throw Object.assign(new Error(`${scratch} is ${lock.state} (pid ${lock.owner.pid}); wait for it to finish or pass --force`), { exitCode: 2 });
	}
}

/** Refuse to restart an instance another live process is booting, restarting or stopping. @param {LockRecord} lock @param {string} scratch */
export function assertRestartable(lock, scratch) {
	if ((lock.state === "booting" || lock.state === "restarting" || lock.state === "stopping") && isLockOwnerAlive(lock) && lock.owner.pid !== process.pid) {
		throw new Error(lock.state === "restarting" ? `restart already in progress for ${scratch} (state restarting, pid ${lock.owner.pid})` : `${scratch} is ${lock.state} (pid ${lock.owner.pid}); wait for it to finish`);
	}
}

// ---- scratch ownership marker and sweeper --------------------------------------

const MARKER = "lh-owner.json";

/** Bind a scratch to this checkout and its creating process, before the lock exists. @param {string} scratch @param {string} gitDir */
function writeMarker(scratch, gitDir) {
	fs.writeFileSync(path.join(scratch, MARKER), JSON.stringify({ gitDir, ...holder(process.pid).owner }));
}

/** @param {string} scratch @returns {{ gitDir: string, pid: number, start: string | null } | null} */
function readMarker(scratch) {
	try {
		const raw = JSON.parse(fs.readFileSync(path.join(scratch, MARKER), "utf8"));
		return typeof raw.gitDir === "string" && typeof raw.pid === "number" ? raw : null;
	} catch {
		return null;
	}
}

/** Is the server recorded in the scratch still the process we started? @param {string} scratch */
function serverAlive(scratch) {
	const pid = Number(readOrNull(path.join(scratch, "server.pid")));
	return pid > 0 && identityAlive(pid, readOrNull(path.join(scratch, "server.start"))?.trim());
}

/**
 * Remove leaked `lh-run.*` scratches of THIS checkout (marker's git dir matches) whose creator and server are dead and that are not
 * the live lock's scratch or a kept (restarted) one. Scratches of other checkouts, without a marker, or with a live owner are untouched.
 * @param {{ gitDir?: string, tmp?: string }} [options]
 * @returns {string[]} removed paths
 */
export function sweepStaleScratches({ gitDir = gitDirOf(ROOT), tmp = tmpRoot() } = {}) {
	const lock = readLock(path.join(gitDir, LOCK_NAME));
	if (lock?.corrupt) return [];
	const removed = [];
	for (const entry of fs.readdirSync(tmp, { withFileTypes: true })) {
		if (!entry.isDirectory() || !entry.name.startsWith(SCRATCH_PREFIX)) continue;
		const dir = path.join(tmp, entry.name);
		const marker = readMarker(dir);
		if (!marker || marker.gitDir !== gitDir) continue;
		if (fs.existsSync(path.join(dir, KEPT)) || identityAlive(marker.pid, marker.start) || serverAlive(dir)) continue;
		if (lockOwnsScratch(lock, realOrSelf(dir)) && isLockOwnerAlive(lock)) continue;
		fs.rmSync(dir, { recursive: true, force: true });
		removed.push(dir);
	}
	return removed;
}

// ---- next-env.d.ts ------------------------------------------------------------

/**
 * `next dev` rewrites next-env.d.ts. Restore the snapshot only when the file still
 * holds what Next wrote during our run: never clobber a concurrent session's change
 * (an unrecorded run leaves the file alone).
 * @param {{ snapshot: string | null, written: string | null, current: string | null }} state
 */
export function shouldRestoreNextEnv({ snapshot, written, current }) {
	if (snapshot === null || current === null || current === snapshot) return false;
	return written !== null && current === written;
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

/**
 * TERM the whole group (npm -> next -> workers), KILL after the grace period.
 * With `expectedStart` nothing is signalled unless the pid still has that start identity (the pid may have been reused).
 * @param {number} pid @param {string | null} [expectedStart]
 */
export async function stopGroup(pid, expectedStart) {
	if (expectedStart && processStartId(pid) !== expectedStart) return;
	if (!signalGroup(pid, "SIGTERM")) return;
	const deadline = Date.now() + STOP_GRACE_MS;
	while (Date.now() < deadline && signalGroup(pid, 0)) await sleep(250);
	signalGroup(pid, "SIGKILL");
}

/** Stop the server recorded in `scratch` (server.pid + server.start); a no-op when it is gone or the pid was reused. @param {string} scratch */
export async function stopServerOf(scratch) {
	const pid = Number(readOrNull(path.join(scratch, "server.pid")));
	if (pid > 0) await stopGroup(pid, readOrNull(path.join(scratch, "server.start"))?.trim());
}

// ---- scenario hooks ----------------------------------------------------------------

/**
 * Run the scenario's setup against the booted instance and record that it ran (teardown only follows a completed setup).
 * @param {string} scratch @param {string} baseUrl
 */
export async function setupScenario(scratch, baseUrl) {
	await runScenarioHook("setup", { scratch, baseUrl });
	fs.writeFileSync(path.join(scratch, SETUP_DONE), "");
}

/**
 * Run the scenario's teardown at most once per instance, against that instance's own port (server.port in its scratch, not the
 * current lock) and only while its server is still up. Every shutdown path goes through stopInstance, which calls this.
 * A restart is not an instance end: the scenario keeps running, so teardown waits for the final stop.
 * @param {string} scratch @param {{ scenariosDir?: string }} [options]
 */
export async function teardownScenario(scratch, { scenariosDir } = {}) {
	if (!fs.existsSync(path.join(scratch, SETUP_DONE))) return;
	try {
		fs.writeFileSync(path.join(scratch, TEARDOWN_DONE), "", { flag: "wx" });
	} catch {
		return;
	}
	const port = Number(readOrNull(path.join(scratch, PORT_FILE)));
	if (port > 0 && serverAlive(scratch)) await runScenarioHook("teardown", { scratch, baseUrl: `http://localhost:${port}`, scenariosDir });
}

// ---- start / stop -----------------------------------------------------------------

/**
 * Create the scratch dir, seed it, spawn `npm run dev` in its own process group and
 * wait until `GET /` answers. On any failure everything is cleaned up.
 * `signal` aborts the boot (then the same cleanup as a failed boot runs and the abort reason is thrown).
 * `plugins` are local bundle dirs (see local-plugins.mjs); they are checked before anything is created.
 * `onBootFailure(scratch, error)` runs after a failed boot and before the scratch is deleted (to keep evidence); its errors are ignored.
 * @param {{ scenario?: string, testProviderScript?: string, port?: number, sampleModes?: boolean, plugins?: string[], readyTimeoutMs?: number, signal?: AbortSignal, onBootFailure?: (scratch: string, error: any) => void }} [options]
 * @returns {Promise<Instance>}
 */
export async function startInstance(options = {}) {
	const unknown = Object.keys(options).filter((key) => !START_OPTIONS.has(key));
	if (unknown.length) throw new Error(`unknown startInstance option(s): ${unknown.join(", ")}${unknown.includes("profile") ? " ('profile' was renamed to 'scenario')" : ""}`);
	const { scenario: scenarioName = DEFAULT_SCENARIO, testProviderScript, port: requestedPort, sampleModes = false, plugins = [], readyTimeoutMs = 240_000, signal, onBootFailure } = options;
	let port = requestedPort;
	signal?.throwIfAborted();
	const scenario = await loadScenario(scenarioName);
	const bundles = planBundles(plugins, { reservedIds: reservedPluginIds(sampleModes) });
	const lock = lockPath();
	sweepStaleScratches();
	// Random start: concurrent launchers (separate worktrees) would otherwise both scan from FIRST_PORT and pick the same free port.
	const autoPort = port === undefined;
	if (autoPort) port = await pickFreePort({ start: FIRST_PORT + Math.floor(Math.random() * 1000) });
	else await assertPortUsable(port);

	const scratch = createScratch();
	let token;
	try {
		writeMarker(scratch, path.dirname(lock));
		token = acquireLock(lock, { pid: process.pid, scratch, port }).token;
	} catch (error) {
		fs.rmSync(scratch, { recursive: true, force: true });
		throw error;
	}
	try {
		return await boot({ scratch, lock, token, scenario, testProviderScript, port, autoPort, sampleModes, bundles, readyTimeoutMs, signal });
	} catch (error) {
		try {
			onBootFailure?.(scratch, error);
		} catch {
			/* evidence is best effort */
		}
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

async function boot({ scratch, lock, token, scenario, testProviderScript, port, autoPort, sampleModes, bundles, readyTimeoutMs, signal }) {
	const dataDir = path.join(scratch, "data");
	const authFile = path.join(scratch, "auth.json");
	fs.mkdirSync(dataDir);
	fs.mkdirSync(path.join(scratch, "shots"));
	fs.writeFileSync(authFile, "{}", { mode: 0o600 });
	const nextEnv = path.join(ROOT, "next-env.d.ts");
	const snapshot = readOrNull(nextEnv);
	if (snapshot !== null) fs.writeFileSync(path.join(scratch, "next-env.d.ts.orig"), snapshot);

	const { env: scenarioEnv } = await prepareScenario(scenario, { scratch, dataDir, scriptOverride: testProviderScript });
	if (sampleModes) seedSampleModes(ROOT, dataDir);
	installBundles({ root: ROOT, scratch, dataDir, bundles });
	signal?.throwIfAborted();
	const plugins = bundles.map((b) => b.id);
	// The port was free when picked; another launcher may bind it first. Retry on a new port (auto-picked only).
	for (let attempt = 1; ; attempt++) {
		try {
			return await spawnServer({ scratch, lock, token, port, readyTimeoutMs, signal, plugins, scenarioEnv, scenario: scenario.name });
		} catch (error) {
			if (!autoPort || attempt >= 3 || signal?.aborted || !/EADDRINUSE|reserved-port/.test(logTail(path.join(scratch, "server.log"), 200))) throw error;
			await stopServerOf(scratch);
			fs.truncateSync(path.join(scratch, "server.log"));
			port = await pickFreePort({ start: FIRST_PORT + Math.floor(Math.random() * 1000) });
		}
	}
}

/** Spawn `npm run dev` in its own process group on the scratch's data and wait for `GET /`. */
async function spawnServer({ scratch, lock, token, port, readyTimeoutMs, signal, plugins, scenarioEnv, scenario }) {
	const dataDir = path.join(scratch, "data");
	const authFile = path.join(scratch, "auth.json");
	const nextEnv = path.join(ROOT, "next-env.d.ts");
	const snapshot = readOrNull(path.join(scratch, "next-env.d.ts.orig"));

	const logPath = path.join(scratch, "server.log");
	const log = fs.openSync(logPath, "a");
	// Loopback only: `npm run dev` passes -H localhost. detached = own process group, so stop reaches every worker.
	const child = spawn("npm", ["run", "dev", "--", "--port", String(port)], {
		cwd: ROOT,
		env: { ...isolatedEnv({ dataDir, authFile, extra: scenarioEnv }), [INSTANCE_ENV]: token },
		detached: true,
		stdio: ["ignore", log, log],
	});
	fs.closeSync(log);
	const pid = /** @type {number} */ (child.pid);
	fs.writeFileSync(path.join(scratch, "server.pid"), String(pid));
	fs.writeFileSync(path.join(scratch, PORT_FILE), String(port));
	const start = processStartId(pid);
	if (start) fs.writeFileSync(path.join(scratch, "server.start"), start);
	updateLock(lock, token, { ...holder(pid), port, state: "booting" });
	let exited = false;
	child.once("exit", () => {
		exited = true;
	});
	child.unref();

	const url = `http://localhost:${port}`;
	await waitReady(url, token, () => exited, logPath, readyTimeoutMs, signal);
	updateLock(lock, token, { state: "ready" });
	if (snapshot !== null) {
		const written = readOrNull(nextEnv);
		if (written !== null) fs.writeFileSync(path.join(scratch, "next-env.d.ts.ran"), written);
	}
	return { port, url, scratch, pid, plugins, scenario };
}

/**
 * Validate the given bundles first (an invalid rebuild leaves the running server and previous bundles untouched), then stop the
 * owned server but keep its scratch (data dir, workspaces, plugin storage), swap the bundles in (revision changes after a rebuild)
 * and boot again on the same port.
 * On a failed boot the server is stopped again and the scratch is kept (marked `kept`, so the sweeper leaves it): `stop` still
 * accepts it even after another `start` replaced the dead lock. The marker stays after a successful boot too, until the caller
 * runs the returned `commit()` (after its own readiness checks).
 * @param {string} scratchArg
 * @param {{ plugins?: string[], readyTimeoutMs?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<Instance & { commit: () => void }>}
 */
export async function restartInstance(scratchArg, { plugins = [], readyTimeoutMs = 240_000, signal } = {}) {
	const lock = lockPath();
	const scratch = resolveScratch(scratchArg);
	const record = readLock(lock);
	assertOwnedScratch(scratch, record);
	if (!record || !lockOwnsScratch(record, scratch)) throw new Error(`cannot restart ${scratch}: this checkout's lock no longer records it; stop it instead`);
	const { port, token } = record;
	if (!port) throw new Error(`no port recorded for ${scratch}`);
	// Check and claim in one mutex-protected step, so two restarts cannot both pass on the same `ready` record.
	// This also holds the lock with this (alive) CLI while the old server is down, so a concurrent `start` cannot claim it.
	updateLock(lock, token, { ...holder(process.pid), state: "restarting" }, (current) => assertRestartable(current, scratch));
	let bundles;
	let stageDir;
	try {
		bundles = planBundles(plugins, { reservedIds: reservedPluginIds(fs.existsSync(path.join(scratch, "data", "plugins", SAMPLE_MODES[0]))) });
		stageDir = bundles.length ? stageBundles({ root: ROOT, scratch, bundles }) : undefined;
	} catch (error) {
		// Invalid bundles leave the running server untouched: give the claim back.
		updateLock(lock, token, { ...record, state: "ready" });
		throw error;
	}
	fs.writeFileSync(path.join(scratch, KEPT), "");
	try {
		await stopServerOf(scratch);
		installBundles({ root: ROOT, scratch, dataDir: path.join(scratch, "data"), bundles, stageDir });
		await assertPortUsable(port);
		const recorded = readScenarioRecord(scratch);
		const instance = await spawnServer({ scratch, lock, token, port, readyTimeoutMs, signal, plugins: bundles.map((b) => b.id), scenarioEnv: recorded?.env ?? {}, scenario: recorded?.name ?? DEFAULT_SCENARIO });
		return { ...instance, commit: () => fs.rmSync(path.join(scratch, KEPT), { force: true }) };
	} catch (error) {
		await stopServerOf(scratch);
		try {
			updateLock(lock, token, { state: "ready" });
		} catch {
			/* lock already replaced: stop still works through the scratch marker */
		}
		throw error;
	}
}

/**
 * Poll `GET /` (never the persistent SSE stream /api/events) until it answers ok AND echoes this instance's token, so another
 * server that happens to hold the port is never mistaken for ours.
 * @param {string} url
 * @param {string} token
 * @param {() => boolean} hasExited
 * @param {string} logPath
 * @param {number} timeoutMs
 * @param {AbortSignal} [signal]
 */
export async function waitReady(url, token, hasExited, logPath, timeoutMs, signal) {
	const deadline = Date.now() + timeoutMs;
	const timeout = (/** @type {number} */ ms) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));
	for (;;) {
		signal?.throwIfAborted();
		if (hasExited()) throw new Error(`server exited before ready; tail of ${logPath}:\n${logTail(logPath)}`);
		if (Date.now() > deadline) throw new Error(`not ready after ${timeoutMs / 1000}s; see ${logPath}`);
		try {
			const res = await fetch(`${url}/`, { signal: timeout(60_000) });
			await res.body?.cancel();
			if (res.ok && res.headers.get(INSTANCE_HEADER) === token) {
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

const EVIDENCE_LOG_MAX_BYTES = 2 * 1024 * 1024;

/**
 * Copy the end of server.log (at most 2 MB, redacted line by line) and scenario.json from `scratch` into `dir`. Never throws.
 * Returns whether a server.log was copied.
 * @param {string} scratch @param {string} dir
 */
export function copyServerEvidence(scratch, dir) {
	let copiedLog = false;
	try {
		fs.mkdirSync(dir, { recursive: true });
		const log = path.join(scratch, "server.log");
		if (fs.existsSync(log)) {
			const { size } = fs.statSync(log);
			const fd = fs.openSync(log, "r");
			try {
				const length = Math.min(size, EVIDENCE_LOG_MAX_BYTES);
				const buffer = Buffer.alloc(length);
				fs.readSync(fd, buffer, 0, length, size - length);
				fs.writeFileSync(path.join(dir, "server.log"), redactLog(buffer.toString("utf8")));
				copiedLog = true;
			} finally {
				fs.closeSync(fd);
			}
		}
		const scenario = path.join(scratch, "scenario.json");
		if (fs.existsSync(scenario)) fs.writeFileSync(path.join(dir, "scenario.json"), redactLog(fs.readFileSync(scenario, "utf8")));
	} catch {
		/* best effort */
	}
	return copiedLog;
}

/**
 * Failure report that survives scratch cleanup: stderr plus `dir` (default artifacts/ui/launcher/<ts>/) with evidence.json
 * (kind boot-failure), server.log and scenario.json.
 * @param {{ url?: string, scratch: string, plugins?: string[] }} instance @param {{ exitCode?: number, message: string }} error
 * @param {{ kept: boolean, dir?: string }} options
 */
export function writeFailureReport(instance, error, { kept, dir = path.join(ROOT, "artifacts", "ui", "launcher", new Date().toISOString().replace(/[:.]/g, "-")) }) {
	const tail = logTail(path.join(instance.scratch, "server.log"), 60);
	const lock = readLock(lockPath());
	const scenario = readScenarioRecord(instance.scratch);
	try {
		const copiedLog = copyServerEvidence(instance.scratch, dir);
		const record = buildEvidence({
			kind: "boot-failure",
			name: `launcher: exit ${error.exitCode ?? 1}`,
			status: "failed",
			scenario: scenario && { name: scenario.name, testProvider: scenario.testProvider },
			lifecycle: { state: kept ? "kept" : "cleaned-up", port: lockOwnsScratch(lock, instance.scratch) ? lock?.port ?? null : null, scratchName: scratchName(instance.scratch) },
			files: { screenshots: [], ...(copiedLog && { serverLog: "server.log" }) },
			notes: [`exitCode: ${error.exitCode ?? 1}`, `error: ${error.message}`, `scratchKept: ${kept}`, ...(instance.plugins ?? []).map((p) => `plugin: ${p}`), `serverLogTail:\n${tail}`],
		});
		writeEvidence(dir, record);
		console.error(`failure report: ${dir}`);
	} catch {
		/* best effort */
	}
	console.error(JSON.stringify(redact({ exitCode: error.exitCode ?? 1, error: error.message, url: instance.url ?? null, scratch: instance.scratch, scratchKept: kept, plugins: instance.plugins ?? [], serverLogTail: tail })));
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
		path.basename(resolved).startsWith(SCRATCH_PREFIX) && path.dirname(resolved) === tmpRoot();
	if (!owned) throw new Error(`refusing to touch ${scratch}`);
	return resolved;
}

/**
 * `stop` may only touch the instance this checkout's lock records, or a dead scratch whose marker names this checkout.
 * A dead recorded pid is fine: stopInstance then only cleans up.
 * @param {string} scratch resolved scratch path
 * @param {LockRecord | null} lock
 */
export function assertOwnedScratch(scratch, lock) {
	if (lockOwnsScratch(lock, scratch)) return;
	// The lock may have moved on to another instance (a restart that failed left this scratch behind): the marker proves it is ours.
	const marker = readMarker(scratch);
	if (marker && marker.gitDir === gitDirOf(ROOT) && !identityAlive(marker.pid, marker.start) && !serverAlive(scratch)) return;
	throw new Error(`refusing to stop ${scratch}: it is not the instance recorded in this checkout's lock`);
}

/**
 * Stop the owned instance only: kill its process group, restore next-env.d.ts, drop lock and scratch.
 * Works from files in `scratch`, so it also serves the detached `stop` command.
 * @param {string} scratch
 */
export async function stopInstance(scratch) {
	const lock = lockPath();
	const held = readLock(lock);
	if (lockOwnsScratch(held, scratch) && held)
		try {
			updateLock(lock, held.token, { state: "stopping" });
		} catch {
			/* replaced meanwhile; nothing to mark */
		}
	await teardownScenario(scratch);
	await stopServerOf(scratch);
	try {
		// Dynamic: agent-browser.mjs imports this module.
		(await import("./agent-browser.mjs")).closeAgentBrowserSession(scratch);
	} catch (error) {
		console.error(`agent-browser session close failed: ${error instanceof Error ? error.message : error}`);
	}
	const nextEnv = path.join(ROOT, "next-env.d.ts");
	const snapshot = readOrNull(path.join(scratch, "next-env.d.ts.orig"));
	const state = {
		snapshot,
		written: readOrNull(path.join(scratch, "next-env.d.ts.ran")),
		current: readOrNull(nextEnv),
	};
	if (snapshot !== null && shouldRestoreNextEnv(state)) fs.writeFileSync(nextEnv, snapshot);
	releaseLock(lock, scratch, held && lockOwnsScratch(held, scratch) ? held.token : undefined);
	fs.rmSync(scratch, { recursive: true, force: true });
}
