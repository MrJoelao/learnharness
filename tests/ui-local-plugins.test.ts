import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import * as http from "node:http";
import { ActivationError, BundleError, inspectBundle, installBundles, planBundles, stageBundles, waitPluginsActive } from "../scripts/ui/local-plugins.mjs";
import { mergePluginsState } from "../scripts/ui/plugin-install.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const FIXTURE = path.join(ROOT, "examples", "plugins", "multi-mode", "dist");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-local-plugins-test-")));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

let counter = 0;
/** A fresh plugin root with dist/ copied from the fixture, manifest id rewritten to `id`. */
function makeBundle(id = "multi-mode"): string {
	const root = path.join(tmp, `bundle-${counter++}`);
	fs.cpSync(FIXTURE, path.join(root, "dist"), { recursive: true });
	const file = path.join(root, "dist", "manifest.json");
	fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), id }));
	return root;
}

const rejects = (fn: () => unknown, pattern: RegExp) => assert.throws(fn, (error: unknown) => error instanceof BundleError && pattern.test(error.message));

test("accepts a plugin root or its dist dir and reads the id from the manifest", () => {
	const root = makeBundle("my-plugin");
	assert.deepEqual(inspectBundle(root), { id: "my-plugin", dist: path.join(root, "dist") });
	assert.deepEqual(inspectBundle(path.join(root, "dist")), { id: "my-plugin", dist: path.join(root, "dist") });
});

test("a source root with its own manifest.json still resolves to dist/", () => {
	const root = makeBundle("my-plugin");
	fs.copyFileSync(path.join(root, "dist", "manifest.json"), path.join(root, "manifest.json"));
	assert.deepEqual(inspectBundle(root), { id: "my-plugin", dist: path.join(root, "dist") });
});

test("rejects a missing dist/manifest.json and a missing directory", () => {
	const empty = path.join(tmp, "empty");
	fs.mkdirSync(empty);
	rejects(() => inspectBundle(empty), /missing dist\/manifest\.json/);
	rejects(() => inspectBundle(path.join(tmp, "nope")), /no such plugin directory/);
});

test("rejects symlinks: the input itself and any file inside dist", () => {
	const root = makeBundle();
	const link = path.join(tmp, "link-to-root");
	fs.symlinkSync(root, link);
	rejects(() => inspectBundle(link), /symlink/);
	fs.symlinkSync("/etc/hostname", path.join(root, "dist", "leak.txt"));
	rejects(() => inspectBundle(root), /symlink not allowed/);
});

test("accepts a relative-looking path with .. that resolves to a real bundle", () => {
	const root = makeBundle("my-plugin");
	assert.deepEqual(inspectBundle(`${root}/dist/../dist`), { id: "my-plugin", dist: path.join(root, "dist") });
});

test("rejects dev-only dist/dev and dist/harness.json", () => {
	const withDev = makeBundle();
	fs.mkdirSync(path.join(withDev, "dist", "dev"));
	rejects(() => inspectBundle(withDev), /dev-only/);
	const withHarness = makeBundle();
	fs.writeFileSync(path.join(withHarness, "dist", "harness.json"), "{}");
	rejects(() => inspectBundle(withHarness), /dev-only/);
});

test("rejects an invalid plugin id", () => {
	rejects(() => inspectBundle(makeBundle("Bad_ID")), /invalid plugin id/);
	rejects(() => inspectBundle(makeBundle("../escape")), /invalid plugin id/);
});

test("rejects duplicate ids and built-in collisions", () => {
	rejects(() => planBundles([makeBundle("same-id"), makeBundle("same-id")]), /duplicate plugin id/);
	rejects(() => planBundles([makeBundle("flashcards")], { reservedIds: ["flashcards"] }), /collides with a built-in/);
	assert.equal(planBundles([makeBundle("one-a"), makeBundle("one-b")]).length, 2);
});

test("mergePluginsState keeps existing flags and sets communityEnabled", () => {
	const data = path.join(tmp, "state-data");
	fs.mkdirSync(data);
	mergePluginsState(data, { a: true });
	mergePluginsState(data, { b: true }, { communityEnabled: true });
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, "plugins-state.json"), "utf8")), {
		version: 1,
		enabled: { a: true, b: true },
		communityEnabled: true,
	});
});

