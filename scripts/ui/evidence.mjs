// Standard evidence record shared by host e2e, ui:check, the launcher failure report, the a11y run and the plugin harness.
// One `evidence.json` per evidence dir; every string is redacted before it reaches disk.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AMBIENT_SECRET_ENV } from "../isolated-env.mjs";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export const EVIDENCE_SCHEMA_VERSION = 1;
export const EVIDENCE_FILE = "evidence.json";
export const EVIDENCE_KINDS = ["e2e-test", "ui-check", "boot-failure", "a11y", "visual", "interaction"];
export const EVIDENCE_STATUSES = ["passed", "failed", "skipped"];

/**
 * @typedef {{ step: string, ok: boolean, detail: string }} Interaction
 * @typedef {{ violations: import("./axe.mjs").AxeViolation[], byImpact: Record<string, number>, newViolations?: import("./axe.mjs").AxeViolation[] }} AxeSummary
 * @typedef {{
 *   schema: 1,
 *   kind: "e2e-test" | "ui-check" | "boot-failure" | "a11y" | "visual" | "interaction",
 *   name: string,
 *   status: "passed" | "failed" | "skipped",
 *   startedAt: string,
 *   finishedAt: string,
 *   app: { version: string, commit: string, dirty: boolean },
 *   platform: { os: string, arch: string, release: string, node: string },
 *   scenario: { name: string, testProvider: boolean } | null,
 *   theme: "light" | "dark" | null,
 *   viewport: { width: number, height: number } | null,
 *   lifecycle: { state: string, port: number | null, scratchName: string },
 *   files: { screenshots: string[], a11ySnapshot?: string, serverLog?: string, axe?: string, visualDiff?: string },
 *   console: string[],
 *   httpErrors: string[],
 *   jsErrors: string[],
 *   inAppErrors: string[],
 *   interactions: Interaction[],
 *   axe: AxeSummary | null,
 *   visual: Record<string, unknown> | null,
 *   notes: string[],
 * }} EvidenceRecord
 */

/** @type {EvidenceRecord["app"] | null} */
let appInfo = null;

