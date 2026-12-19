// Scenario registry for isolated UI instances. A scenario is a module in scripts/ui/scenarios/<name>.mjs with a default export:
//
//   {
//     name: string,                       // equals the file name (lowercase, digits, dashes)
//     description: string,
//     seed?(ctx): void | Promise<void>,   // before boot: fill ctx.dataDir (the scratch data dir)
//     env?(ctx): Record<string,string>,   // extra env for the dev server (never isolation or test-provider vars)
//     testProvider?: { script: string | object },  // enables the scripted lh-test provider; string = path (absolute, or relative to the module)
//     setup?(ctx): void | Promise<void>,  // after boot: ctx.api.get/post/put/del (same-origin /api/* only)
//     teardown?(ctx): void | Promise<void>, // on stop, while the server is still up (best effort)
//   }
//
// ctx = { name, baseUrl?, scratch, dataDir, env, log, api? }. setup/teardown/api/baseUrl/scratch/dataDir/log match the plugin
// harness hooks (dev/scenarios/*.mjs). Discovery is a readdir of scenarios/: adding a scenario never edits the launcher.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const SCENARIOS_DIR = fileURLToPath(new URL("./scenarios/", import.meta.url));
export const DEFAULT_SCENARIO = "empty";
const NAME = /^[a-z][a-z0-9-]*$/;
const KEYS = new Set(["name", "description", "seed", "env", "testProvider", "setup", "teardown"]);
const RESERVED_ENV = /^(LH_ENABLE_TEST_PROVIDER|LH_TEST_PROVIDER_SCRIPT|LH_DATA_DIR|LH_AUTH_FILE|LH_IGNORE_ENV_KEYS|NODE_ENV)$/;

/**
 * @typedef {{ name: string, scratch: string, dataDir: string, env: Record<string,string>, log: (message: string) => void, baseUrl?: string, api?: ReturnType<typeof createApi> }} ScenarioContext
 * @typedef {{ name: string, description: string, seed?: (ctx: ScenarioContext) => unknown, env?: (ctx: ScenarioContext) => Record<string,string>, testProvider?: { script: string | object }, setup?: (ctx: ScenarioContext) => unknown, teardown?: (ctx: ScenarioContext) => unknown }} Scenario
 */