test("installBundles copies dist only into the scratch, enables and trusts it; a rebuild changes the revision", () => {
	const scratch = fs.mkdtempSync(path.join(tmp, "lh-run."));
	const dataDir = path.join(scratch, "data");
	fs.mkdirSync(dataDir);
	const root = makeBundle("fixture-plugin");
	const bundles = planBundles([root]);
	const first = installBundles({ root: ROOT, scratch, dataDir, bundles })["fixture-plugin"];
	assert.ok(first);
	assert.match(first, /^[0-9a-f]{64}$/);
	assert.ok(fs.existsSync(path.join(dataDir, "plugins", "fixture-plugin", "dist", "manifest.json")));
	const state = JSON.parse(fs.readFileSync(path.join(dataDir, "plugins-state.json"), "utf8"));
	assert.equal(state.communityEnabled, true);
	assert.equal(state.enabled["fixture-plugin"], true);
	const trust = JSON.parse(fs.readFileSync(path.join(dataDir, "sync", "trusted-plugins.json"), "utf8"));
	assert.equal(trust.approved["fixture-plugin"].revision, first);

	fs.appendFileSync(path.join(root, "dist", "main.js"), "\n// rebuilt\n");
	const second = installBundles({ root: ROOT, scratch, dataDir, bundles })["fixture-plugin"];
	assert.notEqual(second, first);
});

test("installBundles reports the host's own validation error", () => {
	const scratch = fs.mkdtempSync(path.join(tmp, "lh-run."));
	const dataDir = path.join(scratch, "data");
	fs.mkdirSync(dataDir);
	const root = makeBundle("broken-plugin");
	const file = path.join(root, "dist", "manifest.json");
	fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), apiVersion: 2 }));
	rejects(() => installBundles({ root: ROOT, scratch, dataDir, bundles: planBundles([root]) }), /apiVersion/);
});

test("an invalid rebuild is rejected at staging and leaves the installed bundle untouched", () => {
	const scratch = fs.mkdtempSync(path.join(tmp, "lh-run."));
	const dataDir = path.join(scratch, "data");
	fs.mkdirSync(dataDir);
	const root = makeBundle("stable-plugin");
	const bundles = planBundles([root]);
	installBundles({ root: ROOT, scratch, dataDir, bundles });
	const installed = path.join(dataDir, "plugins", "stable-plugin", "dist", "manifest.json");
	const before = fs.readFileSync(installed, "utf8");

	const file = path.join(root, "dist", "manifest.json");
	fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), apiVersion: 2 }));
	rejects(() => stageBundles({ root: ROOT, scratch, bundles }), /apiVersion/);
	assert.equal(fs.readFileSync(installed, "utf8"), before);
	assert.deepEqual(fs.readdirSync(scratch).filter((name) => name.startsWith("stage.")), []);
});

test("installBundles refuses a symlinked plugins dir that escapes the scratch", () => {
	const scratch = fs.mkdtempSync(path.join(tmp, "lh-run."));
	const dataDir = path.join(scratch, "data");
	fs.mkdirSync(dataDir);
	const outside = fs.mkdtempSync(path.join(tmp, "outside-"));
	fs.symlinkSync(outside, path.join(dataDir, "plugins"));
	rejects(() => installBundles({ root: ROOT, scratch, dataDir, bundles: planBundles([makeBundle("escape-plugin")]) }), /not a real directory/);
	assert.deepEqual(fs.readdirSync(outside), []);
});

test("waitPluginsActive fails fast on a disabled plugin that carries an error", async () => {
	const server = http.createServer((_req, res) => {
		res.setHeader("content-type", "application/json");
		res.end(JSON.stringify({ plugins: [{ id: "gated", status: "disabled", error: "Community plugin approval required" }] }));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		const { port } = server.address() as { port: number };
		await assert.rejects(waitPluginsActive(`http://127.0.0.1:${port}`, ["gated"], { timeoutMs: 20_000 }), (error: unknown) => error instanceof ActivationError && /approval required/.test(error.message));
	} finally {
		server.close();
	}
});
