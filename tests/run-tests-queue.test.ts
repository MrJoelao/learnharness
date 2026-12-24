import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

test("queued runners clean their own data and preserve supplied directories", () => {
	if (process.platform !== "linux") return;
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-queue-test-"));
	try {
		const bin = path.join(root, "bin");
		fs.mkdirSync(bin);
		fs.writeFileSync(path.join(bin, "flock"), "#!/bin/sh\nshift 2\nexec \"$@\" --not-a-real-node-option\n", { mode: 0o755 });
		const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, TMPDIR: root, PATH: `${bin}:${process.env.PATH}`, TEST_MEMORY_MAX: "off" };
		delete env.LH_DATA_DIR;
		delete env.LH_TEST_FULL_LOCKED;
		const run = () => spawnSync(process.execPath, ["scripts/run-tests.mjs"], { env, encoding: "utf8", timeout: 10000 });
		const result = run();
		assert.equal(result.status, 9, result.stderr);
		assert.deepEqual(fs.readdirSync(root).filter((name) => name.startsWith("lh-test-data-")), []);
		const supplied = path.join(root, "supplied");
		fs.mkdirSync(supplied);
		fs.writeFileSync(path.join(supplied, "marker"), "keep");
		env.LH_DATA_DIR = supplied;
		assert.equal(run().status, 9);
		assert.equal(fs.readFileSync(path.join(supplied, "marker"), "utf8"), "keep");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("interrupting a queued runner leaves no data directory", async () => {
	if (process.platform !== "linux") return;
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-queue-test-"));
	try {
		const bin = path.join(root, "bin");
		fs.mkdirSync(bin);
		fs.writeFileSync(path.join(bin, "flock"), "#!/bin/sh\necho ready >&2\nexec sleep 30\n", { mode: 0o755 });
		const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, TMPDIR: root, PATH: `${bin}:${process.env.PATH}` };
		delete env.LH_DATA_DIR;
		delete env.LH_TEST_FULL_LOCKED;
		const child = spawn(process.execPath, ["scripts/run-tests.mjs"], { env, stdio: ["ignore", "ignore", "pipe"] });
		await new Promise<void>((resolve, reject) => {
			let output = "";
			child.stderr.on("data", (chunk: Buffer) => {
				output += chunk.toString();
				if (output.includes("ready")) resolve();
			});
			child.once("error", reject);
		});
		child.kill("SIGTERM");
		const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
		assert.equal(code, 143);
		assert.deepEqual(fs.readdirSync(root).filter((name) => name.startsWith("lh-test-data-")), []);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});
