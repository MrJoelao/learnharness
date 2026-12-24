import assert from "node:assert/strict";
import test from "node:test";
import { formatReport, summarize } from "../scripts/ui/doctor.mjs";

const check = (id: string, required: boolean, ok: boolean) => ({ id, label: id, required, ok, detail: "d", fix: `fix ${id}` });

test("summarize: ok unless a required check fails; optional failures are warnings", () => {
	const passing = summarize([check("a", true, true), check("b", false, false)]);
	assert.equal(passing.ok, true);
	assert.deepEqual(passing.warnings.map((c) => c.id), ["b"]);

	const failing = summarize([check("a", true, false), check("b", true, true)]);
	assert.equal(failing.ok, false);
	assert.deepEqual(failing.failedRequired.map((c) => c.id), ["a"]);
});

test("formatReport lists fixes for failures and the T3 browser caveat", () => {
	const text = formatReport(summarize([check("a", true, false), check("b", true, true)]));
	assert.match(text, /fix a/);
	assert.doesNotMatch(text, /fix b/);
	assert.match(text, /T3 browser tool/);
	assert.match(text, /1 required check/);
});

test("gatherChecks reports the pinned agent-browser, Chrome source and isolation without writing", async () => {
	const { gatherChecks } = await import("../scripts/ui/doctor.mjs");
	const checks = gatherChecks();
	const byId: Record<string, { detail: string; label: string }> = Object.fromEntries(checks.map((c: { id: string; detail: string; label: string }) => [c.id, c]));
	assert.match(byId["agent-browser"]!.detail, /pinned/);
	assert.match(byId["chrome"]!.label, /ui:browser/);
	assert.match(byId["agent-browser-isolation"]!.detail, /never auto-connects/);
	assert.match(byId["agent-browser-session"]!.detail, /one session/);
	assert.ok(byId["sandbox"]);
});
