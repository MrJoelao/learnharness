/**
 * Agent-agnostic stop gate: run `npm run verify` when code changed, block stopping while it fails.
 *
 * Skips when nothing code-related changed, or when the working-tree fingerprint equals the one of
 * the last passing verify of this session. Blocks at most MAX_BLOCKS consecutive times per
 * fingerprint, then lets the agent stop with a warning; new edits (a different fingerprint) reset
 * the counter. That cap bounds the loop, so `stop_hook_active` is not used to short-circuit (it
 * would limit the agent to a single retry).
 * State is kept per repo root and per ref. A ref seen for the first time is baselined at the merge-base
 * with the previous ref's baseline (HEAD when none), so new branches with commits are verified while
 * plain branch switches are not.
 * `sessionStart` records the starting HEAD so commits made before the first stop check are verified.
 * No stdin/stdout: adapters own the protocol. Never throws: any internal failure allows.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const CODE_FILE = /\.(?:ts|tsx|js|mjs|cjs|jsx|css|json)$/;
const GENERATED_DOCS = /^docs\/plugin-api\//;
const IGNORED_FILE = /(?:^|\/)next-env\.d\.ts$|^\.claude\/worktrees\//;
const MAX_BLOCKS = 3;
const TAIL_LINES = 60;
const VERIFY_TIMEOUT_MS = 280_000;
const DEFAULT_VERIFY_COMMAND = ["npm", "run", "verify"];
const ALLOW = { action: "allow" };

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
	const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
	try {
		writeFileSync(tmp, JSON.stringify(state));
		renameSync(tmp, file);
	} catch {
		try {
			rmSync(tmp, { force: true });
		} catch {}
	}
}

function changedCodeFiles(status) {
	const files = [];
	for (const entry of status.split("\0")) {
		if (entry.length < 4) continue;
		const file = entry.slice(3);
		if ((CODE_FILE.test(file) || GENERATED_DOCS.test(file)) && !IGNORED_FILE.test(file)) files.push({ file, untracked: entry.startsWith("??") });
	}
	return files;
}

function fingerprint(root, head, changed) {
	const hash = createHash("sha256");
	hash.update(head);
	const tracked = changed.filter((entry) => !entry.untracked).map((entry) => `:(literal)${entry.file}`);
	if (tracked.length > 0) hash.update(git(root, ["diff", "HEAD", "--", ...tracked]) ?? "");
	for (const { file } of changed.filter((entry) => entry.untracked).sort((a, b) => a.file.localeCompare(b.file))) {
		hash.update(`\0${file}\0`);
		try {
			hash.update(readFileSync(path.join(root, file)));
		} catch {}
	}
	return hash.digest("hex");
}

function runVerify(root, command) {
	return new Promise((resolve) => {
		const child = spawn(command[0], command.slice(1), { cwd: root, detached: true, shell: process.platform === "win32", stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		let settled = false;
		const killGroup = () => {
			if (child.pid === undefined) return;
			if (process.platform === "win32") {
				// Negative pids (process groups) don't exist on Windows; taskkill /T kills the cmd.exe -> npm -> node tree.
				spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
				return;
			}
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

function loadContext(sessionId, cwd) {
	const root = git(cwd, ["rev-parse", "--show-toplevel"])?.trim();
	if (!root) return undefined;
	const head = git(root, ["rev-parse", "HEAD"])?.trim();
	if (!head) return undefined;
	const file = statePath(sessionId ?? "unknown");
	const loaded = loadState(file);
	const roots = loaded.roots && typeof loaded.roots === "object" ? loaded.roots : {};
	const entry = roots[root] && typeof roots[root].refs === "object" ? roots[root] : undefined;
	const refs = { ...entry?.refs };
	const ref = git(root, ["symbolic-ref", "-q", "HEAD"])?.trim() || `HEAD@${head}`;
	const persist = (refState) => saveState(file, { roots: { ...roots, [root]: { lastRef: ref, refs: { ...refs, [ref]: refState } } } });
	return { root, head, entry, refs, ref, persist };
}

/**
 * @param {{ sessionId?: string, cwd: string }} input
 * @returns {void}
 */
export function sessionStart({ sessionId, cwd }) {
	try {
		const ctx = loadContext(sessionId, cwd);
		if (ctx && ctx.entry === undefined) ctx.persist({ baselineHead: ctx.head });
	} catch {}
}

/**
 * @param {{ sessionId?: string, cwd: string, verifyCommand?: string[] }} input
 * @returns {Promise<{ action: "allow" | "block" | "warn", reason?: string, message?: string }>}
 */
export async function stopCheck(input) {
	try {
		return await stopCheckUnsafe(input);
	} catch {
		return ALLOW;
	}
}

async function stopCheckUnsafe({ sessionId, cwd, verifyCommand = DEFAULT_VERIFY_COMMAND }) {
	const ctx = loadContext(sessionId, cwd);
	if (!ctx) return ALLOW;
	const { root, head, entry, refs, ref, persist } = ctx;

	const status = git(root, ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]);
	if (status === null) return ALLOW;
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
		return ALLOW;
	}

	if (state.failFp !== undefined && state.failFp !== fp) state.blocks = 0;
	if (state.failFp === fp && (Number(state.blocks) || 0) >= MAX_BLOCKS) {
		persist(state);
		return {
			action: "warn",
			message: "Warning: `npm run verify` is still failing on unchanged code; the Stop hook is no longer blocking. Run `npm run verify` and fix the failures.",
		};
	}

	if (!existsSync(path.join(root, "node_modules", ".bin"))) {
		return { action: "warn", message: "Stop hook: node_modules is missing in this checkout, so `npm run verify` cannot run. Run `npm ci`, then `npm run verify`." };
	}

	const result = await runVerify(root, verifyCommand);
	if (result.error || result.status === null) {
		return { action: "warn", message: `Stop hook: could not complete \`npm run verify\` (${result.error?.message ?? "killed"}). Run it manually.` };
	}
	if (result.status === 0) {
		persist({ baselineHead: state.baselineHead, passFp: fp, passHead: head, blocks: 0 });
		return ALLOW;
	}

	const output = `${result.stdout}${result.stderr}`.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").trimEnd();
	const tail = output.split("\n").slice(-TAIL_LINES).join("\n");
	const blocks = Number(state.blocks) || 0;
	persist({ ...state, failFp: fp, blocks: blocks + 1 });
	return {
		action: "block",
		reason: `\`npm run verify\` failed (block ${blocks + 1}/${MAX_BLOCKS}). Fix the failures below, then finish.\n${tail}`,
	};
}
