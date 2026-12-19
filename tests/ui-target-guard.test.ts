import assert from "node:assert/strict";
import test from "node:test";
import { assertLoopbackUrl, assertQaInstance, resolveRoute } from "../scripts/ui/target-guard.mjs";

test("assertLoopbackUrl accepts loopback hosts only", () => {
	for (const ok of ["http://localhost:3105/", "http://127.0.0.1:3105", "http://[::1]:3105/x"]) {
		assert.ok(assertLoopbackUrl(ok));
	}
	for (const bad of ["http://example.com", "http://192.168.1.5:3105", "http://localhost.evil.com", "http://0.0.0.0:3105", "file:///etc/passwd", "nope"]) {
		assert.throws(() => assertLoopbackUrl(bad), /refusing|only http|not a valid/);
	}
});

test("assertQaInstance requires a live lock on the same port", () => {
	const url = new URL("http://localhost:3105");
	const lock = { version: 2, token: "t", createdAt: 0, state: "ready" as const, pid: 1, owner: { pid: 1, start: null }, scratch: "/s", port: 3105 };
	assertQaInstance(url, lock, () => true);
	assert.throws(() => assertQaInstance(url, null, () => true), /no running QA instance/);
	assert.throws(() => assertQaInstance(url, lock, () => false), /no running QA instance/);
	assert.throws(() => assertQaInstance(new URL("http://localhost:3000"), lock, () => true), /not the QA instance/);
});

test("resolveRoute keeps routes on the approved origin", () => {
	assert.equal(resolveRoute("/settings?x=1", "http://localhost:3105").href, "http://localhost:3105/settings?x=1");
	for (const bad of ["//127.0.0.1:3000/x", "http://example.com", "http://localhost:3000/"]) {
		assert.throws(() => resolveRoute(bad, "http://localhost:3105"), /leaves the approved origin/);
	}
});
