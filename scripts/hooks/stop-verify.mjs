#!/usr/bin/env node
/**
 * Claude Code Stop hook: run `npm run verify` when code changed, block stopping while it fails.
 *
 * Skips when nothing code-related changed, or when the working-tree fingerprint equals the one of
 * the last passing verify of this session. Blocks at most MAX_BLOCKS consecutive times per session,
 * then lets the agent stop with a warning. That cap bounds the loop, so `stop_hook_active` is not
 * used to short-circuit (it would limit the agent to a single retry).
 * Never crashes the session: any internal failure exits 0.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const CODE_FILE = /\.(?:ts|tsx|js|mjs|cjs|jsx|css|json)$/;
const MAX_BLOCKS = 3;
const TAIL_LINES = 60;
const VERIFY_TIMEOUT_MS = 280_000;

function readPayload() {
	try {
		const parsed = JSON.parse(readFileSync(0, "utf8"));
		return parsed && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
}

function git(cwd, args) {
	const result = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 20_000, maxBuffer: 64 * 1024 * 1024 });
	return result.status === 0 ? result.stdout : null;
}

function statePath(sessionId) {
	const safe = String(sessionId).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
	return path.join(os.tmpdir(), `lh-stop-verify-${safe}.json`);
}

function loadState(file) {
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8"));
		return parsed && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
}

function saveState(file, state) {
	try {
		writeFileSync(file, JSON.stringify(state));
	} catch {}
}

function changedCodeFiles(status) {
	const files = [];
	for (const entry of status.split("\0")) {
		if (entry.length < 4) continue;
		const file = entry.slice(3);
		if (CODE_FILE.test(file)) files.push({ file, untracked: entry.startsWith("??") });
	}
	return files;
}

function fingerprint(root, head, changed) {
	const hash = createHash("sha256");
	hash.update(head);
	hash.update(git(root, ["diff", "HEAD"]) ?? "");
	for (const { file } of changed.filter((entry) => entry.untracked).sort((a, b) => a.file.localeCompare(b.file))) {
		hash.update(`\0${file}\0`);
		try {
			hash.update(readFileSync(path.join(root, file)));
		} catch {}
	}
	return hash.digest("hex");
}

function emit(json) {
	process.stdout.write(`${JSON.stringify(json)}\n`);
}

function main() {
	const payload = readPayload();
	const cwd = typeof payload.cwd === "string" ? payload.cwd : process.cwd();
	const root = git(cwd, ["rev-parse", "--show-toplevel"])?.trim();
	if (!root) return 0;
	const head = git(root, ["rev-parse", "HEAD"])?.trim();
	const status = git(root, ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]);
	if (!head || status === null) return 0;

	const file = statePath(payload.session_id ?? "unknown");
	const state = loadState(file);
	const referenceHead = state.passHead ?? state.baselineHead;
	if (state.baselineHead === undefined) state.baselineHead = head;

	const changed = changedCodeFiles(status);
	const fp = fingerprint(root, head, changed);
	const headMoved = referenceHead !== undefined && referenceHead !== head;
	if (state.passFp === fp || (changed.length === 0 && !headMoved)) {
		saveState(file, state);
		return 0;
	}

	const result = spawnSync("npm", ["run", "verify"], {
		cwd: root,
		encoding: "utf8",
		timeout: VERIFY_TIMEOUT_MS,
		maxBuffer: 64 * 1024 * 1024,
	});
	if (result.error || result.status === null) {
		emit({ systemMessage: `Stop hook: could not complete \`npm run verify\` (${result.error?.message ?? "timed out"}). Run it manually.` });
		return 0;
	}
	if (result.status === 0) {
		saveState(file, { baselineHead: state.baselineHead, passFp: fp, passHead: head, blocks: 0 });
		return 0;
	}

	const output = `${result.stdout}${result.stderr}`.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").trimEnd();
	const tail = output.split("\n").slice(-TAIL_LINES).join("\n");
	const blocks = Number(state.blocks) || 0;
	if (blocks >= MAX_BLOCKS) {
		saveState(file, state);
		emit({
			systemMessage: `Warning: \`npm run verify\` is still failing after ${MAX_BLOCKS} blocked stops; the Stop hook is no longer blocking. Run \`npm run verify\` and fix the failures.\n${tail}`,
		});
		return 0;
	}
	saveState(file, { ...state, blocks: blocks + 1 });
	emit({
		decision: "block",
		reason: `\`npm run verify\` failed (block ${blocks + 1}/${MAX_BLOCKS}). Fix the failures below, then finish.\n${tail}`,
	});
	return 0;
}

try {
	process.exitCode = main() ?? 0;
} catch {
	process.exitCode = 0;
}
