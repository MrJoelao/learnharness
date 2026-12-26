import * as path from "node:path";

const CODE_EXT = /\.(?:ts|tsx|js|mjs|cjs|jsx)$/;
const TEST_FILE = /^tests\/[^/]+\.test\.tsx?$/;
/** Files that cannot affect any test outcome. */
const INERT = /\.(?:md|mdx|txt|png|jpe?g|gif|webp|ico|icns)$/i;
/** Documentation that tests, packaging or agents read at runtime. A subset of, not identical to, the RUNTIME_DOCS in scripts/ci/plan.mjs (which also covers code paths for docs-only PRs). */
export const RUNTIME_DOCS = [/^skills\//, /^src\/.*\.md$/, /^docs\/plugin-/, /^docs\/dialog-overlay-contract\.md$/, /^docs\/pill-buttons\.md$/, /^docs\/compaction-accounting\.md$/, /^docs\/parakeet-model\.md$/, /^docs\/agent-tooling\.md$/, /^docs\/licenses\//, /(^|\/)AGENTS\.md$/, /^(?:CLAUDE|DESIGN|README|THIRD-PARTY)\.md$/];
/** Config or dependency files: any test may depend on them. */
const SHARED_ROOT = /^(?:package\.json|package-lock\.json|tsconfig[^/]*\.json|eslint\.config\.\w+|next\.config\.\w+|postcss\.config\.\w+|\.nvmrc|\.node-version|electron-builder\.yml)$/;
/** Shared infrastructure: a change here is exercised by many tests. */
const SHARED_PATH = [/^scripts\/lib\//, /^scripts\/run-tests\.mjs$/, /^scripts\/test-changed\.mjs$/, /^src\/(?:.*\/)?lib\//, /^\.github\//, /^tests\/(?!e2e\/)(?:.*\/)?[^/]+$/];
/** Explicit source-to-test mappings for non-JS assets (e.g. stylesheets) that have no matching test basename. */
const EXPLICIT_TEST_MAP = new Map([
	["app/hallmark.css", ["tests/themes.test.ts"]],
	["app/brutalist.css", ["tests/themes.test.ts"]],
	["app/glass.css", ["tests/themes.test.ts"]],
	[
		"app/globals.css",
		[
			"tests/themes.test.ts",
			"tests/code-ligatures.test.tsx",
			"tests/md-nobreak.test.tsx",
			"tests/plugin-knowledge-picker.test.tsx",
			"tests/render-graph-chrome.test.tsx",
			"tests/render-md-blocks.test.tsx",
			"tests/session-width-settings.test.tsx",
		],
	],
]);

function matchByName(baseName, allTests, matched) {
	for (const testFile of allTests) {
		const testBase = path.posix.basename(testFile);
		if (
			testBase === `${baseName}.test.ts` ||
			testBase === `${baseName}.test.tsx` ||
			testBase.startsWith(`${baseName}-`) ||
			testBase.startsWith(`${baseName}.`) ||
			testBase.includes(`-${baseName}.test.`)
		) {
			matched.add(testFile);
		}
	}
}

/**
 * Pure test selection. Conservative: any changed file that is shared infrastructure, or a source file
 * with no matching test, selects the full suite.
 * @param {string[]} changed repo-relative posix paths
 * @param {{ allTests: string[], exists: (file: string) => boolean, hasIndex: (dir: string) => boolean, baseKnown?: boolean }} ctx
 * @returns {{ kind: "none" | "selected" | "full", tests: string[], reason: string }}
 */
export function selectTests(changed, ctx) {
	if (ctx.baseKnown === false) return { kind: "full", tests: [], reason: "no comparison base resolved, committed changes cannot be listed" };
	const matched = new Set();
	for (const file of changed) {
		if (TEST_FILE.test(file)) {
			if (ctx.exists(file)) matched.add(file);
			continue;
		}
		if (RUNTIME_DOCS.some((re) => re.test(file))) return { kind: "full", tests: [], reason: `runtime documentation changed: ${file}` };
		if (file.startsWith("tests/e2e/") || INERT.test(file) || file.startsWith("docs/")) continue;
		if (SHARED_ROOT.test(file)) return { kind: "full", tests: [], reason: `shared config changed: ${file}` };
		const shared = SHARED_PATH.find((re) => re.test(file));
		if (shared) return { kind: "full", tests: [], reason: `shared infrastructure changed: ${file}` };
		const explicit = EXPLICIT_TEST_MAP.get(file);
		if (explicit) {
			const available = explicit.filter((t) => ctx.allTests.includes(t) && ctx.exists(t));
			if (available.length === 0) return { kind: "full", tests: [], reason: `no matching test for: ${file}` };
			for (const t of available) matched.add(t);
			continue;
		}
		const stem = path.posix.basename(file).replace(/\.(ts|tsx|js|mjs|cjs|jsx|json)$/, "");
		if (stem === "index" && CODE_EXT.test(file)) return { kind: "full", tests: [], reason: `index/barrel changed: ${file}` };
		const dir = path.posix.dirname(file);
		const folderModule = path.posix.dirname(dir) !== "src" && ctx.hasIndex(dir);
		const own = new Set();
		for (const name of [stem, folderModule ? path.posix.basename(dir) : ""]) {
			if (!name || name === "page" || name === "layout") continue;
			matchByName(name, ctx.allTests, own);
		}
		if (own.size === 0) return { kind: "full", tests: [], reason: `no matching test for: ${file}` };
		for (const t of own) matched.add(t);
	}
	if (matched.size === 0) return { kind: "none", tests: [], reason: "no changed file can affect unit tests" };
	return { kind: "selected", tests: [...matched].sort(), reason: `${matched.size} test file(s) match the changed files` };
}
