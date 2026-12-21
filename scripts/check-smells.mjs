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
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { resolveBase } from "./lib/base-ref.mjs";
import { changedFiles, isCodeFile, readBaseBlobs, readWorkingFile, tryGit } from "./lib/changed-files.mjs";

const QLTY_BATCH = 200;
const CONFIG = ".qlty/qlty.toml";
const COMPLEXITY_RULE = "function-complexity";
const HINT = "hint: simplify the code; do not move smells, do not loosen .qlty/qlty.toml.";

function parseArgs(argv) {
	let base = null;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--base") {
			base = argv[++i];
			if (!base) throw new Error("--base needs a ref");
		} else if (arg.startsWith("--base=")) {
			base = arg.slice("--base=".length);
		} else {
			throw new Error(`unknown argument: ${arg} (usage: check-smells.mjs [--base <ref>])`);
		}
	}
	return { base };
}

function findQlty(env = process.env) {
	if (env.QLTY_BIN) return fs.existsSync(env.QLTY_BIN) ? env.QLTY_BIN : null;
	const name = process.platform === "win32" ? "qlty.exe" : "qlty";
	const dirs = [...(env.PATH ?? "").split(path.delimiter), path.join(os.homedir(), ".qlty", "bin")];
	for (const dir of dirs) {
		const candidate = path.join(dir, name);
		if (dir && fs.existsSync(candidate)) return candidate;
	}
	return null;
}

/** @typedef {{ file: string, rule: string, fn: string, actual: number }} Smell */

/** Runs qlty on `files` (relative paths already written under `dir`) and returns its smells. */
function runQlty(qlty, dir, files) {
	/** @type {Smell[]} */
	const smells = [];
	for (let i = 0; i < files.length; i += QLTY_BATCH) {
		const result = spawnSync(qlty, ["smells", "--sarif", "--no-duplication", "--no-upgrade-check", ...files.slice(i, i + QLTY_BATCH)], {
			cwd: dir,
			encoding: "utf8",
			maxBuffer: 256 * 1024 * 1024,
		});
		if (result.error) throw new Error(`could not run qlty: ${result.error.message}`);
		let sarif;
		try {
			sarif = JSON.parse(result.stdout);
		} catch {
			throw new Error(`qlty smells exited ${result.status} without SARIF output:\n${result.stderr.trim().split("\n").slice(-10).join("\n")}`);
		}
		for (const run of sarif.runs ?? []) {
			for (const item of run.results ?? []) {
				const count = /count = (\d+)/.exec(item.message?.text ?? "");
				smells.push({
					file: item.locations?.[0]?.physicalLocation?.artifactLocation?.uri ?? "?",
					rule: String(item.ruleId ?? "?").replace(/^qlty:/, ""),
					fn: item.partialFingerprints?.["function.name"] ?? "",
					actual: item.properties?.actual ?? (count ? Number(count[1]) : 1),
				});
			}
		}
	}
	return smells;
}

/** Measures one side: `contents` maps relative path to file text; a throwaway repo gets the base config. */
function measure(qlty, config, contents) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-smells-"));
	try {
		execFileSync("git", ["init", "-q"], { cwd: dir });
		fs.mkdirSync(path.join(dir, ".qlty"));
		fs.writeFileSync(path.join(dir, CONFIG), config);
		for (const [file, text] of contents) {
			fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
			fs.writeFileSync(path.join(dir, file), text);
		}
		return runQlty(qlty, dir, [...contents.keys()]);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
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

function main() {
	let args;
	try {
		args = parseArgs(process.argv.slice(2));
	} catch (error) {
		console.error(`check-smells: ${error.message}`);
		return 2;
	}
	const root = tryGit(process.cwd(), ["rev-parse", "--show-toplevel"]);
	if (!root) {
		console.error("check-smells: not inside a git repository");
		return 2;
	}
	const base = resolveBase(root, { explicit: args.base, tool: "check-smells" });
	if (base === null) return 0;
	if (base.error) {
		console.error(`check-smells: ${base.error}`);
		return 2;
	}
	const qlty = findQlty();
	if (!qlty) {
		if (process.env.LH_REQUIRE_QLTY === "1") {
			console.error("check-smells: qlty is required here (LH_REQUIRE_QLTY=1) but was not found. Set QLTY_BIN, or put qlty on PATH or at ~/.qlty/bin/qlty.");
			return 1;
		}
		console.warn("check-smells: warning: qlty not found (QLTY_BIN, PATH, ~/.qlty/bin/qlty); skipping the smell check.");
		return 0;
	}

	const changes = changedFiles(root, base.sha).filter((change) => change.status !== "D" && isCodeFile(change.path));
	const baseBlobs = readBaseBlobs(root, base.sha, [...new Set([...changes.filter((c) => c.oldPath).map((c) => c.oldPath), CONFIG])]);
	const config = baseBlobs.get(CONFIG) ?? readWorkingFile(root, CONFIG);
	if (config === null) {
		console.error(`check-smells: no ${CONFIG} in the base or the working tree.`);
		return 2;
	}

	const baseFiles = new Map();
	const headFiles = new Map();
	for (const change of changes) {
		const now = readWorkingFile(root, change.path);
		if (now !== null) headFiles.set(change.path, now);
		const before = change.oldPath ? baseBlobs.get(change.oldPath) : null;
		if (before != null) baseFiles.set(change.path, before);
	}

	const before = measure(qlty, config, baseFiles);
	const after = measure(qlty, config, headFiles);
	const baseShort = base.sha.slice(0, 8);
	const totals = `smells ${before.length}→${after.length}, complexity ${complexity(before)}→${complexity(after)}`;
	if (after.length <= before.length && complexity(after) <= complexity(before)) {
		console.log(`check-smells: ok (${headFiles.size} changed code file(s) against ${base.label} ${baseShort}; ${totals})`);
		return 0;
	}
	console.log(`check-smells: code smells grew compared with ${base.label} ${baseShort}: ${totals}`);
	const added = addedSmells(before, after);
	for (const file of [...new Set(added.map((s) => s.file))].sort()) {
		console.log(`  ${file}`);
		for (const s of added.filter((item) => item.file === file)) console.log(`    + ${describe(s)}`);
	}
	console.log("");
	console.log(HINT);
	return 1;
}

try {
	process.exitCode = main();
} catch (error) {
	console.error(`check-smells: ${error.message}`);
	process.exitCode = 2;
}
