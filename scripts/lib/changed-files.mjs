import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** Shared by check-ratchet and check-smells: the code files that differ from a base, and their contents on both sides. */
const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".jsx"]);
const EXCLUDED_PREFIXES = ["node_modules/", ".next/", "dist/", "docs/plugin-api/", ".claude/worktrees/"];
const EXCLUDED_SEGMENTS = ["/node_modules/", "/.next/", "/dist/"];
const ADD_BATCH = 500;

export function git(cwd, args, options = {}) {
	return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024, ...options });
}

export function tryGit(cwd, args) {
	try {
		return git(cwd, args).trim();
	} catch {
		return null;
	}
}

export function isCodeFile(file) {
	if (!CODE_EXTENSIONS.has(path.extname(file))) return false;
	if (EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix))) return false;
	return !EXCLUDED_SEGMENTS.some((segment) => `/${file}`.includes(segment));
}

/**
 * Changed paths between base and the working tree (tracked, staged and untracked,
 * honoring .gitignore), with rename detection. A throwaway copy of the real index
 * (`git rev-parse --git-path index`, so linked worktrees use their own) keeps files
 * that are staged but ignored (`git add -f`), and gets an intent-to-add entry for each
 * untracked code file (and any `alsoTrack` path), so they take part in rename
 * detection. The real index is untouched; intent-to-add only writes the empty blob
 * (e69de29). The copy's mtime is set to 1 s after the epoch (0 disables git's check),
 * so every entry is racy and the working-tree diff reads every file: a same-size edit
 * made in the same timestamp tick is still seen (racy-git).
 */
export function changedFiles(root, base, alsoTrack = []) {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ratchet-"));
	const tmpIndex = path.join(tmpDir, "index");
	try {
		const realIndex = path.resolve(root, git(root, ["rev-parse", "--git-path", "index"]).trim());
		if (fs.existsSync(realIndex)) {
			fs.copyFileSync(realIndex, tmpIndex);
			fs.utimesSync(tmpIndex, 1, 1);
		}
		const env = { ...process.env, GIT_INDEX_FILE: tmpIndex };
		const untracked = git(root, ["ls-files", "--others", "--exclude-standard", "-z"], { env })
			.split("\0")
			.filter((file) => file && (isCodeFile(file) || alsoTrack.includes(file)));
		for (let i = 0; i < untracked.length; i += ADD_BATCH) {
			git(root, ["add", "--intent-to-add", "--", ...untracked.slice(i, i + ADD_BATCH)], { env });
		}
		const out = git(root, ["diff", "--no-ext-diff", "-M", "--name-status", "-z", base, "--"], { env });
		const parts = out.split("\0");
		const changes = [];
		for (let i = 0; i < parts.length - 1; ) {
			const status = parts[i++];
			if (status.startsWith("R")) {
				changes.push({ status: "R", oldPath: parts[i], path: parts[i + 1] });
				i += 2;
			} else if (status.startsWith("C")) {
				changes.push({ status: "A", oldPath: null, path: parts[i + 1] });
				i += 2;
			} else {
				changes.push({ status: status[0], oldPath: status[0] === "A" ? null : parts[i], path: parts[i] });
				i += 1;
			}
		}
		return changes;
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

/** Reads many `<base>:<path>` blobs with one `git cat-file --batch`; missing paths map to null. */
export function readBaseBlobs(root, base, paths) {
	const result = new Map();
	if (paths.length === 0) return result;
	const out = execFileSync("git", ["cat-file", "--batch"], {
		cwd: root,
		input: paths.map((p) => `${base}:${p}\n`).join(""),
		maxBuffer: 1024 * 1024 * 1024,
	});
	let offset = 0;
	for (const p of paths) {
		const headerEnd = out.indexOf(0x0a, offset);
		const header = out.subarray(offset, headerEnd).toString("utf8");
		offset = headerEnd + 1;
		const match = /^\S+ (\S+) (\d+)$/.exec(header);
		if (!match) {
			result.set(p, null);
			continue;
		}
		const size = Number(match[2]);
		result.set(p, match[1] === "blob" ? out.subarray(offset, offset + size).toString("utf8") : null);
		offset += size + 1;
	}
	return result;
}

export function readWorkingFile(root, file) {
	const full = path.join(root, file);
	try {
		const stat = fs.lstatSync(full);
		return stat.isFile() ? fs.readFileSync(full, "utf8") : null;
	} catch {
		return null;
	}
}
