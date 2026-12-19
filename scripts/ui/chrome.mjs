// Chrome/Chromium resolution for the UI tooling (Linux and macOS only).
//
// Order: CHROME_PATH, a system install, the project cache (.cache/ui-browser, filled by
// `npm run ui:browser:setup`). The cache is a project directory, so no shell export is needed.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Not imported from instance.mjs: isolated-env.mjs (which instance.mjs imports) delegates findChrome to this module.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export const SYSTEM_CHROME_CANDIDATES = [
	"/usr/bin/google-chrome",
	"/usr/bin/google-chrome-stable",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/usr/lib/chromium/chromium",
	"/opt/google/chrome/chrome",
	"/snap/bin/chromium",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	"/Applications/Chromium.app/Contents/MacOS/Chromium",
	"/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
];

/** @param {string} [root] */
export const projectBrowserCache = (root = ROOT) => path.join(root, ".cache", "ui-browser");

/** Executable names a downloaded Chrome for Testing / Chromium has inside the cache (Linux and macOS). */
const CACHE_BINARIES = new Set(["chrome", "Google Chrome for Testing", "Chromium"]);

/**
 * Newest-first executable under `dir` that is a Chrome build (depth-limited).
 * @param {string} dir @param {number} [depth] @returns {string | null}
 */
export function findInCache(dir, depth = 7) {
	if (depth < 0) return null;
	let entries;
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return null;
	}
	entries.sort((a, b) => b.name.localeCompare(a.name));
	for (const e of entries) {
		const full = path.join(dir, e.name);
		if (e.isFile() && CACHE_BINARIES.has(e.name)) {
			try {
				fs.accessSync(full, fs.constants.X_OK);
				return full;
			} catch {
				continue;
			}
		}
		if (e.isDirectory()) {
			const found = findInCache(full, depth - 1);
			if (found) return found;
		}
	}
	return null;
}

/**
 * @typedef {{ path: string, source: "env CHROME_PATH" | "system" | "project cache" }} ChromeResolution
 * @param {{ root?: string, env?: Record<string, string | undefined>, exists?: (p: string) => boolean, cacheFinder?: (dir: string) => string | null }} [options]
 * @returns {ChromeResolution}
 */
export function resolveChrome({ root = ROOT, env = process.env, exists = fs.existsSync, cacheFinder = findInCache } = {}) {
	const fromEnv = env.CHROME_PATH;
	if (fromEnv) {
		if (!exists(fromEnv)) throw new Error(`CHROME_PATH is set but does not exist: ${fromEnv}`);
		return { path: fromEnv, source: "env CHROME_PATH" };
	}
	const system = SYSTEM_CHROME_CANDIDATES.find((candidate) => exists(candidate));
	if (system) return { path: system, source: "system" };
	const cached = cacheFinder(projectBrowserCache(root));
	if (cached) return { path: cached, source: "project cache" };
	throw new Error(`No Chrome/Chromium found. Run \`npm run ui:browser:setup\` (downloads one into ${path.relative(root, projectBrowserCache(root))}) or set CHROME_PATH.`);
}

/**
 * Chrome needs --no-sandbox only where it cannot create a user namespace sandbox: root, or a kernel/AppArmor
 * policy that restricts unprivileged user namespaces. macOS never needs it.
 * @param {{ platform?: string, uid?: number | null, readProc?: (name: string) => string | null }} [options]
 */
export function needsNoSandbox({ platform = process.platform, uid = process.getuid?.() ?? null, readProc = readKernelFlag } = {}) {
	if (platform !== "linux") return false;
	if (uid === 0) return true;
	return readProc("apparmor_restrict_unprivileged_userns") === "1" || readProc("unprivileged_userns_clone") === "0" || readProc("max_user_namespaces") === "0";
}

/** @param {string} name @returns {string | null} */
function readKernelFlag(name) {
	try {
		return fs.readFileSync(path.join("/proc/sys/kernel", name === "max_user_namespaces" ? "../user/max_user_namespaces" : name), "utf8").trim();
	} catch {
		return null;
	}
}

