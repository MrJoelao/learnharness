import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import * as kit from "../scripts/ui/qa-kit.mjs";
import { normalizeAxeViolations } from "../scripts/ui/axe.mjs";
import { buildEvidence, redact, writeEvidence } from "../scripts/ui/evidence.mjs";

const FUNCTIONS = [
	"startInstance", "restartInstance", "stopInstance", "readLock", "lockPath", "releaseLock", "isPidAlive", "isLockOwnerAlive", "sweepStaleScratches",
	"loadScenario", "loadAllScenarios", "scenarioNames", "isolatedEnv", "resolveChrome", "findChrome", "needsNoSandbox",
	"runAgentBrowser", "closeAgentBrowserSession", "checkBrowserArgs", "sessionName", "buildAgentEnv",
	"assertAllowedTarget", "assertLoopbackUrl", "assertQaInstance", "collectPageIssues", "findInAppErrors", "describeInAppError", "runAxe", "writeEvidence", "redact", "captureStable", "prepareStablePage", "compareToBaseline", "visualFailed", "visualEvidence", "platformKey", "baselineStem",
	"runLayoutChecks", "findHorizontalOverflow", "findClippedText", "findOverlappingControls", "findUnreachableControls", "layoutKey",
] as const;

test("qa-kit exports the documented surface", () => {
	assert.equal(kit.QA_KIT_VERSION, 1);
	assert.equal(kit.EVIDENCE_SCHEMA_VERSION, 1);
	for (const name of FUNCTIONS) assert.equal(typeof (kit as Record<string, unknown>)[name], "function", name);
	assert.equal(typeof kit.DEFAULT_SCENARIO, "string");
	assert.equal(typeof kit.IN_APP_ERROR_TEXT, "string");
	assert.ok(Array.isArray(kit.LAYOUT_KINDS) && kit.LAYOUT_KINDS.length > 0);
	assert.ok(kit.AMBIENT_SECRET_ENV instanceof RegExp);
	assert.ok(Array.isArray(kit.KNOWN_NOISE) && kit.KNOWN_NOISE.every((re: unknown) => re instanceof RegExp));
});

function tmpDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), "lh-evidence-test."));
}

test("evidence record has the standard shape", () => {
	const dir = tmpDir();
	try {
		const file = writeEvidence(dir, buildEvidence({ kind: "ui-check", name: "n", status: "passed", lifecycle: { state: "ready", port: 3105, scratchName: "lh-run.x" } }));
		const record = JSON.parse(fs.readFileSync(file, "utf8"));
		assert.equal(record.schema, 1);
		assert.equal(path.basename(file), "evidence.json");
		for (const key of ["app", "platform", "scenario", "theme", "viewport", "lifecycle", "files", "console", "httpErrors", "jsErrors", "inAppErrors", "interactions", "axe", "visual", "notes"]) assert.ok(key in record, key);
		assert.deepEqual(record.files, { screenshots: [] });
		assert.equal(typeof record.app.dirty, "boolean");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("evidence rejects invalid records", () => {
	const dir = tmpDir();
	try {
		const ok = buildEvidence({ kind: "a11y", name: "n", status: "failed" });
		assert.throws(() => writeEvidence(dir, { ...ok, kind: "nope" } as never), /kind/);
		assert.throws(() => writeEvidence(dir, { ...ok, lifecycle: { state: "x", port: null, scratchName: "/tmp/abs" } }), /basename/);
		assert.throws(() => writeEvidence(dir, { ...ok, files: { screenshots: ["/abs/shot.png"] } }), /relative/);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("redact strips secret env values, token patterns and the home dir", () => {
	const previous = process.env.FAKE_PROVIDER_API_KEY;
	process.env.FAKE_PROVIDER_API_KEY = "hunter2-very-secret";
	try {
		const home = os.homedir();
		const out = redact({
			line: `key hunter2-very-secret in ${home}/proj and Authorization: Bearer abcdef123456 and sk-abcdefgh12345 and api_key=zzz999`,
			nested: [`${home}/x`],
		});
		assert.ok(!out.line.includes("hunter2-very-secret"));
		assert.ok(!out.line.includes("abcdef123456"));
		assert.ok(!out.line.includes("sk-abcdefgh12345"));
		assert.ok(!out.line.includes("zzz999"));
		assert.ok(out.line.includes("~/proj"));
		assert.equal(out.nested[0], "~/x");
	} finally {
		if (previous === undefined) delete process.env.FAKE_PROVIDER_API_KEY;
		else process.env.FAKE_PROVIDER_API_KEY = previous;
	}
});

test("written evidence is redacted and deterministic", () => {
	const dir = tmpDir();
	const previous = process.env.FAKE_PROVIDER_API_KEY;
	process.env.FAKE_PROVIDER_API_KEY = "hunter2-very-secret";
	try {
		const record = buildEvidence({
			kind: "e2e-test",
			name: "t",
			status: "failed",
			startedAt: "2026-01-01T00:00:00.000Z",
			finishedAt: "2026-01-01T00:00:01.000Z",
			notes: [`leak hunter2-very-secret ${os.homedir()}/p`],
		});
		const reversed = Object.fromEntries(Object.entries(record).reverse()) as typeof record;
		const first = fs.readFileSync(writeEvidence(dir, record), "utf8");
		const second = fs.readFileSync(writeEvidence(dir, reversed), "utf8");
		assert.equal(first, second);
		assert.ok(!first.includes("hunter2-very-secret"));
		assert.ok(!first.includes(os.homedir() + "/p"));
		const keys = Object.keys(JSON.parse(first));
		assert.deepEqual(keys, [...keys].sort());
	} finally {
		if (previous === undefined) delete process.env.FAKE_PROVIDER_API_KEY;
		else process.env.FAKE_PROVIDER_API_KEY = previous;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("axe results normalize to one entry per node", () => {
	const result = {
		violations: [
			{ id: "color-contrast", impact: "serious", help: "Elements must have sufficient color contrast", nodes: [{ target: ["#a"], html: "x".repeat(500) }, { target: [["iframe", "#b"]], html: "<b>" }] },
			{ id: "weird", impact: null, help: "h", nodes: [{ target: [".c"], html: "<i>" }] },
		],
	};
	const out = normalizeAxeViolations(result);
	assert.equal(out.length, 3);
	assert.deepEqual(out[0], { id: "color-contrast", impact: "serious", target: ["#a"], html: "x".repeat(200), help: "Elements must have sufficient color contrast" });
	assert.deepEqual(out[1]?.target, ["iframe", "#b"]);
	assert.equal(out[2]?.impact, "unknown");
});
