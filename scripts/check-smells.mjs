#!/usr/bin/env node
/**
 * Code-smell ratchet: fails when `qlty smells` finds more smells, or more summed function
 * complexity, in the code files that differ from the merge-base than the base had in them.
 *
 * Both sides are measured the same way: each version of the changed files is written to a
 * throwaway git repo that holds ONE config, the base's `.qlty/qlty.toml`, so loosening the
 * config in a change cannot hide smells. Test files are excluded by that config's test_patterns.
 * Complexity is the sum of the reported `count` of every over-threshold `function-complexity` result.
 *
 * qlty: $QLTY_BIN (used alone when set), else `qlty` on PATH, else ~/.qlty/bin/qlty. When it is
 * missing the check warns and exits 0, unless LH_REQUIRE_QLTY=1 (CI), which makes it exit 1.
 *
 * Usage: node scripts/check-smells.mjs [--base <ref>]
 * Base and exit codes follow scripts/check-ratchet.mjs: exit 1 on growth, exit 2 on a bad argument,
 * an unresolvable explicit base or a qlty failure; warn and exit 0 when no default base exists.
 */
import { resolveBase } from "./lib/base-ref.mjs";
import { changedFiles, isCodeFile, readBaseBlobs, readWorkingFile, tryGit } from "./lib/changed-files.mjs";
import { CONFIG, findQlty, measure } from "./lib/qlty.mjs";

const COMPLEXITY_RULE = "function-complexity";
const HINT = "hint: simplify the code; do not move smells, do not loosen .qlty/qlty.toml.";

/** Thrown to stop with an exit code and a message; the only way out of `prepare`. */
class Stop extends Error {
	constructor(code, message, stream = "error") {
		super(message);
		this.code = code;
		this.stream = stream;
	}
}

function parseArgs(argv) {
	let base = null;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--base") {
			base = argv[++i];
			if (!base) throw new Stop(2, "--base needs a ref");
		} else if (arg.startsWith("--base=")) {
			base = arg.slice("--base=".length);
		} else {
			throw new Stop(2, `unknown argument: ${arg} (usage: check-smells.mjs [--base <ref>])`);
		}
	}
	return { base };
}

const complexity = (smells) => smells.filter((s) => s.rule === COMPLEXITY_RULE).reduce((sum, s) => sum + s.actual, 0);

/** Smells in `after` that `before` does not have: new rule/function pairs, extra occurrences, or a higher count for the same one. */
function addedSmells(before, after) {
	const pool = new Map();
	for (const s of before) {
		const key = `${s.file}\0${s.rule}\0${s.fn}`;
		pool.set(key, [...(pool.get(key) ?? []), s.actual].sort((a, b) => b - a));
	}
	const added = [];
	for (const s of [...after].sort((a, b) => b.actual - a.actual)) {
		const key = `${s.file}\0${s.rule}\0${s.fn}`;
		const prior = pool.get(key)?.shift();
		if (prior === undefined) added.push({ ...s, was: null });
		else if (s.actual > prior) added.push({ ...s, was: prior });
	}
	return added;
}

function describe(s) {
	const subject = s.fn ? `${s.rule} ${s.fn}` : s.rule;
	if (s.was !== null) return `${subject} (${s.was}→${s.actual})`;
	return s.rule === COMPLEXITY_RULE ? `${subject} (count ${s.actual})` : subject;
}

/** Resolves the repo, the base and the qlty binary, or throws Stop. */
function prepare() {
	const args = parseArgs(process.argv.slice(2));
	const root = tryGit(process.cwd(), ["rev-parse", "--show-toplevel"]);
	if (!root) throw new Stop(2, "not inside a git repository");
	const base = resolveBase(root, { explicit: args.base, tool: "check-smells" });
	if (base === null) throw new Stop(0, "", "none");
	if (base.error) throw new Stop(2, base.error);
	const qlty = findQlty();
	if (qlty) return { root, base, qlty };
	if (process.env.LH_REQUIRE_QLTY === "1") {
		throw new Stop(1, "qlty is required here (LH_REQUIRE_QLTY=1) but was not found. Set QLTY_BIN, or put qlty on PATH or at ~/.qlty/bin/qlty.");
	}
	throw new Stop(0, "warning: qlty not found (QLTY_BIN, PATH, ~/.qlty/bin/qlty); skipping the smell check.", "warn");
}

/** The changed code files as { base, head } maps (relative path to text) plus the base's qlty config. */
function readSides({ root, base }) {
	const changes = changedFiles(root, base.sha).filter((change) => change.status !== "D" && isCodeFile(change.path));
	const baseBlobs = readBaseBlobs(root, base.sha, [...new Set([...changes.filter((c) => c.oldPath).map((c) => c.oldPath), CONFIG])]);
	const config = baseBlobs.get(CONFIG) ?? readWorkingFile(root, CONFIG);
	if (config === null) throw new Stop(2, `no ${CONFIG} in the base or the working tree.`);
	const baseFiles = new Map();
	const headFiles = new Map();
	for (const change of changes) {
		const now = readWorkingFile(root, change.path);
		if (now !== null) headFiles.set(change.path, now);
		const before = change.oldPath ? baseBlobs.get(change.oldPath) : null;
		if (before != null) baseFiles.set(change.path, before);
	}
	return { config, baseFiles, headFiles };
}

function printGrowth(before, after) {
	for (const file of [...new Set(addedSmells(before, after).map((s) => s.file))].sort()) {
		console.log(`  ${file}`);
		for (const s of addedSmells(before, after).filter((item) => item.file === file)) console.log(`    + ${describe(s)}`);
	}
	console.log(`\n${HINT}`);
}

function main() {
	const context = prepare();
	const { config, baseFiles, headFiles } = readSides(context);
	const before = measure(context.qlty, config, baseFiles);
	const after = measure(context.qlty, config, headFiles);
	const totals = `smells ${before.length}→${after.length}, complexity ${complexity(before)}→${complexity(after)}`;
	const against = `${context.base.label} ${context.base.sha.slice(0, 8)}`;
	if (after.length <= before.length && complexity(after) <= complexity(before)) {
		console.log(`check-smells: ok (${headFiles.size} changed code file(s) against ${against}; ${totals})`);
		return 0;
	}
	console.log(`check-smells: code smells grew compared with ${against}: ${totals}`);
	printGrowth(before, after);
	return 1;
}

try {
	process.exitCode = main();
} catch (error) {
	if (!(error instanceof Stop)) {
		console.error(`check-smells: ${error.message}`);
		process.exitCode = 2;
	} else {
		if (error.stream === "warn") console.warn(`check-smells: ${error.message}`);
		else if (error.stream === "error") console.error(`check-smells: ${error.message}`);
		process.exitCode = error.code;
	}
}
