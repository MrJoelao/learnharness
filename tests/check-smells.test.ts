/**
 * scripts/check-smells.mjs: qlty smell totals against the merge-base.
 * Each test builds a temp git repo with a `dev` base branch and a feature branch.
 * Tests that need the real qlty binary return early when it is not installed.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";

const SCRIPT = path.resolve(import.meta.dirname, "..", "scripts", "check-smells.mjs");
const REPO_CONFIG = path.resolve(import.meta.dirname, "..", ".qlty", "qlty.toml");
const tmpRoots: string[] = [];

after(() => {
	for (const dir of tmpRoots) fs.rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function write(dir: string, files: Record<string, string>): void {
	for (const [file, content] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
		fs.writeFileSync(path.join(dir, file), content);
	}
}

function makeRepo(files: Record<string, string>, { devBranch = true } = {}): string {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-smells-test-")));
	tmpRoots.push(dir);
	git(dir, "init", "-q", "-b", devBranch ? "dev" : "main");
	git(dir, "config", "user.email", "t@example.com");
	git(dir, "config", "user.name", "t");
	git(dir, "config", "commit.gpgsign", "false");
	write(dir, { "README.md": "base\n", ".qlty/qlty.toml": fs.readFileSync(REPO_CONFIG, "utf8"), ...files });
	git(dir, "add", "-A", "-f");
	git(dir, "commit", "-q", "-m", "base");
	git(dir, "checkout", "-q", "-b", "feature");
	return dir;
}

function qltyPath(): string | null {
	const candidates = [process.env.QLTY_BIN, path.join(os.homedir(), ".qlty", "bin", "qlty")];
	for (const dir of (process.env.PATH ?? "").split(path.delimiter)) candidates.push(path.join(dir, "qlty"));
	return candidates.find((candidate) => candidate && fs.existsSync(candidate)) ?? null;
}

function run(cwd: string, env: Record<string, string> = {}, args: string[] = []): { code: number | null; out: string } {
	const full = { ...process.env, ...env };
	delete full.LH_RATCHET_BASE;
	const result = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, env: full, encoding: "utf8" });
	return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

/** A function whose cyclomatic complexity is `branches` + 1. */
function branchy(name: string, branches: number): string {
	const body = Array.from({ length: branches }, (_, i) => `\tif (a === ${i}) a++;`).join("\n");
	return `export function ${name}(a: number): number {\n${body}\n\treturn a;\n}\n`;
}

const NO_QLTY = { QLTY_BIN: "/nonexistent/qlty" };

test("a change that adds a complex function fails and names it", () => {
	if (!qltyPath()) return console.log("check-smells test: qlty not installed, skipping the real-binary check");
	const dir = makeRepo({ "src/a.ts": "export const a = 1;\n" });
	write(dir, { "src/a.ts": branchy("tangled", 30) });
	const result = run(dir);
	assert.equal(result.code, 1, result.out);
	assert.match(result.out, /src\/a\.ts/);
	assert.match(result.out, /function-complexity/);
	assert.match(result.out, /tangled/);
	assert.match(result.out, /do not loosen/);
});

test("splitting a complex function into simple ones passes", () => {
	if (!qltyPath()) return console.log("check-smells test: qlty not installed, skipping the real-binary check");
	const dir = makeRepo({ "src/a.ts": branchy("tangled", 30) });
	write(dir, { "src/a.ts": `${branchy("first", 10)}${branchy("second", 10)}${branchy("third", 10)}` });
	const result = run(dir);
	assert.equal(result.code, 0, result.out);
	assert.match(result.out, /check-smells: ok/);
});

test("a renamed file is compared with its old content", () => {
	if (!qltyPath()) return console.log("check-smells test: qlty not installed, skipping the real-binary check");
	const dir = makeRepo({ "src/a.ts": branchy("tangled", 30) });
	git(dir, "mv", "src/a.ts", "src/b.ts");
	const result = run(dir);
	assert.equal(result.code, 0, result.out);
});

