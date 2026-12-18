import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { seedProfile } from "../scripts/ui/profiles.mjs";
import {
	acquireLock,
	assertOwnedScratch,
	assertPortUsable,
	pickFreePort,
	readLock,
	releaseLock,
	resolveScratch,
	shouldRestoreNextEnv,
	stopInstance,
} from "../scripts/ui/instance.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ui-instance-test-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const never = async () => false;

test("pickFreePort skips reserved 3000-3004 and busy ports", async () => {
	assert.equal(await pickFreePort({ start: 3000, isBusy: never }), 3005);
	const busy = new Set([3105, 3106]);
	assert.equal(await pickFreePort({ start: 3105, isBusy: async (p: number) => busy.has(p) }), 3107);
});

test("assertPortUsable rejects reserved, busy and invalid ports", async () => {
	await assert.rejects(assertPortUsable(3002, { isBusy: never }), /reserved/);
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
	assert.equal(shouldRestoreNextEnv({ snapshot, written: null, current: "changed" }), true);
	assert.equal(shouldRestoreNextEnv({ snapshot, written: "ours", current: snapshot }), false);
	assert.equal(shouldRestoreNextEnv({ snapshot: null, written: "ours", current: "ours" }), false);
	assert.equal(shouldRestoreNextEnv({ snapshot, written: "ours", current: null }), false);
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

test("seedProfile: empty is a no-op and demo seeds data", async () => {
	await seedProfile("empty", tmp);
	await seedProfile("demo", tmp);
	assert.ok(fs.existsSync(path.join(tmp, "chats")));
});

test("assertOwnedScratch needs the lock's scratch, whether or not its pid is alive", () => {
	const lock = { pid: 9, scratch: "/x/lh-run.a", port: 3105 };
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
