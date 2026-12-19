import { spawn, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as http from "node:http";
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
	foregroundVerdict,
	stopGroup,
	stopInstance,
	sweepStaleScratches,
	startInstance,
	teardownScenario,
	updateLock,
	waitReady,
	INSTANCE_HEADER,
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

const lockRecord = (over: object = {}) => ({ version: 2, token: "t", createdAt: 0, pid: process.pid, owner: { pid: process.pid, start: null }, state: "ready", scratch: "/x/lh-run.a", port: 3105, ...over });

test("concurrent updateLock calls from several processes never lose each other's fields", async () => {
	const file = path.join(tmp, "race-update.json");
	fs.writeFileSync(file, JSON.stringify(lockRecord()));
	const go = Date.now() + 1500;
	const script = `
		const { updateLock } = await import(${JSON.stringify(INSTANCE)});
		while (Date.now() < ${go}) {}
		for (let i = 0; i < 30; i++) updateLock(${JSON.stringify(file)}, "t", { ["f" + process.pid + "_" + i]: i });`;
	const children = Array.from({ length: 4 }, () => new Promise<number | null>((resolve) => spawn(process.execPath, ["--input-type=module", "-e", script]).on("close", resolve)));
	assert.deepEqual(await Promise.all(children), [0, 0, 0, 0]);
	const fields = Object.keys(readLock(file) as object).filter((k) => /^f\d+_\d+$/.test(k));
	assert.equal(fields.length, 4 * 30);
});

test("a stopping lock cannot be moved back by a racing restart, and only stopping itself may be re-applied", () => {
	const file = path.join(tmp, "stopping.json");
	fs.writeFileSync(file, JSON.stringify(lockRecord()));
	updateLock(file, "t", { state: "stopping" });
	assert.throws(() => updateLock(file, "t", { state: "restarting" }), /being stopped/);
	assert.throws(() => updateLock(file, "t", { state: "ready" }), /being stopped/);
	updateLock(file, "t", { state: "stopping" });
	assert.equal(readLock(file)?.state, "stopping");
	assert.throws(() => updateLock(file, "other", { state: "ready" }), /replaced or released/);
});

test("foreground monitor follows the lock across a restart and only gives up when the holder is gone", () => {
	const dead = deadPid();
	const mine = { pid: process.pid, start: null };
	assert.equal(foregroundVerdict(lockRecord({ state: "ready" }) as never, "/x/lh-run.a"), "up");
	assert.equal(foregroundVerdict(lockRecord({ state: "restarting", owner: mine }) as never, "/x/lh-run.a"), "restarting");
	assert.equal(foregroundVerdict(lockRecord({ state: "restarting", owner: { pid: dead, start: null } }) as never, "/x/lh-run.a"), "gone");
	assert.equal(foregroundVerdict(lockRecord({ state: "ready", pid: dead, owner: { pid: dead, start: null } }) as never, "/x/lh-run.a"), "gone");
	assert.equal(foregroundVerdict(lockRecord() as never, "/x/lh-run.other"), "gone");
	assert.equal(foregroundVerdict(null, "/x/lh-run.a"), "gone");
});

test("foreground monitor leaves a kept scratch (failed restart) alone", () => {
	const scratch = fs.mkdtempSync(path.join(tmp, "kept-"));
	const dead = deadPid();
	const lock = lockRecord({ scratch, state: "ready", pid: dead, owner: { pid: dead, start: null } }) as never;
	assert.equal(foregroundVerdict(lock, scratch), "gone");
	fs.writeFileSync(path.join(scratch, "kept"), "");
	assert.equal(foregroundVerdict(lock, scratch), "kept");
});

test("two concurrent restart claims on one ready record: exactly one wins", async () => {
	const file = path.join(tmp, "claim.json");
	fs.writeFileSync(file, JSON.stringify(lockRecord({ scratch: "/x/lh-run.c" })));
	const code = `
		const { updateLock, assertRestartable, processStartId } = await import(${JSON.stringify(INSTANCE)});
		try {
			updateLock(${JSON.stringify(file)}, "t", { pid: process.pid, owner: { pid: process.pid, start: processStartId(process.pid) }, state: "restarting" }, (c) => assertRestartable(c, "/x/lh-run.c"));
			setTimeout(() => process.exit(0), 3000);
		} catch (e) { console.error(e.message); process.exit(3); }`;
	const run = () => new Promise<{ code: number | null; err: string }>((resolve) => {
		const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "ignore", "pipe"] });
		let err = "";
		child.stderr.on("data", (d) => (err += d));
		child.on("close", (c) => resolve({ code: c, err }));
	});
	const results = await Promise.all([run(), run()]);
	assert.deepEqual(results.map((r) => r.code).sort(), [0, 3]);
	assert.match(results.find((r) => r.code === 3)?.err ?? "", /restart already in progress/);
});

