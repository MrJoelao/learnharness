import { spawn, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import {
	acquireLock,
	assertOwnedScratch,
	assertPortUsable,
	assertRestartable,
	assertStoppable,
	createScratch,
	isLockOwnerAlive,
	pickFreePort,
	processStartId,
	readLock,
	releaseLock,
	resolveScratch,
	shouldRestoreNextEnv,
	stopGroup,
	stopInstance,
	sweepStaleScratches,
	startInstance,
} from "../scripts/ui/instance.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ui-instance-test-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const never = async () => false;

test("pickFreePort skips reserved 3000-3004 and busy ports", async () => {
	assert.equal(await pickFreePort({ start: 3000, isBusy: never }), 3005);
	const busy = new Set([3105, 3106]);
	assert.equal(await pickFreePort({ start: 3105, isBusy: async (p: number) => busy.has(p) }), 3107);
});

test("pickFreePort never returns a port Next.js refuses", async () => {
	assert.equal(await pickFreePort({ start: 3659, isBusy: never }), 3660);
	assert.equal(await pickFreePort({ start: 6000, isBusy: never }), 6001);
});

test("assertPortUsable rejects reserved, busy and invalid ports", async () => {
	await assert.rejects(assertPortUsable(3002, { isBusy: never }), /reserved/);
	await assert.rejects(assertPortUsable(3659, { isBusy: never }), /refused by Next\.js/);
	await assert.rejects(assertPortUsable(3200, { isBusy: async () => true }), /already in use/);
	await assert.rejects(assertPortUsable(0, { isBusy: never }), /invalid port/);
	await assertPortUsable(3200, { isBusy: never });
});

test("lock: second live holder refused, stale holder replaced, release only by owner", () => {
	const file = path.join(tmp, "lock.json");
	acquireLock(file, { pid: 111, scratch: "/a", port: 3105 }, () => true);
	assert.throws(() => acquireLock(file, { pid: 222, scratch: "/b", port: 3106 }, () => true), /already running.*3105/);
	assert.equal(readLock(file)?.pid, 111);

	acquireLock(file, { pid: 222, scratch: "/b", port: 3106 }, () => false);
	assert.equal(readLock(file)?.scratch, "/b");

	releaseLock(file, "/a");
	assert.equal(readLock(file)?.scratch, "/b");
	releaseLock(file, "/b");
	assert.equal(readLock(file), null);
});

test("shouldRestoreNextEnv restores only what our run wrote", () => {
	const snapshot = "orig";
	assert.equal(shouldRestoreNextEnv({ snapshot, written: "ours", current: "ours" }), true);
	assert.equal(shouldRestoreNextEnv({ snapshot, written: "ours", current: "someone else" }), false);
	assert.equal(shouldRestoreNextEnv({ snapshot, written: null, current: "changed" }), false);
	assert.equal(shouldRestoreNextEnv({ snapshot, written: "ours", current: snapshot }), false);
	assert.equal(shouldRestoreNextEnv({ snapshot: null, written: "ours", current: "ours" }), false);
	assert.equal(shouldRestoreNextEnv({ snapshot, written: "ours", current: null }), false);
});

test("scratch paths are canonical when the tmp dir is a symlink (macOS /var -> /private/var)", () => {
	const real = fs.mkdtempSync(path.join(tmp, "real-tmp-"));
	const link = path.join(tmp, "link-tmp");
	try {
		fs.symlinkSync(real, link, "dir");
	} catch {
		return;
	}
	const saved = process.env.TMPDIR;
	process.env.TMPDIR = link;
	let scratch;
	try {
		scratch = createScratch();
		assert.equal(scratch, fs.realpathSync(scratch));
		assert.equal(path.dirname(scratch), fs.realpathSync(real));
		const viaLink = path.join(link, path.basename(scratch));
		assert.notEqual(viaLink, scratch);
		assert.equal(resolveScratch(viaLink), scratch);
		assert.equal(resolveScratch(scratch), scratch);
	} finally {
		if (saved === undefined) delete process.env.TMPDIR;
		else process.env.TMPDIR = saved;
		if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
	}
});

test("resolveScratch refuses dirs that are not lh-run.* children of the tmp dir", () => {
	const foreign = fs.mkdtempSync(path.join(tmp, "lh-run."));
	assert.throws(() => resolveScratch(foreign), /refusing/);
	assert.throws(() => resolveScratch(path.join(tmp, "missing")), /no such scratch/);
	const mine = fs.mkdtempSync(path.join(os.tmpdir(), "lh-run."));
	try {
		assert.equal(resolveScratch(mine), fs.realpathSync(mine));
	} finally {
		fs.rmSync(mine, { recursive: true, force: true });
	}
});

test("assertOwnedScratch needs the lock's scratch, whether or not its pid is alive", () => {
	const lock = { version: 2, token: "t", createdAt: 0, state: "ready" as const, pid: 9, owner: { pid: 9, start: null }, scratch: "/x/lh-run.a", port: 3105 };
	assertOwnedScratch("/x/lh-run.a", lock);
	assert.throws(() => assertOwnedScratch("/x/lh-run.b", lock), /not the instance recorded/);
	assert.throws(() => assertOwnedScratch("/x/lh-run.a", null), /not the instance recorded/);
});

test("stopInstance cleans up a scratch whose server pid is dead, without signalling", async () => {
	const dead = spawnSync(process.execPath, ["-e", ""]).pid;
	const scratch = fs.mkdtempSync(path.join(tmp, "lh-run."));
	fs.writeFileSync(path.join(scratch, "server.pid"), String(dead));
	await stopInstance(scratch);
	assert.equal(fs.existsSync(scratch), false);
});

const INSTANCE = path.resolve("scripts/ui/instance.mjs");

/** Children call acquireLock at the same instant (busy-wait on a shared deadline); winners hold on so their lock stays live. */
async function race(file: string, count = 6): Promise<string[]> {
	const go = Date.now() + 1500;
	const script = `
		const { acquireLock } = await import(${JSON.stringify(INSTANCE)});
		while (Date.now() < ${go}) {}
		try { acquireLock(${JSON.stringify(file)}, { pid: process.pid, scratch: "/s" + process.pid, port: null }); console.log("won"); await new Promise((r) => setTimeout(r, 2500)); }
		catch (e) { console.log("lost"); }`;
	const outcomes = await Promise.all(
		Array.from({ length: count }, () =>
			new Promise<string>((resolve) => {
				const child = spawn(process.execPath, ["--input-type=module", "-e", script]);
				let out = "";
				child.stdout.on("data", (d) => (out += d));
				child.on("close", () => resolve(out.trim()));
			}),
		),
	);
	return outcomes;
}

const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid as number;

test("concurrent acquire: exactly one of N processes wins", async () => {
	const file = path.join(tmp, "race-fresh.json");
	const outcomes = await race(file);
	assert.equal(outcomes.filter((o) => o === "won").length, 1, outcomes.join(","));
	assert.equal(outcomes.filter((o) => o === "lost").length, outcomes.length - 1);
});

test("stale takeover race: exactly one of N processes replaces a dead holder's lock", async () => {
	const file = path.join(tmp, "race-stale.json");
	const dead = deadPid();
	fs.writeFileSync(file, JSON.stringify({ version: 2, token: "old", createdAt: 1, pid: dead, owner: { pid: dead, start: "1" }, state: "ready", scratch: "/old", port: 3105 }));
	const outcomes = await race(file);
	assert.equal(outcomes.filter((o) => o === "won").length, 1, outcomes.join(","));
	assert.notEqual(readLock(file)?.token, "old");
});

test("a corrupt lock file is never treated as free; legacy v1 locks still parse", () => {
	const file = path.join(tmp, "corrupt.json");
	fs.writeFileSync(file, '{"version":2,"tok');
	assert.equal(readLock(file)?.corrupt, true);
	assert.throws(() => acquireLock(file, { pid: process.pid, scratch: "/a", port: null }), /unreadable/);
	assert.equal(fs.readFileSync(file, "utf8"), '{"version":2,"tok');

	const legacy = path.join(tmp, "legacy.json");
	fs.writeFileSync(legacy, JSON.stringify({ pid: process.pid, scratch: "/v1", port: 3105, restarting: true }));
	const lock = readLock(legacy);
	assert.equal(lock?.version, 1);
	assert.equal(lock?.state, "restarting");
	assert.equal(isLockOwnerAlive(lock), true);
});

test("pid identity mismatch counts as dead and stopGroup does not signal that pid", async () => {
	const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
	child.unref();
	const pid = child.pid as number;
	try {
		const start = processStartId(pid);
		assert.ok(start);
		const lock = { version: 2, token: "t", createdAt: 0, pid, owner: { pid, start }, state: "ready" as const, scratch: "/s", port: 1 };
		assert.equal(isLockOwnerAlive(lock), true);
		assert.equal(isLockOwnerAlive({ ...lock, owner: { pid, start: "not-the-start" } }), false);
		await stopGroup(pid, "not-the-start");
		process.kill(pid, 0);
		await stopGroup(pid, start);
		assert.throws(() => process.kill(pid, 0));
	} finally {
		try {
			process.kill(-pid, "SIGKILL");
		} catch {
			/* already gone */
		}
	}
});

test("stop is refused while another live process holds state=restarting, unless forced", () => {
	const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: "ignore" });
	const pid = holder.pid as number;
	try {
		const scratch = "/x/lh-run.r";
		const lock = { version: 2, token: "t", createdAt: 0, pid, owner: { pid, start: processStartId(pid) }, state: "restarting" as const, scratch, port: 1 };
		assert.throws(() => assertStoppable(lock, scratch), (e: Error & { exitCode?: number }) => /restarting/.test(e.message) && e.exitCode === 2);
		assertStoppable(lock, scratch, { force: true });
		assertStoppable({ ...lock, state: "ready" }, scratch);
		assertStoppable({ ...lock, owner: { pid, start: "other" } }, scratch);
		for (const state of ["booting", "restarting", "stopping"] as const) assert.throws(() => assertRestartable({ ...lock, state }, scratch), new RegExp(state));
		assertRestartable({ ...lock, state: "ready" }, scratch);
	} finally {
		holder.kill();
	}
});

