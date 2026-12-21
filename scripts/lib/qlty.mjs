import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** Running `qlty smells` on in-memory file contents, for check-smells. */
const QLTY_BATCH = 200;
export const CONFIG = ".qlty/qlty.toml";

export function findQlty(env = process.env) {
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

const tail = (text) => text.trim().split("\n").slice(-10).join("\n");

/** Runs qlty on `files` (relative paths already written under `dir`) and returns its smells. */
function runQlty(qlty, dir, files) {
	/** @type {Smell[]} */
	const smells = [];
	for (let i = 0; i < files.length; i += QLTY_BATCH) {
		const result = spawnSync(qlty, ["smells", "--sarif", "--no-duplication", "--no-upgrade-check", "--", ...files.slice(i, i + QLTY_BATCH)], {
			cwd: dir,
			encoding: "utf8",
			maxBuffer: 256 * 1024 * 1024,
		});
		if (result.error) throw new Error(`could not run qlty: ${result.error.message}`);
		if (result.status !== 0) throw new Error(`qlty smells exited ${result.status}:\n${tail(result.stderr)}`);
		let sarif;
		try {
			sarif = JSON.parse(result.stdout);
		} catch {
			throw new Error(`qlty smells exited ${result.status} without SARIF output:\n${tail(result.stderr)}`);
		}
		for (const run of sarif.runs ?? []) {
			for (const item of run.results ?? []) {
				const count = /count = (\d+)/.exec(item.message?.text ?? "");
				smells.push({
					file: decodeURIComponent(item.locations?.[0]?.physicalLocation?.artifactLocation?.uri ?? "?"),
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
export function measure(qlty, config, contents) {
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