function probeScenarios() {
	const dir = fs.mkdtempSync(path.join(tmp, "scenarios-"));
	fs.writeFileSync(
		path.join(dir, "probe.mjs"),
		`import fs from "node:fs"; import path from "node:path";
export default { name: "probe", description: "records teardown calls", teardown(ctx) { fs.appendFileSync(path.join(ctx.scratch, "torn"), ctx.baseUrl + "\\n"); } };`,
	);
	return dir;
}

function hookScratch({ setup = true, port = 4242, server = process.pid }: { setup?: boolean; port?: number; server?: number } = {}) {
	const scratch = fs.mkdtempSync(path.join(tmp, "lh-run."));
	fs.writeFileSync(path.join(scratch, "scenario.json"), JSON.stringify({ name: "probe", description: "d", testProvider: false, env: {} }));
	fs.writeFileSync(path.join(scratch, "server.pid"), String(server));
	fs.writeFileSync(path.join(scratch, "server.port"), String(port));
	if (setup) fs.writeFileSync(path.join(scratch, "setup.done"), "");
	return scratch;
}

test("scenario teardown runs once, with the instance's own port, whichever path asks first", async () => {
	const scenariosDir = probeScenarios();
	const scratch = hookScratch({ port: 4242 });
	await Promise.all([teardownScenario(scratch, { scenariosDir }), teardownScenario(scratch, { scenariosDir })]);
	await teardownScenario(scratch, { scenariosDir });
	assert.equal(fs.readFileSync(path.join(scratch, "torn"), "utf8"), "http://localhost:4242\n");
});

test("scenario teardown is skipped when setup never completed or the server is already gone", async () => {
	const scenariosDir = probeScenarios();
	const noSetup = hookScratch({ setup: false });
	const deadServer = hookScratch({ server: deadPid() });
	await teardownScenario(noSetup, { scenariosDir });
	await teardownScenario(deadServer, { scenariosDir });
	assert.equal(fs.existsSync(path.join(noSetup, "torn")), false);
	assert.equal(fs.existsSync(path.join(deadServer, "torn")), false);
});

test("waitReady accepts only a server that echoes this instance's token", async () => {
	const serve = (header?: string) =>
		new Promise<http.Server>((resolve) => {
			const server = http.createServer((_req, res) => res.writeHead(200, header ? { [INSTANCE_HEADER]: header } : {}).end("ok"));
			server.listen(0, "127.0.0.1", () => resolve(server));
		});
	const url = (s: http.Server) => `http://127.0.0.1:${(s.address() as { port: number }).port}`;
	const log = path.join(tmp, "wr.log");
	const foreign = await serve();
	const impostor = await serve("someone-else");
	const ours = await serve("tok");
	try {
		await assert.rejects(() => waitReady(url(foreign), "tok", () => false, log, 1500), /not ready/);
		await assert.rejects(() => waitReady(url(impostor), "tok", () => false, log, 1500), /not ready/);
		await waitReady(url(ours), "tok", () => false, log, 5000);
	} finally {
		for (const s of [foreign, impostor, ours]) s.close();
	}
});
