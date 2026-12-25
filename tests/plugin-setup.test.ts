import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import { setupPlugins } from "../scripts/setup-plugins.mjs";

async function fixture(run: (root: string, plugin: (id: string, sdk?: boolean, lock?: boolean) => void) => Promise<void> | void) {
	const root = mkdtempSync(path.join(tmpdir(), "lh-plugin-setup-"));
	mkdirSync(path.join(root, "plugins"));
	try {
		await run(root, (id, sdk = false, lock = true) => {
			const directory = path.join(root, "plugins", id);
			mkdirSync(directory, { recursive: true });
			writeFileSync(path.join(directory, "package.json"), JSON.stringify({ scripts: sdk ? { sdk: "generate-types" } : {} }));
			if (lock) writeFileSync(path.join(directory, "package-lock.json"), "{}");
		});
	} finally { rmSync(root, { recursive: true, force: true }); }
}

test("plugin setup generates SDKs before locked installs in deterministic source-package order", async () => {
	await fixture(async (root, plugin) => {
		plugin("z-types", true); plugin("a-javascript");
		mkdirSync(path.join(root, "plugins", "not-a-package"));
		mkdirSync(path.join(root, "data", "plugins", "learner-installation"), { recursive: true });
		const calls: { args: string[]; cwd: string }[] = [];
		await setupPlugins(root, { concurrency: 1, run: async (args: string[], cwd: string) => { calls.push({ args, cwd }); } });
		assert.deepEqual(calls, [
			{ args: ["ci", "--prefer-offline", "--no-audit", "--no-fund"], cwd: path.join(root, "plugins", "a-javascript") },
			{ args: ["run", "sdk"], cwd: path.join(root, "plugins", "z-types") },
			{ args: ["ci", "--prefer-offline", "--no-audit", "--no-fund"], cwd: path.join(root, "plugins", "z-types") },
		]);
		assert.ok(calls.every(call => !call.args.some(arg => ["build", "install", "test"].includes(arg))), "Setup never builds, copies, enables or runs plugins");
	});
});

test("plugin setup runs independent packages concurrently up to the concurrency cap", async () => {
	await fixture(async (root, plugin) => {
		plugin("a-one"); plugin("b-two"); plugin("c-three");
		let inFlight = 0;
		let peak = 0;
		await setupPlugins(root, {
			concurrency: 2,
			run: async () => {
				inFlight += 1;
				peak = Math.max(peak, inFlight);
				await new Promise(resolve => setTimeout(resolve, 15));
				inFlight -= 1;
			},
		});
		assert.equal(peak, 2);
	});
});

test("plugin setup refuses missing lockfiles before starting any installs", async () => {
	await fixture(async (root, plugin) => {
		plugin("a-valid", true); plugin("z-unlocked", false, false);
		const calls: unknown[] = [];
		await assert.rejects(() => setupPlugins(root, { run: async (...args: unknown[]) => { calls.push(args); } }), /z-unlocked.*package-lock\.json/);
		assert.deepEqual(calls, []);
	});
});

test("plugin setup stops at a failed SDK generation rather than installing that or later packages", async () => {
	await fixture(async (root, plugin) => {
		plugin("a-types", true); plugin("z-later");
		const calls: string[][] = [];
		await assert.rejects(() => setupPlugins(root, { concurrency: 1, run: (args: string[]) => { calls.push(args); throw new Error("SDK failed"); } }), /SDK failed/);
		assert.deepEqual(calls, [["run", "sdk"]]);
	});
});

test("plugin setup stops at a failed locked install", async () => {
	await fixture(async (root, plugin) => {
		plugin("a-first"); plugin("z-later");
		const calls: string[][] = [];
		await assert.rejects(() => setupPlugins(root, { concurrency: 1, run: (args: string[]) => { calls.push(args); throw new Error("Locked install failed"); } }), /Locked install failed/);
		assert.deepEqual(calls, [["ci", "--prefer-offline", "--no-audit", "--no-fund"]]);
	});
});