function gitOut(args) {
	return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

/** @returns {EvidenceRecord["app"]} */
function readAppInfo() {
	if (appInfo) return appInfo;
	let version = "unknown";
	let commit = "unknown";
	let dirty = false;
	try {
		version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
		commit = gitOut(["rev-parse", "--short", "HEAD"]);
		dirty = gitOut(["status", "--porcelain"]) !== "";
	} catch {
		/* not a git checkout */
	}
	appInfo = { version, commit, dirty };
	return appInfo;
}

/** @returns {EvidenceRecord["platform"]} */
function readPlatform() {
	return { os: os.platform(), arch: os.arch(), release: os.release(), node: process.version };
}

/**
 * Fill every field a caller does not set. `kind`, `name` and `status` are required.
 * @param {Partial<EvidenceRecord> & Pick<EvidenceRecord, "kind" | "name" | "status">} partial
 * @returns {EvidenceRecord}
 */
export function buildEvidence(partial) {
	const now = new Date().toISOString();
	return {
		schema: EVIDENCE_SCHEMA_VERSION,
		startedAt: now,
		finishedAt: now,
		app: readAppInfo(),
		platform: readPlatform(),
		scenario: null,
		theme: null,
		viewport: null,
		lifecycle: { state: "unknown", port: null, scratchName: "" },
		console: [],
		httpErrors: [],
		jsErrors: [],
		inAppErrors: [],
		interactions: [],
		axe: null,
		visual: null,
		notes: [],
		...partial,
		files: { screenshots: [], ...partial.files },
	};
}

/** `/tmp/lh-run.abc` -> `lh-run.abc`; evidence never carries the full scratch path. @param {string | null | undefined} scratch */
export const scratchName = (scratch) => (scratch ? path.basename(scratch) : "");

const SECRET_PATTERNS = [
	[/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]"],
	[/\bsk-[A-Za-z0-9_-]{8,}/g, "[REDACTED]"],
	[/((?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password)["']?\s*[=:]\s*["']?)[^\s"',;&]+/gi, "$1[REDACTED]"],
];

const MIN_SECRET_LENGTH = 6;

/** Values of ambient credential env vars present now. Longest first so a prefix never leaves a tail. */
function secretValues() {
	const values = [];
	for (const [key, value] of Object.entries(process.env)) {
		if (value && value.length >= MIN_SECRET_LENGTH && AMBIENT_SECRET_ENV.test(key)) values.push(value);
	}
	return values.sort((a, b) => b.length - a.length);
}

/** @param {string} text @param {string} needle @param {string} replacement */
const replaceAll = (text, needle, replacement) => (needle ? text.split(needle).join(replacement) : text);

/** @param {string} text */
function redactString(text) {
	let out = text;
	for (const secret of secretValues()) out = replaceAll(out, secret, "[REDACTED]");
	for (const [pattern, replacement] of SECRET_PATTERNS) out = out.replace(pattern, replacement);
	const home = os.homedir();
	if (home && home !== "/" && home.length > 1) out = replaceAll(out, home, "~");
	return out;
}

/**
 * Deep copy with every string redacted: ambient secret env values, bearer tokens, sk-... keys, `api_key=...`-style pairs,
 * and the home dir replaced by `~`. Never reads or writes an env dump.
 * @template T @param {T} value @returns {T}
 */
export function redact(value) {
	if (typeof value === "string") return /** @type {T} */ (/** @type {unknown} */ (redactString(value)));
	if (Array.isArray(value)) return /** @type {T} */ (/** @type {unknown} */ (value.map((item) => redact(item))));
	if (value && typeof value === "object") {
		return /** @type {T} */ (/** @type {unknown} */ (Object.fromEntries(Object.entries(value).map(([key, item]) => [redactString(key), redact(item)]))));
	}
	return value;
}

/** Streamed line by line so a multi-MB log never doubles in memory more than one chunk. @param {string} text */
export function redactLog(text) {
	return text.split("\n").map(redactString).join("\n");
}

/** @param {unknown} value @param {string} what @param {string} type */
function expectType(value, what, type) {
	if (typeof value !== type) throw new Error(`evidence: ${what} must be a ${type}`);
}

/** @param {unknown} value @param {string} what */
function expectStringArray(value, what) {
	if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw new Error(`evidence: ${what} must be an array of strings`);
}

/**
 * Throw when `record` is not a valid EvidenceRecord (schema 1).
 * @param {any} record @returns {asserts record is EvidenceRecord}
 */
export function validateEvidence(record) {
	if (!record || typeof record !== "object") throw new Error("evidence: record must be an object");
	if (record.schema !== EVIDENCE_SCHEMA_VERSION) throw new Error(`evidence: schema must be ${EVIDENCE_SCHEMA_VERSION}`);
	if (!EVIDENCE_KINDS.includes(record.kind)) throw new Error(`evidence: kind must be one of ${EVIDENCE_KINDS.join("|")}`);
	if (!EVIDENCE_STATUSES.includes(record.status)) throw new Error(`evidence: status must be one of ${EVIDENCE_STATUSES.join("|")}`);
	expectType(record.name, "name", "string");
	expectType(record.startedAt, "startedAt", "string");
	expectType(record.finishedAt, "finishedAt", "string");
	for (const key of ["version", "commit"]) expectType(record.app?.[key], `app.${key}`, "string");
	expectType(record.app?.dirty, "app.dirty", "boolean");
	for (const key of ["os", "arch", "release", "node"]) expectType(record.platform?.[key], `platform.${key}`, "string");
	if (record.scenario !== null) {
		expectType(record.scenario?.name, "scenario.name", "string");
		expectType(record.scenario?.testProvider, "scenario.testProvider", "boolean");
	}
	if (record.theme !== null && record.theme !== "light" && record.theme !== "dark") throw new Error("evidence: theme must be light|dark|null");
	if (record.viewport !== null) {
		expectType(record.viewport?.width, "viewport.width", "number");
		expectType(record.viewport?.height, "viewport.height", "number");
	}
	expectType(record.lifecycle?.state, "lifecycle.state", "string");
	if (record.lifecycle.port !== null) expectType(record.lifecycle.port, "lifecycle.port", "number");
	expectType(record.lifecycle.scratchName, "lifecycle.scratchName", "string");
	if (record.lifecycle.scratchName.includes("/")) throw new Error("evidence: lifecycle.scratchName must be a basename");
	expectStringArray(record.files?.screenshots, "files.screenshots");
	for (const file of Object.values(record.files).flat()) {
		if (typeof file !== "string" || path.isAbsolute(file)) throw new Error("evidence: files.* must be paths relative to the evidence dir");
	}
	for (const key of ["console", "httpErrors", "jsErrors", "inAppErrors", "notes"]) expectStringArray(record[key], key);
	if (!Array.isArray(record.interactions) || record.interactions.some((i) => typeof i?.step !== "string" || typeof i.ok !== "boolean" || typeof i.detail !== "string")) {
		throw new Error("evidence: interactions must be {step, ok, detail}[]");
	}
	if (record.axe !== null && (!Array.isArray(record.axe?.violations) || typeof record.axe.byImpact !== "object")) throw new Error("evidence: axe must be {violations, byImpact}|null");
	if (record.visual !== null && (typeof record.visual !== "object" || Array.isArray(record.visual))) throw new Error("evidence: visual must be an object|null");
}

/** Recursively sort object keys so the same record always serializes to the same bytes. @param {unknown} value @returns {unknown} */
function sortKeys(value) {
	if (Array.isArray(value)) return value.map(sortKeys);
	if (value && typeof value === "object") {
		return Object.fromEntries(
			Object.keys(value)
				.sort()
				.filter((key) => /** @type {Record<string, unknown>} */ (value)[key] !== undefined)
				.map((key) => [key, sortKeys(/** @type {Record<string, unknown>} */ (value)[key])]),
		);
	}
	return value;
}

/**
 * Validate, redact and write `<dir>/evidence.json` (sorted keys, 2-space indent, trailing newline). Returns the file path.
 * @param {string} dir @param {EvidenceRecord} record
 */
export function writeEvidence(dir, record) {
	validateEvidence(record);
	fs.mkdirSync(dir, { recursive: true });
	const file = path.join(dir, EVIDENCE_FILE);
	fs.writeFileSync(file, `${JSON.stringify(sortKeys(redact(record)), null, 2)}\n`);
	return file;
}
