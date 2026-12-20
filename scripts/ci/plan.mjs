#!/usr/bin/env node
/**
 * CI planner: decides which tier of checks a run needs. Pure `planCi` plus a thin CLI that reads the
 * GitHub event from the environment and writes step outputs. Rules and tiers: docs/ci.md.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { pathToFileURL } from "node:url";

/** @typedef {"fast" | "standard" | "deep"} Tier */
/** @typedef {{ eventName: string, action?: string, label?: string, draft?: boolean, labels?: string[], tierInput?: string, files?: string[] | null }} PlanInput */

export const TIERS = /** @type {const} */ (["fast", "standard", "deep"]);
export const DEEP_LABEL = "ci:deep";

// Anything that is documentation but still read at build, test, packaging or by agents at runtime.
const RUNTIME_DOCS = [
	/^src\//, /^skills\//, /^tests\//, /^scripts\//, /^\.github\//, /^\.claude\//, /^\.agents\//,
	/^docs\/plugin-/, /^docs\/dialog-overlay-contract\.md$/, /^docs\/pill-buttons\.md$/,
	/^docs\/compaction-accounting\.md$/, /^docs\/parakeet-model\.md$/, /^docs\/licenses\//,
	/^(AGENTS|CLAUDE|README|THIRD-PARTY)\.md$/, /^t3\.json$/, /(^|\/)package[^/]*\.json$/,
];
const DOCS_ONLY = [/^[^/]+\.md$/, /^LICENSE[^/]*$/, /^docs\/.+\.(md|png|jpe?g|gif|svg|webp)$/];

/** @param {string} file */
const isDocsFile = (file) => DOCS_ONLY.some((re) => re.test(file)) && !RUNTIME_DOCS.some((re) => re.test(file));

/** Conservative: an unknown or empty file list is code. @param {string[] | null | undefined} files */
export function classifyChange(files) {
	return files && files.length > 0 && files.every(isDocsFile) ? "docs" : "code";
}

/** @param {PlanInput} input */
export function planCi({ eventName, action = "", label = "", draft = false, labels = [], tierInput = "", files = null }) {
	const noop = eventName === "pull_request" && action === "labeled" && label !== DEEP_LABEL;
	const explicit = /** @type {Tier | undefined} */ (TIERS.find((tier) => tier === tierInput));
	if (tierInput && !explicit) throw new Error(`unknown tier: ${tierInput} (valid: ${TIERS.join(", ")})`);
	const isPr = eventName === "pull_request" && !explicit;
	const wantsDeep = labels.includes(DEEP_LABEL);
	/** @type {Tier} */
	const tier = explicit ?? (isPr ? (wantsDeep ? "deep" : draft ? "fast" : "standard") : "deep");
	// Only PRs can be docs-only, and an explicit request (label, dispatch, call) always gets what it asked for.
	const changeClass = isPr && !wantsDeep ? classifyChange(files) : "code";
	const heavy = !noop && changeClass === "code";
	return {
		tier,
		change_class: changeClass,
		noop,
		run_quality: !noop,
		verify_args: changeClass === "docs" && !noop ? "--skip=tests" : "",
		run_qa: heavy && tier !== "fast",
		run_standalone: heavy && tier === "deep",
		run_windows: heavy && tier === "deep",
		reason: noop ? `label event not ${DEEP_LABEL}` : "",
	};
}

/** Files a PR brings in: the checked-out merge commit against its first parent (the base tip). */
function prFiles() {
	const out = execFileSync("git", ["diff", "--name-only", "HEAD^1", "HEAD"], { encoding: "utf8" });
	return out.split("\n").filter(Boolean);
}

function main() {
	const env = process.env;
	const eventName = env.EVENT_NAME ?? "";
	let files = null;
	if (eventName === "pull_request") {
		try {
			files = env.CHANGED_FILES !== undefined ? env.CHANGED_FILES.split("\n").filter(Boolean) : prFiles();
		} catch (error) {
			console.log(`::warning::could not list changed files, treating as code: ${/** @type {Error} */ (error).message}`);
		}
	}
	const plan = planCi({
		eventName,
		action: env.EVENT_ACTION,
		label: env.EVENT_LABEL,
		draft: env.PR_DRAFT === "true",
		labels: JSON.parse(env.PR_LABELS || "[]"),
		tierInput: env.TIER_INPUT,
		files,
	});
	const lines = Object.entries(plan).map(([key, value]) => `${key}=${value}`);
	console.log(lines.join("\n"));
	if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
