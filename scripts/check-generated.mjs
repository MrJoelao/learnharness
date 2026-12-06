/** Regenerate tracked generated files and fail if the working tree differs from the regenerated output. */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const DOCS_REL = "docs/plugin-api";
const DOCS_DIR = path.join(ROOT, "docs", "plugin-api");
const STDERR_TAIL_LINES = 20;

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

function formatCmd(scriptArgs) {
	return [
		"node",
		...scriptArgs.map((arg) => {
			const rel = path.relative(ROOT, arg);
			return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : arg;
		}),
	].join(" ");
}

function runGenerator(scriptArgs) {
	const result = spawnSync(process.execPath, scriptArgs, {
		cwd: ROOT,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});
	if (!result.error && result.status === 0) {
		if (result.stdout) process.stdout.write(result.stdout);
		if (result.stderr) process.stderr.write(result.stderr);
		return true;
	}

	const exitLabel =
		result.status !== null
			? `exit ${result.status}`
			: result.signal
				? `signal ${result.signal}`
				: `error ${result.error?.message ?? "unknown"}`;
	console.error(`[check:generated] generator failed: ${formatCmd(scriptArgs)} (${exitLabel})`);
	const stderr = result.stderr?.trimEnd();
	if (stderr) {
		const tail = stderr.split("\n").slice(-STDERR_TAIL_LINES).join("\n");
		console.error(tail);
	} else if (result.error) {
		console.error(result.error.message);
	}
	return false;
}

function main() {
	const before = snapshotDir(DOCS_DIR);
	const tempDir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "lh-check-generated-"));

	try {
		if (!runGenerator([path.join(ROOT, "scripts", "build-plugin-types.mjs")])) {
			return 2;
		}
		if (
			!runGenerator([
				path.join(ROOT, "scripts", "build-plugin-api-reference.mjs"),
				path.join(ROOT, "dist", "plugin-sdk"),
				tempDir,
			])
		) {
			return 2;
		}

		const after = snapshotDir(tempDir);
		const { added, removed, changed } = diffSnapshots(before, after);

		if (added.length === 0 && removed.length === 0 && changed.length === 0) {
			console.log("[check:generated] OK: all tracked generated files are up to date.");
			return 0;
		}

		fs.rmSync(DOCS_DIR, { recursive: true, force: true });
		fs.cpSync(tempDir, DOCS_DIR, { recursive: true });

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
		return 1;
	} finally {
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
}

process.exit(main());
