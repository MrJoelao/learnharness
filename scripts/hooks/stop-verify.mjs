#!/usr/bin/env node
/**
 * Claude Code Stop hook: run `npm run verify` when code changed, block stopping while it fails.
 *
 * Skips when nothing code-related changed, or when the working-tree fingerprint equals the one of
 * the last passing verify of this session. Blocks at most MAX_BLOCKS consecutive times per
 * fingerprint, then lets the agent stop with a warning; new edits (a different fingerprint) reset
 * the counter. That cap bounds the loop, so `stop_hook_active` is not used to short-circuit (it
 * would limit the agent to a single retry).
 * State is kept per repo root and per ref. A ref seen for the first time is baselined at the merge-base
 * with the previous ref's baseline (HEAD when none), so new branches with commits are verified while
 * plain branch switches are not.
 * `session-start` mode (SessionStart hook) records the starting HEAD so commits made before the
 * first Stop are verified.
 * Never crashes the session: any internal failure exits 0.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const CODE_FILE = /\.(?:ts|tsx|js|mjs|cjs|jsx|css|json)$/;
const IGNORED_FILE = /(?:^|\/)next-env\.d\.ts$/;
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
		if (CODE_FILE.test(file) && !IGNORED_FILE.test(file)) files.push({ file, untracked: entry.startsWith("??") });
	}
	return files;
}

function fingerprint(root, head, changed) {
	const hash = createHash("sha256");
	hash.update(head);
	hash.update(git(root, ["diff", "HEAD", "--", ".", ":(exclude,glob)**/next-env.d.ts"]) ?? "");
	for (const { file } of changed.filter((entry) => entry.untracked).sort((a, b) => a.file.localeCompare(b.file))) {
		hash.update(`\0${file}\0`);
		try {
			hash.update(readFileSync(path.join(root, file)));
		} catch {}
	}
	return hash.digest("hex");
}

function runVerify(root) {
	return new Promise((resolve) => {
		const child = spawn("npm", ["run", "verify"], { cwd: root, detached: true, stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		let settled = false;
		const killGroup = () => {
			try {
				process.kill(-child.pid, "SIGKILL");
			} catch {}
		};
		const done = (value) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			killGroup();
			resolve({ stdout, stderr, ...value });
		};
		const timer = setTimeout(() => done({ status: null, error: new Error("timed out") }), VERIFY_TIMEOUT_MS);
		child.stdout.on("data", (chunk) => (stdout += chunk));
		child.stderr.on("data", (chunk) => (stderr += chunk));
		child.on("error", (error) => done({ status: null, error }));
		child.on("close", (status) => done({ status }));
	});
}

function emit(json) {
	process.stdout.write(`${JSON.stringify(json)}\n`);
}

async function main() {
	const payload = readPayload();
	const cwd = typeof payload.cwd === "string" ? payload.cwd : process.cwd();
	const root = git(cwd, ["rev-parse", "--show-toplevel"])?.trim();
	if (!root) return 0;
	const head = git(root, ["rev-parse", "HEAD"])?.trim();
	if (!head) return 0;

	const file = statePath(payload.session_id ?? "unknown");
	const loaded = loadState(file);
	const roots = loaded.roots && typeof loaded.roots === "object" ? loaded.roots : {};
	const entry = roots[root] && typeof roots[root].refs === "object" ? roots[root] : undefined;
	const refs = { ...entry?.refs };
	const ref = git(root, ["symbolic-ref", "-q", "HEAD"])?.trim() || `HEAD@${head}`;
	const persist = (refState) => saveState(file, { roots: { ...roots, [root]: { lastRef: ref, refs: { ...refs, [ref]: refState } } } });
	if (process.argv[2] === "session-start") {
		if (entry === undefined) persist({ baselineHead: head });
		return 0;
	}

	const status = git(root, ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]);
	if (status === null) return 0;
	let state = refs[ref];
	if (state === undefined) {
		const lastBaseline = refs[entry?.lastRef]?.baselineHead;
		const base = lastBaseline && git(root, ["merge-base", "HEAD", lastBaseline])?.trim();
		state = { baselineHead: base || head };
	}
	const referenceHead = state.passHead ?? state.baselineHead;
	const changed = changedCodeFiles(status);
	const headMoved = referenceHead !== head;
	const fp = fingerprint(root, head, changed);
	if (state.passFp === fp || (changed.length === 0 && !headMoved)) {
		persist(state);
		return 0;
	}

	if (state.failFp !== undefined && state.failFp !== fp) state.blocks = 0;
	if (state.failFp === fp && (Number(state.blocks) || 0) >= MAX_BLOCKS) {
		persist(state);
		emit({ systemMessage: "Warning: `npm run verify` is still failing on unchanged code; the Stop hook is no longer blocking. Run `npm run verify` and fix the failures." });
		return 0;
	}

	const result = await runVerify(root);
	if (result.error || result.status === null) {
		emit({ systemMessage: `Stop hook: could not complete \`npm run verify\` (${result.error?.message ?? "killed"}). Run it manually.` });
		return 0;
	}
	if (result.status === 0) {
		persist({ baselineHead: state.baselineHead, passFp: fp, passHead: head, blocks: 0 });
		return 0;
	}

	const output = `${result.stdout}${result.stderr}`.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").trimEnd();
	const tail = output.split("\n").slice(-TAIL_LINES).join("\n");
	const blocks = Number(state.blocks) || 0;
	if (blocks >= MAX_BLOCKS) {
		persist({ ...state, failFp: fp });
		emit({
			systemMessage: `Warning: \`npm run verify\` is still failing after ${MAX_BLOCKS} blocked stops; the Stop hook is no longer blocking. Run \`npm run verify\` and fix the failures.\n${tail}`,
		});
		return 0;
	}
	persist({ ...state, failFp: fp, blocks: blocks + 1 });
	emit({
		decision: "block",
		reason: `\`npm run verify\` failed (block ${blocks + 1}/${MAX_BLOCKS}). Fix the failures below, then finish.\n${tail}`,
	});
	return 0;
}

try {
	process.exitCode = (await main()) ?? 0;
} catch {
	process.exitCode = 0;
}
