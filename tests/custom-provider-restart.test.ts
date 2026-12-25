/** No real endpoints/accounts. Actual process death and cold startup, not HMR. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { after, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { CUSTOM_AUTH_BINDING } from "../src/core/custom-provider-auth.ts";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-custom-restart-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const base = "http://first.invalid/v1";
const fastLoader = pathToFileURL(path.resolve(import.meta.dirname, "..", "scripts", "lib", "fast-ts-loader.mjs")).href;
function profile() {
	const home = fs.mkdtempSync(path.join(root, "case-"));
	const id = "a".repeat(32);
	fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ version: 1, appearance: { theme: "catppuccin-mocha" }, customProvider: { baseUrl: base, authMode: "apiKey", credentialBindingId: id, models: [{ id: "m" }] } }));
	fs.writeFileSync(path.join(home, "auth.json"), JSON.stringify({ CUSTOM_OPENAI_API_KEY: "fixture-old-key", OTHER_PROVIDER_KEY: "untouched", future: { preserve: true }, [CUSTOM_AUTH_BINDING]: JSON.stringify({ version: 1, id, baseUrl: base, authMode: "apiKey", fileKeyBaseUrl: base }) }), { mode: 0o600 });
	return home;
}
function child(home: string, mode: "mutate" | "inspect", action = "key", fault = "none", envKey?: string): Promise<{ exit: number | null; data: Record<string, unknown> }> {
	return new Promise((resolve, reject) => {
		const proc = spawn(process.execPath, ["--import", fastLoader, "tests/helpers/custom-provider-crash.ts", mode, action, fault], {
			cwd: process.cwd(),
			env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, NODE_ENV: "test", LH_DATA_DIR: home, LH_AUTH_FILE: path.join(home, "auth.json"), LH_IGNORE_ENV_KEYS: "0", ...(process.env.NODE_COMPILE_CACHE ? { NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE } : {}), ...(envKey ? { CUSTOM_OPENAI_API_KEY: envKey } : {}) },
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		const timer = setTimeout(() => { proc.kill("SIGKILL"); reject(new Error(`child timed out: ${mode} ${action} ${fault}`)); }, 15000);
		proc.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
		proc.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
		proc.on("error", (err) => { clearTimeout(timer); reject(err); });
		proc.on("close", (status) => {
			clearTimeout(timer);
			try {
				assert.ok(status === 0 || status === 77, `${status}: ${stderr}`);
				resolve({ exit: status, data: stdout.trim() ? JSON.parse(stdout.trim().split("\n").at(-1)!) : undefined });
			} catch (err) {
				reject(err);
			}
		});
	});
}
async function closed(home: string, envKey?: string) {
	const { data } = await child(home, "inspect", "key", "none", envKey);
	assert.equal(data.enabled, false); assert.deepEqual(data.requests, []); assert.equal(data.metadataInEnv, false);
	assert.ok(!(data.statusIds as string[]).includes(CUSTOM_AUTH_BINDING));
}
describe("custom provider restart", { concurrency: true }, () => {
	test("cold restart refuses the new auth/old URL gap and double-I/O failure, with or without env", async () => {
		await Promise.all(["after-auth", "double-io"].map(async (fault) => {
			const home = profile(); const result = await child(home, "mutate", "key", fault);
			if (fault === "after-auth") assert.equal(result.exit, 77); else assert.equal(result.data.status, 500);
			await Promise.all([closed(home), closed(home, "fixture-real-env")]);
			const auth = JSON.parse(fs.readFileSync(path.join(home, "auth.json"), "utf8"));
			assert.equal(auth.OTHER_PROVIDER_KEY, "untouched"); assert.deepEqual(auth.future, { preserve: true });
		}));
	});
	test("failed auth publication retains old matching setup; landed settings plus restored auth fails closed", async () => {
		const home = profile(); assert.equal((await child(home, "mutate", "key", "auth-before-rename")).data.status, 500);
		const old = (await child(home, "inspect")).data; assert.equal(old.enabled, true); const oldReqs = old.requests as Array<{ url: string; authorization: string }>; assert.equal(oldReqs[0]?.url, base + "/chat/completions"); assert.equal(oldReqs[0]?.authorization, "Bearer fixture-old-key");
		const other = profile(); assert.equal((await child(other, "mutate", "key", "settings-landed")).data.status, 500); await closed(other);
	});
	test("clear/disconnect half commits stay closed across restart even with genuine env keys", async () => {
		await Promise.all(["keyless", "disconnect"].flatMap((action) => ["after-auth", "double-io"].map(async (fault) => {
			const home = profile(); await child(home, "mutate", action, fault, "fixture-real-env"); await closed(home, "fixture-real-env");
		})));
	});
	test("successful keyless checks only binding; disconnect tombstone blocks latent env after restart", async () => {
		const home = profile(); assert.equal((await child(home, "mutate", "keyless", "none", "fixture-real-env")).data.status, 200);
		const state = (await child(home, "inspect", "key", "none", "fixture-real-env")).data; assert.equal(state.enabled, true); assert.equal((state.requests as Array<{ authorization: string }>)[0]?.authorization, "Bearer not-needed");
		assert.equal((await child(home, "mutate", "disconnect", "none", "fixture-real-env")).data.status, 200); await closed(home, "fixture-real-env");
	});
	test("env reuse never reauthorizes a shadowed file key for another destination", async () => {
		const home = profile(); assert.equal((await child(home, "mutate", "envMove", "none", "fixture-real-env")).data.status, 200);
		const live = (await child(home, "inspect", "key", "none", "fixture-real-env")).data; assert.equal(live.enabled, true); const liveReqs = live.requests as Array<{ url: string; authorization: string }>; assert.equal(liveReqs[0]?.url, "http://second.invalid/v1/chat/completions"); assert.equal(liveReqs[0]?.authorization, "Bearer fixture-real-env");
		await closed(home);
		const auth = JSON.parse(fs.readFileSync(path.join(home, "auth.json"), "utf8")); assert.equal(JSON.parse(auth[CUSTOM_AUTH_BINDING]).fileKeyBaseUrl, base); assert.equal(auth.CUSTOM_OPENAI_API_KEY, "fixture-old-key");
		assert.equal((await child(home, "mutate", "reuse")).data.status, 200); assert.equal(((await child(home, "inspect")).data.requests as Array<{ authorization: string }>)[0]?.authorization, "Bearer fixture-old-key");
	});
	test("unbound development records require explicit manual reauthorization, never automatic migration", async () => {
		const home = profile(); const file = path.join(home, "auth.json"); const auth = JSON.parse(fs.readFileSync(file, "utf8")); delete auth[CUSTOM_AUTH_BINDING]; fs.writeFileSync(file, JSON.stringify(auth));
		await Promise.all([closed(home), closed(home, "fixture-real-env")]);
		assert.equal((await child(home, "mutate", "reuse")).data.status, 200); assert.equal((await child(home, "inspect")).data.enabled, true);
	});
	test("malformed/unreadable private snapshots are never rewritten or used, unrelated bytes survive", async () => {
		await Promise.all(['{"OTHER_PROVIDER_KEY":"do-not-erase",', '[]', JSON.stringify({ OTHER_PROVIDER_KEY: "do-not-erase", [CUSTOM_AUTH_BINDING]: "not-json" })].map(async (raw) => {
			const home = profile(); const file = path.join(home, "auth.json"); fs.writeFileSync(file, raw);
			await closed(home, "fixture-real-env"); assert.equal((await child(home, "mutate")).data.status, 500); assert.equal(fs.readFileSync(file, "utf8"), raw);
		}));
		const home = profile(); const file = path.join(home, "auth.json"); const before = fs.readFileSync(file, "utf8");
		assert.equal((await child(home, "mutate", "key", "unreadable")).data.status, 500); assert.equal(fs.readFileSync(file, "utf8"), before);
		assert.equal((await child(home, "inspect", "key", "unreadable", "fixture-real-env")).data.enabled, false);
	});
	test("missing auth file initializes normally with explicit new key, preserving other settings", async () => {
		const home = profile(); fs.unlinkSync(path.join(home, "auth.json")); await closed(home);
		assert.equal((await child(home, "mutate")).data.status, 200); const live = (await child(home, "inspect")).data; assert.equal(live.enabled, true); assert.equal((live.requests as Array<{ authorization: string }>)[0]?.authorization, "Bearer fixture-new-key");
		assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, "settings.json"), "utf8")).appearance, { theme: "catppuccin-mocha" });
	});
});
