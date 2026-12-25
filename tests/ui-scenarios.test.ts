import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { isolatedEnv } from "../scripts/isolated-env.mjs";
import { createApi, loadAllScenarios, loadScenario, prepareScenario, scenarioNames, validateScenario } from "../scripts/ui/scenario-registry.mjs";

const fastLoader = pathToFileURL(resolve(import.meta.dirname, "..", "scripts", "lib", "fast-ts-loader.mjs")).href;

function scratchDirs() {
	const scratch = mkdtempSync(join(tmpdir(), "lh-ui-scenario-"));
	const dataDir = join(scratch, "data");
	mkdirSync(dataDir);
	return { scratch, dataDir, done: () => rmSync(scratch, { recursive: true, force: true }) };
}

const readStores = (dataDir: string): Promise<{ chats: number; titles: string[]; messages: number; nodes: number; chains: number; workspaces: number; topics: number; nodeNames: string[] }> =>
	new Promise((resolvePromise, reject) => {
		const script = `import {chatStore} from './src/store/chats.ts'; import {graphStore} from './src/store/graph.ts'; import {workspaceStore} from './src/store/workspaces.ts'; import {topicOrganizationStore} from './src/store/topic-organization.ts';
const chats = chatStore.listChats(); const first = chatStore.getChat(chats[0].id);
process.stdout.write(JSON.stringify({ chats: chats.length, titles: chats.map((c) => c.title), messages: first.messages.length, nodes: graphStore.readNodes().length, chains: graphStore.readChains().length, workspaces: workspaceStore.list().workspaces.length, topics: topicOrganizationStore.read().topics.length, nodeNames: graphStore.readNodes().map((n) => n.name) }));`;
		const child = spawn(process.execPath, ["--import", fastLoader, "--input-type=module", "-e", script], { env: { ...process.env, LH_DATA_DIR: dataDir }, stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (c: Buffer) => { stdout += c.toString("utf8"); });
		child.stderr.on("data", (c: Buffer) => { stderr += c.toString("utf8"); });
		child.on("error", reject);
		child.on("close", (status) => {
			try {
				assert.equal(status, 0, stderr);
				resolvePromise(JSON.parse(stdout));
			} catch (err) {
				reject(err);
			}
		});
	});

test("the registry discovers every shipped scenario and each is valid", async () => {
	assert.deepEqual(scenarioNames(), ["demo", "empty", "error", "long-content", "populated", "streaming"]);
	const all = await loadAllScenarios();
	assert.deepEqual(all.filter((s) => s.testProvider).map((s) => s.name), ["error", "streaming"]);
});

test("invalid scenario modules and unknown names are rejected", async () => {
	assert.throws(() => validateScenario({ name: "x", description: "d" }, "y"), /must equal the file name/);
	assert.throws(() => validateScenario({ name: "x", description: "" }, "x"), /description/);
	assert.throws(() => validateScenario({ name: "x", description: "d", seed: 1 }, "x"), /seed must be a function/);
	assert.throws(() => validateScenario({ name: "x", description: "d", extra: 1 }, "x"), /unknown key/);
	assert.throws(() => validateScenario({ name: "x", description: "d", testProvider: { script: 3 } }, "x"), /testProvider\.script/);
	await assert.rejects(loadScenario("nope"), /unknown scenario "nope"/);
});

test("empty writes nothing, demo and populated and long-content seed the real stores", async () => {
	const dirs = Array.from({ length: 4 }, scratchDirs);
	try {
		const [empty, demo, populated, long] = dirs as [ReturnType<typeof scratchDirs>, ReturnType<typeof scratchDirs>, ReturnType<typeof scratchDirs>, ReturnType<typeof scratchDirs>];
		await Promise.all([
			prepareScenario(await loadScenario("empty"), empty),
			prepareScenario(await loadScenario("demo"), demo),
			prepareScenario(await loadScenario("populated"), populated),
			prepareScenario(await loadScenario("long-content"), long),
		]);
		assert.deepEqual(readdirSync(empty.dataDir), []);
		const [d, p, l] = await Promise.all([readStores(demo.dataDir), readStores(populated.dataDir), readStores(long.dataDir)]);
		assert.deepEqual([d.chats, d.messages, d.nodes, d.workspaces, d.topics], [1, 2, 2, 1, 1]);
		assert.equal(JSON.parse(readFileSync(join(demo.dataDir, "plugins-state.json"), "utf8")).enabled.flashcards, true);
		assert.deepEqual([p.chats, p.messages, p.nodes, p.workspaces, p.topics], [40, 12, 120, 5, 12]);
		assert.equal(JSON.parse(readFileSync(join(populated.dataDir, "plugins-state.json"), "utf8")).enabled.flashcards, true);
		assert.ok(p.chains > 30);
		assert.ok(l.titles.some((t: string) => t.length > 150));
		assert.ok(l.nodeNames.every((n: string) => n.length > 80));
		assert.equal(l.chats, 2);
	} finally { for (const dir of dirs) dir.done(); }
});

test("a testProvider scenario writes the script and slots into the scratch only and sets the env", async () => {
	const { scratch, dataDir, done } = scratchDirs();
	try {
		const { env } = await prepareScenario(await loadScenario("error"), { scratch, dataDir });
		assert.equal(env.LH_ENABLE_TEST_PROVIDER, "1");
		assert.equal(env.LH_TEST_PROVIDER_SCRIPT, join(scratch, "test-provider-script.json"));
		assert.equal(JSON.parse(readFileSync(env.LH_TEST_PROVIDER_SCRIPT!, "utf8")).steps[0].kind, "error");
		const settings = JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8"));
		for (const slot of ["strong", "cheap", "vision"]) assert.deepEqual(settings.models[slot].model, { provider: "lh-test", id: "scripted" });
		assert.equal(JSON.parse(readFileSync(join(scratch, "scenario.json"), "utf8")).name, "error");
	} finally { done(); }
});

test("streaming scenario supplies a progressive reply for multiple turns", async () => {
	const { scratch, dataDir, done } = scratchDirs();
	try {
		const { env } = await prepareScenario(await loadScenario("streaming"), { scratch, dataDir });
		const steps = JSON.parse(readFileSync(env.LH_TEST_PROVIDER_SCRIPT!, "utf8")).steps;
		assert.equal(steps.length, 20);
		assert.ok(steps.every((step: { kind: string; pacing?: unknown }) => step.kind === "longText" && step.pacing));
	} finally { done(); }
});

test("a scenario without testProvider sets no provider env and rejects a script override", async () => {
	const { scratch, dataDir, done } = scratchDirs();
	try {
		const demo = await loadScenario("empty");
		assert.deepEqual((await prepareScenario(demo, { scratch, dataDir })).env, {});
		await assert.rejects(prepareScenario(demo, { scratch, dataDir, scriptOverride: "/x.json" }), /needs a scenario that declares testProvider/);
		const custom = join(scratch, "mine.json");
		writeFileSync(custom, JSON.stringify({ steps: [{ kind: "text", content: "mine" }] }));
		const { env } = await prepareScenario(await loadScenario("error"), { scratch, dataDir, scriptOverride: custom });
		assert.equal(JSON.parse(readFileSync(env.LH_TEST_PROVIDER_SCRIPT!, "utf8")).steps[0].content, "mine");
	} finally { done(); }
});

test("isolatedEnv strips inherited test-provider switches but keeps the launcher's own", () => {
	const base: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: "/bin", LH_ENABLE_TEST_PROVIDER: "1", LH_TEST_PROVIDER_SCRIPT: "/etc/evil.json" };
	const inherited = isolatedEnv({ dataDir: "/d", authFile: "/a", base });
	assert.equal(inherited.LH_ENABLE_TEST_PROVIDER, undefined);
	assert.equal(inherited.LH_TEST_PROVIDER_SCRIPT, undefined);
	assert.equal(inherited.PATH, "/bin");
	const launched = isolatedEnv({ dataDir: "/d", authFile: "/a", base, extra: { LH_ENABLE_TEST_PROVIDER: "1", LH_DATA_DIR: "/hijack" } });
	assert.equal(launched.LH_ENABLE_TEST_PROVIDER, "1");
	assert.equal(launched.LH_DATA_DIR, "/d");
});

test("the scenario api refuses non-loopback hosts and non-/api paths", async () => {
	assert.throws(() => createApi("http://example.com"), /non-loopback/);
	await assert.rejects(createApi("http://localhost:1").get("/etc/passwd"), /must start with \/api\//);
});
