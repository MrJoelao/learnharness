#!/usr/bin/env node
// Single source of the isolated-instance environment, shared by
// tests/e2e/harness.ts, scripts/ui/instance.mjs and scripts/ui/check.mjs.

import { resolveChrome } from "./ui/chrome.mjs";

export { SYSTEM_CHROME_CANDIDATES as CHROME_CANDIDATES } from "./ui/chrome.mjs";

/** Ambient env names that carry credentials; never forwarded to an isolated instance. */
export const AMBIENT_SECRET_ENV = /(API_KEY|ACCESS_KEY|SECRET|_TOKEN|_AUTH|CREDENTIALS)/i;

/** Test-provider switches only a launcher may set; never inherited from the parent shell. */
export const LAUNCHER_ONLY_ENV = /^(LH_ENABLE_TEST_PROVIDER|LH_TEST_PROVIDER_SCRIPT)$/;

/**
 * @param {{ dataDir: string, authFile: string }} paths
 * @returns {Record<string, string>}
 */
export function isolationVars({ dataDir, authFile }) {
	return {
		LH_DATA_DIR: dataDir,
		LH_AUTH_FILE: authFile,
		LH_IGNORE_ENV_KEYS: "1",
		NEXT_TELEMETRY_DISABLED: "1",
	};
}

/**
 * Full child environment: ambient env minus secrets, plus the isolation variables.
 * `extra` (scenario env) is applied last but before the isolation variables.
 * @param {{ dataDir: string, authFile: string, base?: NodeJS.ProcessEnv, extra?: Record<string, string> }} options
 * @returns {NodeJS.ProcessEnv}
 */
export function isolatedEnv({ dataDir, authFile, base = process.env, extra = {} }) {
	/** @type {NodeJS.ProcessEnv} */
	const env = { NODE_ENV: "development" };
	for (const [key, value] of Object.entries(base)) {
		if (value === undefined || key === "NODE_ENV" || AMBIENT_SECRET_ENV.test(key) || LAUNCHER_ONLY_ENV.test(key)) continue;
		env[key] = value;
	}
	return Object.assign(env, extra, isolationVars({ dataDir, authFile }));
}

/** Chrome for the UI tooling: CHROME_PATH, a system install, else the project cache. @returns {string} */
export function findChrome() {
	return resolveChrome().path;
}
