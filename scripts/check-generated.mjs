/** Regenerate tracked generated files and fail if they differ from git HEAD/index. */
import { spawnSync } from "node:child_process";
import * as path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const TRACKED_PATHS = ["docs/plugin-api"];

function runGit(args) {
	const result = spawnSync("git", args, {
		cwd: ROOT,
		encoding: "utf8",
	});
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(`git ${args[0]} failed (${result.status}): ${result.stderr.trim()}`);
	}
	return result.stdout;
}

function runNode(scriptArgs, label) {
	const result = spawnSync(process.execPath, scriptArgs, {
		cwd: ROOT,
		stdio: "inherit",
	});
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(`${label} failed with exit code ${result.status}`);
	}
}

runNode([path.join(ROOT, "scripts", "build-plugin-types.mjs")], "build-plugin-types");
runNode(
	[
		path.join(ROOT, "scripts", "build-plugin-api-reference.mjs"),
		path.join(ROOT, "dist", "plugin-sdk"),
		path.join(ROOT, "docs", "plugin-api"),
	],
	"build-plugin-api-reference",
);

const statusOutput = runGit(["status", "--porcelain", "--untracked-files=all", "--", ...TRACKED_PATHS]);
const changedLines = statusOutput
	.split(/\r?\n/)
	.map((line) => line.trimEnd())
	.filter(Boolean);

if (changedLines.length === 0) {
	console.log("[check:generated] OK: all tracked generated files are up to date.");
	process.exit(0);
}

console.error("[check:generated] Drift detected in tracked generated files:");
for (const line of changedLines) {
	console.error(`  ${line}`);
}

const diffStat = runGit(["diff", "--stat", "--", ...TRACKED_PATHS]).trimEnd();
if (diffStat) {
	console.error(`\n${diffStat}`);
}

console.error(
	"\nRegenerated files have been left in place. Run `npm run generate:plugin-api` and commit the result.",
);
process.exit(1);
