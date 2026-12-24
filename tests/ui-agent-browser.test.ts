import assert from "node:assert/strict";
import test from "node:test";
import { buildAgentEnv, buildArgv, checkBrowserArgs, cleanAgentEnv, isAllowedScreenshotPath, profileDir, sessionName } from "../scripts/ui/agent-browser.mjs";
import { needsNoSandbox, resolveChrome } from "../scripts/ui/chrome.mjs";
import { assertLoopbackUrl, assertQaInstance } from "../scripts/ui/target-guard.mjs";

test("checkBrowserArgs allows page commands and extracts the navigation target", () => {
	const open = checkBrowserArgs(["open", "http://localhost:3105/x", "--json"]);
	assert.deepEqual(open.ok && open.urls, ["http://localhost:3105/x"]);
	const snap = checkBrowserArgs(["snapshot", "-i", "-d", "3"]);
	assert.deepEqual(snap.ok && snap.urls, []);
	const shot = checkBrowserArgs(["screenshot", "artifacts/ui/a.png", "--full"]);
	assert.equal(shot.ok && shot.screenshotPath, "artifacts/ui/a.png");
	assert.equal(checkBrowserArgs(["set", "viewport", "390", "844"]).ok, true);
	assert.equal(checkBrowserArgs(["set", "viewport", "1440", "900"]).ok, true);
	assert.equal(checkBrowserArgs(["set", "offline", "on"]).ok, false);
	assert.equal(checkBrowserArgs(["set", "viewport", "0", "844"]).ok, false);
});

test("checkBrowserArgs refuses owner flags and risky commands", () => {
	for (const args of [[], ["--cdp", "9222", "open", "http://localhost:1"], ["--profile", "Default", "snapshot"], ["--auto-connect", "snapshot"], ["--config", "x", "snapshot"], ["--session=x", "snapshot"], ["--executable-path", "/bin/sh", "open"]]) {
		assert.equal(checkBrowserArgs(args).ok, false, args.join(" "));
	}
	for (const cmd of ["connect", "auth", "storage", "network", "tab", "batch", "plugin", "state", "profiles", "upload", "record"]) {
		assert.equal(checkBrowserArgs([cmd]).ok, false, cmd);
	}
});

test("navigation targets: loopback and the QA instance port pass, everything else is refused", () => {
	const lock = { version: 2, token: "t", createdAt: 0, pid: 1, owner: { pid: 1, start: null }, state: "ready", scratch: "/tmp/lh-run.x", port: 3105 } as never;
	const allowed = (raw: string) => assertQaInstance(assertLoopbackUrl(raw), lock, () => true);
	allowed("http://localhost:3105/chat");
	for (const raw of ["https://example.com", "http://localhost:3000/", "http://127.0.0.1.evil.test:3105/", "file:///etc/passwd", "localhost:3105", "javascript:alert(1)"]) {
		assert.throws(() => allowed(raw), Error, raw);
	}
	assert.throws(() => assertQaInstance(new URL("http://localhost:3105/"), lock, () => false), /no running QA instance/);
});

test("session and profile are derived from the scratch, so worktrees never share them", () => {
	assert.equal(sessionName("/tmp/lh-run.AbC123"), "lh-lh-run-AbC123");
	assert.notEqual(sessionName("/tmp/lh-run.a"), sessionName("/tmp/lh-run.b"));
	assert.equal(profileDir("/tmp/lh-run.a"), "/tmp/lh-run.a/agent-browser-profile");
	const argv = buildArgv({ args: ["snapshot"], scratch: "/tmp/lh-run.a", configFile: "/repo/.cache/ui-browser/agent-browser.json" });
	assert.deepEqual(argv, ["--config", "/repo/.cache/ui-browser/agent-browser.json", "--session", "lh-lh-run-a", "--profile", "/tmp/lh-run.a/agent-browser-profile", "snapshot"]);
});