/** Check one scenario module against the contract. @returns {Scenario} */
export function validateScenario(value, expectedName) {
	const where = `scenario ${expectedName}`;
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${where}: default export must be an object`);
	for (const key of Object.keys(value)) if (!KEYS.has(key)) throw new Error(`${where}: unknown key "${key}"`);
	if (typeof value.name !== "string" || !NAME.test(value.name)) throw new Error(`${where}: name must match ${NAME}`);
	if (value.name !== expectedName) throw new Error(`${where}: name "${value.name}" must equal the file name`);
	if (typeof value.description !== "string" || !value.description) throw new Error(`${where}: description is required`);
	for (const hook of ["seed", "env", "setup", "teardown"]) {
		if (value[hook] !== undefined && typeof value[hook] !== "function") throw new Error(`${where}: ${hook} must be a function`);
	}
	if (value.testProvider !== undefined) {
		const script = value.testProvider?.script;
		const ok = typeof script === "string" ? script.length > 0 : script !== null && typeof script === "object" && !Array.isArray(script);
		if (!ok) throw new Error(`${where}: testProvider.script must be a path or an inline script object`);
		if (Object.keys(value.testProvider).some((key) => key !== "script")) throw new Error(`${where}: testProvider only accepts "script"`);
	}
	return value;
}

/** Names of the scenario modules in `dir`. */
export function scenarioNames(dir = SCENARIOS_DIR) {
	return fs.readdirSync(dir).filter((file) => file.endsWith(".mjs")).map((file) => file.slice(0, -4)).sort();
}

/** Load and validate one scenario by name. @returns {Promise<Scenario>} */
export async function loadScenario(name, dir = SCENARIOS_DIR) {
	if (!NAME.test(name) || !fs.existsSync(path.join(dir, `${name}.mjs`))) {
		throw Object.assign(new Error(`unknown scenario "${name}" (${scenarioNames(dir).join("|")})`), { exitCode: 2 });
	}
	const mod = await import(pathToFileURL(path.join(dir, `${name}.mjs`)).href);
	return validateScenario(mod.default, name);
}

/** @returns {Promise<Scenario[]>} */
export async function loadAllScenarios(dir = SCENARIOS_DIR) {
	return Promise.all(scenarioNames(dir).map((name) => loadScenario(name, dir)));
}

/** Run a tsx seed script (it writes through the real stores) against `ctx.dataDir`. */
export function runSeedScript(file, ctx) {
	const result = spawnSync(process.execPath, ["--import", "tsx", file], { env: { ...process.env, ...ctx.env, LH_DATA_DIR: ctx.dataDir }, encoding: "utf8" });
	if (result.status !== 0) throw new Error(`seed ${path.basename(file)} failed: ${result.stderr || result.stdout}`);
}

/** fetch against the instance, loopback and /api/* only (same shape as the plugin harness api). */
export function createApi(baseUrl) {
	const origin = new URL(baseUrl);
	if (!["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)) throw new Error(`refusing non-loopback base URL: ${baseUrl}`);
	const call = async (method, apiPath, body) => {
		if (!/^\/api\/\S*$/.test(apiPath)) throw new Error(`api paths must start with /api/: ${apiPath}`);
		const res = await fetch(`${origin.origin}${apiPath}`, {
			method,
			headers: body === undefined ? {} : { "content-type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
			signal: AbortSignal.timeout(30_000),
		});
		const text = await res.text();
		let parsed = text;
		try { parsed = text ? JSON.parse(text) : null; } catch { /* keep text */ }
		if (!res.ok) throw Object.assign(new Error(`${method} ${apiPath} -> ${res.status}: ${text.slice(0, 300)}`), { status: res.status, body: parsed });
		return parsed;
	};
	return { get: (p) => call("GET", p), post: (p, b) => call("POST", p, b ?? {}), put: (p, b) => call("PUT", p, b ?? {}), del: (p) => call("DELETE", p) };
}

const TEST_SLOT = { model: { provider: "lh-test", id: "scripted" } };
const SCRIPT_FILE = "test-provider-script.json";

/** Write the script into the scratch and the lh-test slots into the scratch settings.json; returns the server env. */
function enableTestProvider(scenario, scratch, dataDir, scriptOverride) {
	const source = scriptOverride ?? scenario.testProvider.script;
	const target = path.join(scratch, SCRIPT_FILE);
	if (typeof source === "string") {
		const file = scriptOverride ? path.resolve(source) : path.resolve(SCENARIOS_DIR, source);
		fs.writeFileSync(target, JSON.stringify(JSON.parse(fs.readFileSync(file, "utf8")), null, 2));
	} else {
		fs.writeFileSync(target, JSON.stringify(source, null, 2));
	}
	const settingsFile = path.join(dataDir, "settings.json");
	const settings = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, "utf8")) : { version: 1 };
	settings.models = { ...settings.models, strong: TEST_SLOT, cheap: TEST_SLOT, vision: TEST_SLOT };
	fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
	return { LH_ENABLE_TEST_PROVIDER: "1", LH_TEST_PROVIDER_SCRIPT: target };
}

/**
 * Before boot: run the seed, enable the test provider when the scenario declares one, record scenario.json in the scratch.
 * `scriptOverride` (--test-provider-script) replaces the scenario's script; it needs a scenario that declares testProvider.
 * @param {Scenario} scenario
 * @param {{ scratch: string, dataDir: string, scriptOverride?: string, log?: (message: string) => void }} options
 * @returns {Promise<{ env: Record<string,string> }>} env for the dev server (also persisted for restart)
 */
export async function prepareScenario(scenario, { scratch, dataDir, scriptOverride, log = () => {} }) {
	if (scriptOverride && !scenario.testProvider) {
		throw Object.assign(new Error(`--test-provider-script needs a scenario that declares testProvider (${scenario.name} does not)`), { exitCode: 2 });
	}
	/** @type {ScenarioContext} */
	const ctx = { name: scenario.name, scratch, dataDir, env: {}, log };
	await scenario.seed?.(ctx);
	const extra = scenario.env?.(ctx) ?? {};
	for (const key of Object.keys(extra)) if (RESERVED_ENV.test(key)) throw new Error(`scenario ${scenario.name}: env may not set ${key}`);
	const env = { ...extra, ...(scenario.testProvider ? enableTestProvider(scenario, scratch, dataDir, scriptOverride) : {}) };
	fs.writeFileSync(path.join(scratch, "scenario.json"), `${JSON.stringify({ name: scenario.name, description: scenario.description, testProvider: Boolean(scenario.testProvider), env }, null, 2)}\n`);
	return { env };
}

/** The recorded scenario of a scratch, or null. @returns {{ name: string, description: string, testProvider: boolean, env: Record<string,string> } | null} */
export function readScenarioRecord(scratch) {
	try {
		return JSON.parse(fs.readFileSync(path.join(scratch, "scenario.json"), "utf8"));
	} catch {
		return null;
	}
}

/** Run setup/teardown for the scenario recorded in `scratch`. Teardown never throws (returns the error). */
export async function runScenarioHook(hook, { scratch, baseUrl, log = (message) => console.error(message), scenariosDir = SCENARIOS_DIR }) {
	const record = readScenarioRecord(scratch);
	if (!record) return null;
	try {
		const scenario = await loadScenario(record.name, scenariosDir);
		if (typeof scenario[hook] !== "function") return null;
		await scenario[hook]({ name: scenario.name, scratch, dataDir: path.join(scratch, "data"), env: record.env, log, baseUrl, api: createApi(baseUrl) });
		return null;
	} catch (error) {
		if (hook === "setup") throw error;
		log(`scenario ${hook} failed: ${error.message}`);
		return error;
	}
}
