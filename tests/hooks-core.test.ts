/**
 * Hook core tests: the agent-agnostic lint and stop-gate logic in scripts/hooks/core.
 * Temp git repos, a fake verify command and a fake eslint binary; no real verify/eslint runs.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { lintFile } from "../scripts/hooks/core/lint-file.mjs";
import { sessionStart, stopCheck } from "../scripts/hooks/core/stop-gate.mjs";

type StopResult = { action: "allow" | "block" | "warn"; reason?: string; message?: string };
type LintResult = { status: "ok" | "skip" | "errors"; message: string };
const stopCheckTyped = stopCheck as (input: {
	sessionId: string;
	cwd: string;
	verifyCommand?: string[];
}) => Promise<StopResult>;
const sessionStartTyped = sessionStart as (input: { sessionId: string; cwd: string }) => void;
const lintFileTyped = lintFile as (input: { filePath: string; cwd: string }) => LintResult;

const tmpRoots: string[] = [];
const sessions: string[] = [];

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function makeRepo(): string {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-hooks-test-")));
	tmpRoots.push(dir);
	git(dir, "init", "-q", "-b", "main");
	git(dir, "config", "user.email", "t@example.com");
	git(dir, "config", "user.name", "t");
	git(dir, "config", "commit.gpgsign", "false");
	fs.writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "init");
	fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), "node_modules/\n");
	fs.mkdirSync(path.join(dir, "node_modules", ".bin"), { recursive: true });
	return dir;
}

function newSession(): string {
	const id = `hooks-core-test-${process.pid}-${Math.random().toString(36).slice(2)}`;
	sessions.push(id);
	return id;
}

const FAIL = ["node", "-e", "console.log('boom'); process.exit(1)"];
const PASS = ["node", "-e", "process.exit(0)"];

after(() => {
	for (const dir of tmpRoots) fs.rmSync(dir, { recursive: true, force: true });
	for (const id of sessions) fs.rmSync(path.join(os.tmpdir(), `lh-stop-verify-${id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80)}.json`), { force: true });
});

test("stop gate allows when no code changed", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	const result = await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL });
	assert.deepEqual(result, { action: "allow" });
});

test("stop gate blocks 3 times on a failing verify, then warns; a new edit resets", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");

	for (let i = 1; i <= 3; i++) {
		const result = await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL });
		assert.equal(result.action, "block");
		assert.match(result.reason ?? "", new RegExp(`block ${i}/3`));
		assert.match(result.reason ?? "", /boom/);
	}
	const warned = await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL });
	assert.equal(warned.action, "warn");
	assert.match(warned.message ?? "", /still failing/);

	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 3;\n");
	const reset = await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL });
	assert.equal(reset.action, "block");
	assert.match(reset.reason ?? "", /block 1\/3/);
});

test("stop gate passes once verify passes and does not rerun on the same fingerprint", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	assert.deepEqual(await stopCheckTyped({ sessionId, cwd, verifyCommand: PASS }), { action: "allow" });
	assert.deepEqual(await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL }), { action: "allow" });
});

test("stop gate does not rerun verify for non-code edits after a pass", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	assert.deepEqual(await stopCheckTyped({ sessionId, cwd, verifyCommand: PASS }), { action: "allow" });
	fs.writeFileSync(path.join(cwd, "NOTES.md"), "notes\n");
	assert.deepEqual(await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL }), { action: "allow" });
});

test("stop gate verifies hand edits to generated docs", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.mkdirSync(path.join(cwd, "docs", "plugin-api"), { recursive: true });
	fs.writeFileSync(path.join(cwd, "docs", "plugin-api", "index.md"), "# edited\n");
	assert.equal((await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL })).action, "block");
});

test("stop gate warns instead of blocking when node_modules is missing", async () => {
	const cwd = makeRepo();
	fs.rmSync(path.join(cwd, "node_modules"), { recursive: true, force: true });
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	const result = await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL });
	assert.equal(result.action, "warn");
	assert.match(result.message ?? "", /npm ci/);
});

test("stop gate ignores next-env.d.ts", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "next-env.d.ts"), "// generated\n");
	assert.deepEqual(await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL }), { action: "allow" });
});

test("stop gate verifies a new branch with commits", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	git(cwd, "switch", "-q", "-c", "feature");
	assert.deepEqual(await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL }), { action: "allow" });
	fs.writeFileSync(path.join(cwd, "b.ts"), "export const b = 1;\n");
	git(cwd, "add", "-A");
	git(cwd, "commit", "-q", "-m", "feature work");
	const result = await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL });
	assert.equal(result.action, "block");
});

test("stop gate allows outside a git repo", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hooks-nogit-"));
	tmpRoots.push(dir);
	assert.deepEqual(await stopCheckTyped({ sessionId: newSession(), cwd: dir, verifyCommand: FAIL }), { action: "allow" });
});

test("stop gate state writes leave valid JSON and no temp files", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	for (let i = 0; i < 2; i++) await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL });
	const state = JSON.parse(fs.readFileSync(path.join(os.tmpdir(), `lh-stop-verify-${sessionId}.json`), "utf8"));
	assert.equal(typeof state.roots, "object");
	const leftovers = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith(`lh-stop-verify-${sessionId}`) && name.endsWith(".tmp"));
	assert.deepEqual(leftovers, []);
});

function makeLintRepo(eslintExit: number): string {
	const dir = makeRepo();
	const bin = path.join(dir, "node_modules", "eslint", "bin");
	fs.mkdirSync(bin, { recursive: true });
	const script = eslintExit === 0 ? "process.exit(0);" : `process.stdout.write(process.argv.slice(2).join(" ") + "\\n  1:1  error  bad thing  no-bad\\n"); process.exit(${eslintExit});`;
	fs.writeFileSync(path.join(bin, "eslint.js"), script);
	return dir;
}

test("lintFile reports ok for clean files", () => {
	const cwd = makeLintRepo(0);
	assert.deepEqual(lintFileTyped({ filePath: "a.ts", cwd }), { status: "ok", message: "" });
});

test("lintFile reports errors with the Claude-compatible message", () => {
	const cwd = makeLintRepo(1);
	const result = lintFileTyped({ filePath: path.join(cwd, "a.ts"), cwd });
	assert.equal(result.status, "errors");
	assert.match(result.message, /^ESLint errors in a\.ts \(fix before continuing\):\n/);
	assert.match(result.message, /bad thing/);
	assert.ok(result.message.endsWith("\n"));
});

test("lintFile skips non-lintable, missing, eslint-crash and non-repo files", () => {
	const cwd = makeLintRepo(2);
	fs.writeFileSync(path.join(cwd, "notes.md"), "x\n");
	assert.equal(lintFileTyped({ filePath: "notes.md", cwd }).status, "skip");
	assert.equal(lintFileTyped({ filePath: "missing.ts", cwd }).status, "skip");
	assert.equal(lintFileTyped({ filePath: "a.ts", cwd }).status, "skip");
	const bare = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hooks-nogit-"));
	tmpRoots.push(bare);
	fs.writeFileSync(path.join(bare, "x.ts"), "x\n");
	assert.equal(lintFileTyped({ filePath: "x.ts", cwd: bare }).status, "skip");
});
