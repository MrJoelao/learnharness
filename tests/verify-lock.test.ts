import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { acquireLock, resolveLockPath, STALE_MS } from "../scripts/verify-lock.mjs";

function tmpLock() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-verify-lock-"));
	return { dir, file: path.join(dir, "lh-verify.lock") };
}

describe("verify lock", () => {
	it("creates a lock with pid, hostname and start time and removes it on release", async () => {
		const { dir, file } = tmpLock();
		try {
			const release = await acquireLock(file, { log: () => {} });
			const info = JSON.parse(fs.readFileSync(file, "utf8"));
			assert.equal(info.pid, process.pid);
			assert.equal(info.hostname, os.hostname());
			assert.equal(typeof info.startedAt, "number");
			release();
			assert.equal(fs.existsSync(file), false);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("waits for a live holder and proceeds once it is released", async () => {
		const { dir, file } = tmpLock();
		const holder = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)"], { stdio: "ignore" });
		try {
			fs.writeFileSync(file, JSON.stringify({ pid: holder.pid, hostname: os.hostname(), startedAt: Date.now() }));
			const logs: string[] = [];
			setTimeout(() => fs.rmSync(file, { force: true }), 300);
			const release = await acquireLock(file, { pollMs: 50, timeoutMs: 5000, log: (line: string) => logs.push(line) });
			assert.deepEqual(logs, [`[verify] waiting for lock held by pid ${holder.pid}`]);
			release();
		} finally {
			holder.kill();
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("times out while a live holder keeps the lock", async () => {
		const { dir, file } = tmpLock();
		try {
			fs.writeFileSync(file, JSON.stringify({ pid: process.ppid, hostname: os.hostname(), startedAt: Date.now() }));
			await assert.rejects(acquireLock(file, { pollMs: 20, timeoutMs: 150, log: () => {} }), /timed out/);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("takes over a lock whose holder pid is dead", async () => {
		const { dir, file } = tmpLock();
		try {
			const dead = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
			await new Promise((resolve) => dead.on("close", resolve));
			fs.writeFileSync(file, JSON.stringify({ pid: dead.pid, hostname: os.hostname(), startedAt: Date.now() }));
			const release = await acquireLock(file, { pollMs: 20, timeoutMs: 1000, log: () => {} });
			assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).pid, process.pid);
			release();
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("takes over a lock older than the stale threshold even if the pid is alive", async () => {
		const { dir, file } = tmpLock();
		try {
			fs.writeFileSync(file, JSON.stringify({ pid: process.ppid, hostname: os.hostname(), startedAt: Date.now() - STALE_MS - 1000 }));
			const release = await acquireLock(file, { pollMs: 20, timeoutMs: 1000, log: () => {} });
			assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).pid, process.pid);
			release();
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("takes over a corrupt lock file", async () => {
		const { dir, file } = tmpLock();
		try {
			fs.writeFileSync(file, "not json");
			const release = await acquireLock(file, { pollMs: 20, timeoutMs: 1000, log: () => {} });
			release();
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("resolves the lock inside the checkout's git dir", () => {
		const file = resolveLockPath(process.cwd());
		assert.equal(path.basename(file), "lh-verify.lock");
		assert.ok(fs.existsSync(path.dirname(file)));
	});
});
