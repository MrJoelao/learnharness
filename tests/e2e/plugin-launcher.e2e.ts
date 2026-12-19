import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import puppeteer from "puppeteer-core";
import { findChrome } from "../../scripts/isolated-env.mjs";
import { needsNoSandbox } from "../../scripts/ui/chrome.mjs";
import { openPage, scaled } from "./harness.ts";

const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = path.join(ROOT, "scripts", "ui", "cli.mjs");
// Any generic example bundle serves as a fixture; the launcher has no knowledge of it.
const FIXTURE = path.join(ROOT, "examples", "plugins", "multi-mode", "dist");
const UI_TIMEOUT = scaled(60_000);

type Ready = {
	url: string;
	scratch: string;
	plugins: { id: string; status: string; modes: { modeId: string }[]; workspaces: { modeId: string; id: string; url: string }[] }[];
};

async function cli(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
	try {
		const { stdout, stderr } = await run(process.execPath, [CLI, ...args], { cwd: ROOT, timeout: scaled(480_000) });
		return { code: 0, stdout, stderr };
	} catch (error) {
		const e = error as { code?: number; stdout?: string; stderr?: string };
		return { code: e.code ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
	}
}

const jsonLine = (stdout: string): Ready => JSON.parse(stdout.trim().split("\n").at(-1) ?? "");

describe("e2e plugin launcher", { timeout: scaled(900_000) }, () => {
	let scratch: string | undefined;
	after(async () => {
		if (scratch && fs.existsSync(scratch)) await cli("stop", scratch);
	});

	it("exit 3 for an invalid bundle, before any boot", async () => {
		const result = await cli("start", "--plugin", path.join(ROOT, "does-not-exist"), "--json");
		assert.equal(result.code, 3, result.stderr);
		assert.equal(result.stdout.trim(), "");
	});

	it("loads a bundle, opens a workspace, survives restart, and stop cleans up", async () => {
		const fixtureId = (JSON.parse(fs.readFileSync(path.join(FIXTURE, "manifest.json"), "utf8")) as { id: string }).id;
		const started = await cli("start", "--plugin", FIXTURE, "--json", "--open", "recall-lab");
		assert.equal(started.code, 0, started.stderr);
		const ready = jsonLine(started.stdout);
		console.log(JSON.stringify(ready));
		scratch = ready.scratch;
		const plugin = ready.plugins[0];
		assert.ok(plugin);
		const workspace = plugin.workspaces[0];
		assert.ok(workspace);
		assert.equal(plugin.id, fixtureId);
		assert.equal(plugin.status, "active");
		assert.equal(plugin.workspaces.length, 1);

		const browser = await puppeteer.launch({ executablePath: findChrome(), args: needsNoSandbox() ? ["--no-sandbox"] : [], headless: true });
		try {
			const page = await openPage(browser);
			await page.goto(workspace.url, { waitUntil: "networkidle2", timeout: UI_TIMEOUT });
			await page.waitForSelector("main, [role='main'], body", { timeout: UI_TIMEOUT });
			await new Promise((r) => setTimeout(r, 2000));
			const text = await page.evaluate(() => document.body.innerText);
			assert.ok(!text.includes("Plugin Error"), `workspace shows a plugin error:\n${text.slice(0, 500)}`);
		} finally {
			await browser.close();
		}

		const restarted = await cli("restart", ready.scratch, "--plugin", FIXTURE, "--json");
		assert.equal(restarted.code, 0, restarted.stderr);
		const again = jsonLine(restarted.stdout);
		assert.equal(again.scratch, ready.scratch);
		assert.equal(again.plugins[0]?.status, "active");
		assert.equal(fs.existsSync(path.join(ready.scratch, "kept")), false, "kept marker removed after a fully successful restart");
		assert.deepEqual(again.plugins[0]?.workspaces.map((w) => w.id), [workspace.id]);

		const stopped = await cli("stop", ready.scratch);
		assert.equal(stopped.code, 0, stopped.stderr);
		assert.equal(fs.existsSync(ready.scratch), false);
		const lock = path.join(execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: ROOT, encoding: "utf8" }).trim(), "lh-ui-instance.json");
		assert.ok(!fs.existsSync(lock) || JSON.parse(fs.readFileSync(lock, "utf8")).scratch !== ready.scratch);
	});
});
