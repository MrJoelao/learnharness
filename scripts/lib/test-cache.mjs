import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

const IMPORT_RE = /(?:import|export)\s+(?:[^"'`]*?\s+from\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|require\(\s*["']([^"']+)["']\s*\)/g;
const URL_REF_RE = /new\s+URL\(\s*["'](\.[^"']+)["']\s*,\s*import\.meta\.url\s*\)/g;
const READ_FILE_RE = /readFileSync\(\s*["']([^"']+)["']/g;
const CSS_IMPORT_RE = /@import\s+["'](\.[^"']+)["']/g;
const EXTENSIONS = [".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", ".cjs", ".json", "/index.ts", "/index.tsx", "/index.js"];

function isTruthyEnv(value) {
	if (value === undefined) return false;
	const v = String(value).trim().toLowerCase();
	return v !== "" && v !== "0" && v !== "false";
}

/**
 * Decides whether test caching is active for a run.
 * On by default for local full-suite runs; off on CI, for explicit file runs, or when opted out via
 * `--no-cache` / `LH_TEST_CACHE=0`. Explicit `--cache` or `LH_TEST_CACHE=1` always enables it.
 * @param {{ env?: Record<string, string | undefined>, args?: string[], explicitFiles?: boolean }} [options]
 */
export function shouldUseTestCache({ env = process.env, args = [], explicitFiles = false } = {}) {
	if (args.includes("--no-cache")) return false;
	if (env.LH_TEST_CACHE !== undefined && String(env.LH_TEST_CACHE).trim() !== "") {
		return isTruthyEnv(env.LH_TEST_CACHE);
	}
	if (args.includes("--cache")) return true;
	if (isTruthyEnv(env.CI)) return false;
	return !explicitFiles;
}

function tryResolveLocal(basePath) {
	try {
		if (fs.statSync(basePath).isFile()) return basePath;
	} catch {
		/* not a direct file */
	}
	for (const ext of EXTENSIONS) {
		const candidate = basePath + ext;
		try {
			if (fs.statSync(candidate).isFile()) return candidate;
		} catch {
			/* try next */
		}
	}
	return null;
}

function resolveImport(root, fromFile, specifier) {
	if (specifier.startsWith("@/")) {
		return tryResolveLocal(path.join(root, specifier.slice(2)));
	}
	if (specifier.startsWith("./") || specifier.startsWith("../")) {
		const raw = path.resolve(path.dirname(fromFile), specifier);
		return tryResolveLocal(raw) ?? tryResolveLocal(raw.replace(/\.js$/, ""));
	}
	return null;
}

/**
 * Computes a content-addressed SHA-256 hash for a test file and its transitive local import closure.
 * Shares a per-run fileHashCache and depsCache across files for O(unique files) work.
 */
export function computeTestFileHash(root, relTestFile, { fileCache = new Map(), depsCache = new Map(), globalSalt = "" } = {}) {
	const absEntry = path.resolve(root, relTestFile);
	const visited = new Set();
	const queue = [absEntry];

	while (queue.length > 0) {
		const current = queue.pop();
		if (visited.has(current)) continue;
		visited.add(current);

		let deps = depsCache.get(current);
		if (!deps) {
			deps = [];
			let content = "";
			try {
				content = fs.readFileSync(current, "utf8");
			} catch {
				/* unreadable */
			}
			fileCache.set(current, createHash("sha256").update(content).digest("hex"));
			if (current.endsWith(".css")) {
				CSS_IMPORT_RE.lastIndex = 0;
				let match;
				while ((match = CSS_IMPORT_RE.exec(content)) !== null) {
					const resolved = tryResolveLocal(path.resolve(path.dirname(current), match[1]));
					if (resolved && !resolved.includes(`${path.sep}node_modules${path.sep}`)) {
						deps.push(resolved);
					}
				}
			} else if (!current.endsWith(".json")) {
				IMPORT_RE.lastIndex = 0;
				let match;
				while ((match = IMPORT_RE.exec(content)) !== null) {
					const spec = match[1] || match[2] || match[3];
					if (!spec) continue;
					const resolved = resolveImport(root, current, spec);
					if (resolved && !resolved.includes(`${path.sep}node_modules${path.sep}`)) {
						deps.push(resolved);
					}
				}
				URL_REF_RE.lastIndex = 0;
				while ((match = URL_REF_RE.exec(content)) !== null) {
					const resolved = tryResolveLocal(path.resolve(path.dirname(current), match[1]));
					if (resolved && !resolved.includes(`${path.sep}node_modules${path.sep}`)) {
						deps.push(resolved);
					}
				}
				READ_FILE_RE.lastIndex = 0;
				while ((match = READ_FILE_RE.exec(content)) !== null) {
					const rawPath = match[1];
					const resolved = tryResolveLocal(path.isAbsolute(rawPath) ? rawPath : path.resolve(root, rawPath));
					if (resolved && !resolved.includes(`${path.sep}node_modules${path.sep}`)) {
						deps.push(resolved);
					}
				}
			}
			depsCache.set(current, deps);
		}
		for (const dep of deps) {
			if (!visited.has(dep)) queue.push(dep);
		}
	}

	const hash = createHash("sha256");
	hash.update(`node:${process.version}\n${globalSalt}\n`);
	for (const file of [...visited].sort()) {
		const fileHash = fileCache.get(file) ?? "";
		hash.update(`${path.relative(root, file)}:${fileHash}\n`);
	}
	return hash.digest("hex");
}

export function computeGlobalSalt(root) {
	const hash = createHash("sha256");
	for (const rel of ["package.json", "scripts/lib/fast-ts-loader.mjs", "tests/support/dom-safe-assert.ts"]) {
		try {
			hash.update(rel);
			hash.update(fs.readFileSync(path.join(root, rel)));
		} catch {
			/* ignore missing */
		}
	}
	return hash.digest("hex");
}

export function readTestCache(cachePath) {
	try {
		const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8"));
		if (parsed && typeof parsed === "object" && parsed.version === 1 && parsed.entries && typeof parsed.entries === "object") {
			return parsed.entries;
		}
	} catch {
		/* fresh cache */
	}
	return {};
}

export function writeTestCache(cachePath, entries) {
	fs.mkdirSync(path.dirname(cachePath), { recursive: true });
	const tmp = `${cachePath}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries }, null, 2) + "\n");
	fs.renameSync(tmp, cachePath);
}
