/** Regenerate tracked generated files and fail if the working tree differs from the regenerated output. */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const DOCS_REL = "docs/plugin-api";
const DOCS_DIR = path.join(ROOT, "docs", "plugin-api");

function snapshotDir(dir) {
	const files = new Map();
	if (!fs.existsSync(dir)) return files;

	function walk(current) {
		const entries = fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en"));
		for (const entry of entries) {
			const fullPath = path.join(current, entry.name);
			const relPath = path.relative(dir, fullPath).split(path.sep).join("/");
			if (entry.isDirectory()) {
				walk(fullPath);
			} else if (entry.isFile()) {
				const hash = createHash("sha256").update(fs.readFileSync(fullPath)).digest("hex");
				files.set(relPath, hash);
			} else if (entry.isSymbolicLink()) {
				files.set(relPath, `symlink:${fs.readlinkSync(fullPath)}`);
			}
		}
	}

	walk(dir);
	return files;
}

function diffSnapshots(before, after) {
	const added = [];
	const removed = [];
	const changed = [];

	for (const [file, hash] of after) {
		if (!before.has(file)) {
			added.push(file);
		} else if (before.get(file) !== hash) {
			changed.push(file);
		}
	}
	for (const file of before.keys()) {
		if (!after.has(file)) {
			removed.push(file);
		}
	}

	added.sort((a, b) => a.localeCompare(b, "en"));
	removed.sort((a, b) => a.localeCompare(b, "en"));
	changed.sort((a, b) => a.localeCompare(b, "en"));
	return { added, removed, changed };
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

const before = snapshotDir(DOCS_DIR);

runNode([path.join(ROOT, "scripts", "build-plugin-types.mjs")], "build-plugin-types");
fs.rmSync(DOCS_DIR, { recursive: true, force: true });
runNode(
	[
		path.join(ROOT, "scripts", "build-plugin-api-reference.mjs"),
		path.join(ROOT, "dist", "plugin-sdk"),
		DOCS_DIR,
	],
	"build-plugin-api-reference",
);

const after = snapshotDir(DOCS_DIR);
const { added, removed, changed } = diffSnapshots(before, after);

if (added.length === 0 && removed.length === 0 && changed.length === 0) {
	console.log("[check:generated] OK: all tracked generated files are up to date.");
	process.exit(0);
}

console.error("[check:generated] Drift detected in tracked generated files:");
for (const file of added) {
	console.error(`  A ${DOCS_REL}/${file}`);
}
for (const file of changed) {
	console.error(`  M ${DOCS_REL}/${file}`);
}
for (const file of removed) {
	console.error(`  D ${DOCS_REL}/${file}`);
}

console.error(
	"\nRegenerated files have been left in place. Review the changes and commit the result.",
);
process.exit(1);
