/**
 * Per-checkout verify lock: a file in the checkout's git dir (each worktree has its own) that
 * serializes `npm run verify` runs. Holder info is pid + hostname + start time. A lock is stale
 * when its holder pid is dead on this host, or when it is older than STALE_MS.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const LOCK_NAME = "lh-verify.lock";
export const STALE_MS = 30 * 60 * 1000;
export const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const POLL_MS = 1000;

export function resolveLockPath(cwd) {
	const gitDir = execFileSync("git", ["rev-parse", "--git-dir"], { cwd, encoding: "utf8" }).trim();
	return path.join(path.resolve(cwd, gitDir), LOCK_NAME);
}

function pidAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === "EPERM";
	}
}

function readLock(file) {
	try {
		const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
		return parsed && typeof parsed === "object" ? parsed : {};
	} catch {
		return null;
	}
}

function isStale(info, now) {
	if (info === null) return true;
	const started = Number(info.startedAt);
	if (!Number.isFinite(started) || now - started > STALE_MS) return true;
	if (info.hostname === os.hostname() && Number.isInteger(info.pid) && !pidAlive(info.pid)) return true;
	return false;
}

function tryCreate(file) {
	const info = { pid: process.pid, hostname: os.hostname(), startedAt: Date.now() };
	try {
		fs.writeFileSync(file, JSON.stringify(info), { flag: "wx" });
		return true;
	} catch (error) {
		if (error.code === "EEXIST") return false;
		throw error;
	}
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Acquires the lock, waiting while a live holder owns it. Returns a release function.
 * @param {string} file
 * @param {{ timeoutMs?: number, pollMs?: number, log?: (line: string) => void }} [options]
 */
export async function acquireLock(file, options = {}) {
	const timeoutMs = options.timeoutMs ?? (Number(process.env.LH_VERIFY_LOCK_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS);
	const pollMs = options.pollMs ?? POLL_MS;
	const log = options.log ?? ((line) => console.log(line));
	const deadline = Date.now() + timeoutMs;
	let announced = null;
	for (;;) {
		if (tryCreate(file)) break;
		const info = readLock(file);
		if (isStale(info, Date.now())) {
			const current = readLock(file);
			if (JSON.stringify(current) === JSON.stringify(info)) fs.rmSync(file, { force: true });
			continue;
		}
		if (announced !== info.pid) {
			log(`[verify] waiting for lock held by pid ${info.pid}`);
			announced = info.pid;
		}
		if (Date.now() >= deadline) {
			throw new Error(`timed out after ${timeoutMs}ms waiting for verify lock held by pid ${info.pid} (${file})`);
		}
		await sleep(pollMs);
	}

	let released = false;
	const release = () => {
		if (released) return;
		released = true;
		process.off("exit", release);
		const info = readLock(file);
		if (info && info.pid === process.pid) fs.rmSync(file, { force: true });
	};
	process.on("exit", release);
	return release;
}