test("sweeper removes only this checkout's dead scratches", () => {
	const root = fs.mkdtempSync(path.join(tmp, "sweep-"));
	const gitDir = path.join(root, "git");
	fs.mkdirSync(gitDir);
	const make = (name: string, marker: object | null, extra: string[] = []) => {
		const dir = path.join(root, `lh-run.${name}`);
		fs.mkdirSync(dir);
		if (marker) fs.writeFileSync(path.join(dir, "lh-owner.json"), JSON.stringify(marker));
		for (const f of extra) fs.writeFileSync(path.join(dir, f), "");
		return dir;
	};
	const dead = deadPid();
	const mine = make("dead", { gitDir, pid: dead, start: "1" });
	const live = make("live", { gitDir, pid: process.pid, start: processStartId(process.pid) });
	const other = make("other", { gitDir: "/elsewhere/.git", pid: dead, start: "1" });
	const bare = make("bare", null);
	const kept = make("kept", { gitDir, pid: dead, start: "1" }, ["kept"]);
	const restartedOk = make("restarted-ok", { gitDir, pid: dead, start: "1" });
	assert.deepEqual(sweepStaleScratches({ gitDir, tmp: root }).sort(), [mine, restartedOk].sort());
	for (const dir of [live, other, bare, kept]) assert.ok(fs.existsSync(dir), dir);
	assert.equal(fs.existsSync(mine), false);
	assert.equal(fs.existsSync(restartedOk), false);
});

test("releaseLock with a token never removes a fresh lock of another start", () => {
	const file = path.join(tmp, "token.json");
	const old = acquireLock(file, { pid: 111, scratch: "/same", port: 1 }, () => true);
	const fresh = acquireLock(file, { pid: 222, scratch: "/same", port: 2 }, () => false);
	releaseLock(file, "/same", old.token);
	assert.equal(readLock(file)?.token, fresh.token);
	releaseLock(file, "/same", fresh.token);
	assert.equal(readLock(file), null);
});

test("acquireLock writes a v2 record with token, owner identity and booting state", () => {
	const file = path.join(tmp, "v2.json");
	const lock = acquireLock(file, { pid: process.pid, scratch: "/v2", port: 3105 });
	assert.equal(lock.version, 2);
	assert.match(lock.token, /^[0-9a-f-]{36}$/);
	assert.equal(lock.state, "booting");
	assert.equal(lock.owner.start, processStartId(process.pid));
	assert.equal(readLock(file)?.token, lock.token);
});

test("startInstance rejects unknown options such as the legacy profile", async () => {
	await assert.rejects(() => startInstance({ profile: "demo" } as never), /unknown startInstance option.*profile.*scenario/);
});