test("splitting a file into new files and deleting it passes", () => {
	if (!qltyPath()) return console.log("check-smells test: qlty not installed, skipping the real-binary check");
	const dir = makeRepo({ "src/a.ts": `${branchy("first", 20)}${branchy("second", 20)}${branchy("third", 20)}` });
	write(dir, { "src/one.ts": branchy("first", 20), "src/two.ts": branchy("second", 20), "src/three.ts": branchy("third", 20) });
	git(dir, "rm", "-q", "src/a.ts");
	const result = run(dir);
	assert.equal(result.code, 0, result.out);
});

test("deleting a smelly file while adding a smaller smell elsewhere passes", () => {
	if (!qltyPath()) return console.log("check-smells test: qlty not installed, skipping the real-binary check");
	const dir = makeRepo({ "src/a.ts": branchy("big", 40), "src/b.ts": "export const b = 1;\n" });
	git(dir, "rm", "-q", "src/a.ts");
	write(dir, { "src/b.ts": branchy("small", 20) });
	const result = run(dir);
	assert.equal(result.code, 0, result.out);
});

test("loosening the head config does not hide a new smell", () => {
	if (!qltyPath()) return console.log("check-smells test: qlty not installed, skipping the real-binary check");
	const dir = makeRepo({ "src/a.ts": "export const a = 1;\n" });
	const config = fs.readFileSync(path.join(dir, ".qlty/qlty.toml"), "utf8");
	write(dir, { "src/a.ts": branchy("tangled", 30), ".qlty/qlty.toml": `exclude_patterns = ["src/**"]\n${config}` });
	const result = run(dir);
	assert.equal(result.code, 1, result.out);
});

test("a failing qlty exits 2", () => {
	const dir = makeRepo({ "src/a.ts": "export const a = 1;\n" });
	const fake = path.join(dir, "fake-qlty.sh");
	fs.writeFileSync(fake, '#!/bin/sh\necho "{\\"runs\\":[]}"\necho boom >&2\nexit 99\n', { mode: 0o755 });
	write(dir, { "src/a.ts": branchy("tangled", 30) });
	const result = run(dir, { QLTY_BIN: fake });
	assert.equal(result.code, 2, result.out);
	assert.match(result.out, /boom/);
});

test("untracked files are included", () => {
	if (!qltyPath()) return console.log("check-smells test: qlty not installed, skipping the real-binary check");
	const dir = makeRepo({ "src/a.ts": "export const a = 1;\n" });
	write(dir, { "src/new.ts": branchy("fresh", 30) });
	const result = run(dir);
	assert.equal(result.code, 1, result.out);
	assert.match(result.out, /src\/new\.ts/);
});

test("test files are not measured", () => {
	if (!qltyPath()) return console.log("check-smells test: qlty not installed, skipping the real-binary check");
	const dir = makeRepo({ "src/a.ts": "export const a = 1;\n" });
	write(dir, { "tests/a.test.ts": branchy("tangled", 30) });
	const result = run(dir);
	assert.equal(result.code, 0, result.out);
});

test("a missing qlty warns and exits 0", () => {
	const dir = makeRepo({ "src/a.ts": "export const a = 1;\n" });
	write(dir, { "src/a.ts": branchy("tangled", 30) });
	const result = run(dir, NO_QLTY);
	assert.equal(result.code, 0, result.out);
	assert.match(result.out, /qlty not found/);
});

test("a missing qlty fails when LH_REQUIRE_QLTY=1", () => {
	const dir = makeRepo({ "src/a.ts": "export const a = 1;\n" });
	const result = run(dir, { ...NO_QLTY, LH_REQUIRE_QLTY: "1" });
	assert.equal(result.code, 1, result.out);
	assert.match(result.out, /qlty is required here/);
});

test("no base warns and exits 0", () => {
	const dir = makeRepo({ "src/a.ts": "export const a = 1;\n" }, { devBranch: false });
	const result = run(dir, NO_QLTY);
	assert.equal(result.code, 0, result.out);
	assert.match(result.out, /no base found/);
});

test("an unresolvable explicit base exits 2", () => {
	const dir = makeRepo({ "src/a.ts": "export const a = 1;\n" });
	const result = run(dir, NO_QLTY, ["--base", "no-such-ref"]);
	assert.equal(result.code, 2, result.out);
});