test("environment: AGENT_BROWSER_* is stripped, Chrome path set, --no-sandbox only when needed", () => {
	const base = { PATH: "/bin", AGENT_BROWSER_CDP: "9222", AGENT_BROWSER_PROFILE: "/home/u/.config/google-chrome", AGENT_BROWSER_PROVIDER: "x" };
	assert.deepEqual(cleanAgentEnv(base), { PATH: "/bin" });
	assert.deepEqual(buildAgentEnv({ chrome: "/c", noSandbox: false, base }), { PATH: "/bin", AGENT_BROWSER_EXECUTABLE_PATH: "/c" });
	assert.deepEqual(buildAgentEnv({ chrome: "/c", noSandbox: true, base }), { PATH: "/bin", AGENT_BROWSER_EXECUTABLE_PATH: "/c", AGENT_BROWSER_ARGS: "--no-sandbox" });
});

test("screenshots stay under artifacts/ui or the scratch", () => {
	assert.equal(isAllowedScreenshotPath("/repo/artifacts/ui/a.png", "/tmp/s", "/repo"), true);
	assert.equal(isAllowedScreenshotPath("/tmp/s/a.png", "/tmp/s", "/repo"), true);
	assert.equal(isAllowedScreenshotPath("/repo/artifacts/ui/../../../etc/x.png", "/tmp/s", "/repo"), false);
	assert.equal(isAllowedScreenshotPath("/home/u/a.png", "/tmp/s", "/repo"), false);
	assert.equal(isAllowedScreenshotPath("artifacts/ui/a.png", "/tmp/s", "/repo"), true);
	assert.equal(isAllowedScreenshotPath("a.png", "/tmp/s", "/repo"), false);
});

test("needsNoSandbox: only on Linux with root or restricted user namespaces", () => {
	const proc = (flags: Record<string, string>) => (name: string) => flags[name] ?? null;
	assert.equal(needsNoSandbox({ platform: "darwin", uid: 0, readProc: proc({}) }), false);
	assert.equal(needsNoSandbox({ platform: "linux", uid: 1000, readProc: proc({}) }), false);
	assert.equal(needsNoSandbox({ platform: "linux", uid: 0, readProc: proc({}) }), true);
	assert.equal(needsNoSandbox({ platform: "linux", uid: 1000, readProc: proc({ apparmor_restrict_unprivileged_userns: "1" }) }), true);
	assert.equal(needsNoSandbox({ platform: "linux", uid: 1000, readProc: proc({ unprivileged_userns_clone: "0" }) }), true);
});

test("resolveChrome order: env, system, project cache; missing env path is an error", () => {
	const none = () => false;
	assert.deepEqual(resolveChrome({ env: { CHROME_PATH: "/e" }, exists: (p) => p === "/e", cacheFinder: () => "/c" }), { path: "/e", source: "env CHROME_PATH" });
	assert.throws(() => resolveChrome({ env: { CHROME_PATH: "/gone" }, exists: none }), /does not exist/);
	assert.equal(resolveChrome({ env: {}, exists: (p) => p === "/usr/bin/chromium", cacheFinder: () => "/c" }).source, "system");
	assert.deepEqual(resolveChrome({ env: {}, exists: none, cacheFinder: () => "/c" }), { path: "/c", source: "project cache" });
	assert.throws(() => resolveChrome({ env: {}, exists: none, cacheFinder: () => null }), /ui:browser:setup/);
});

test("ui:browser close with no running instance is a successful no-op", async () => {
	const { spawnSync } = await import("node:child_process");
	const dir = (await import("node:fs")).mkdtempSync((await import("node:path")).join((await import("node:os")).tmpdir(), "lh-nobrowser-"));
	spawnSync("git", ["init", "-q", dir]);
	const script = (await import("node:path")).resolve("scripts/ui/agent-browser.mjs");
	const res = spawnSync(process.execPath, [script, "close"], { cwd: dir, encoding: "utf8", env: { ...process.env, LH_UI_ROOT: dir } });
	assert.equal(res.status, 0, res.stderr);
	assert.match(res.stdout, /nothing to close/);
});
