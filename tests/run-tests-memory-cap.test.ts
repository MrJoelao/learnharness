import assert from "node:assert/strict";
import { test } from "node:test";
import {
	DEFAULT_CONCURRENCY,
	defaultConcurrency,
	defaultMemoryMax,
	normalizeConcurrency,
	oomMessage,
	parseMemoryMax,
	probeScope,
	resolveConcurrency,
	scopeArgs,
	wrapCommand,
} from "../scripts/lib/test-memory-cap.mjs";

const GIB = 1024 ** 3;

test("defaultConcurrency scales with CPU threads and RAM within [2, 6]", () => {
	assert.equal(defaultConcurrency(2, 8 * GIB), 2);
	assert.equal(defaultConcurrency(4, 16 * GIB), 2);
	assert.equal(defaultConcurrency(8, 15 * GIB), 4);
	assert.equal(defaultConcurrency(12, 32 * GIB), 6);
	assert.equal(defaultConcurrency(32, 64 * GIB), 6);
	assert.equal(defaultConcurrency(16, 8 * GIB), 2);
	assert.equal(defaultConcurrency(Number.NaN, 16 * GIB), 2);
});

test("defaultMemoryMax scales with concurrency", () => {
	assert.equal(defaultMemoryMax(1), "8G");
	assert.equal(defaultMemoryMax(2), "8G");
	assert.equal(defaultMemoryMax(3), "9G");
	assert.equal(defaultMemoryMax(8), "24G");
	assert.equal(defaultMemoryMax(Number.NaN), defaultMemoryMax(DEFAULT_CONCURRENCY));
});

test("parseMemoryMax defaults, overrides and disables", () => {
	const expectedDefault = defaultMemoryMax(DEFAULT_CONCURRENCY);
	assert.deepEqual(parseMemoryMax(undefined), { cap: expectedDefault, invalid: false });
	assert.deepEqual(parseMemoryMax(""), { cap: expectedDefault, invalid: false });
	assert.deepEqual(parseMemoryMax(undefined, 4), { cap: "12G", invalid: false });
	assert.deepEqual(parseMemoryMax("6G"), { cap: "6G", invalid: false });
	assert.deepEqual(parseMemoryMax("256M"), { cap: "256M", invalid: false });
	assert.deepEqual(parseMemoryMax("1.5G"), { cap: "1.5G", invalid: false });
	assert.deepEqual(parseMemoryMax("50%"), { cap: "50%", invalid: false });
	assert.deepEqual(parseMemoryMax("0"), { cap: null, invalid: false });
	assert.deepEqual(parseMemoryMax("OFF"), { cap: null, invalid: false });
});

test("parseMemoryMax rejects garbage and absurdly low caps", () => {
	for (const bad of ["lots", "0G", "0.5K", "255M", "100K", "1024", "0%", "101%"]) {
		assert.deepEqual(parseMemoryMax(bad, 3), { cap: "9G", invalid: true }, bad);
	}
});

test("resolveConcurrency prefers the CLI arg, then env, then default", () => {
	assert.equal(resolveConcurrency([], undefined), DEFAULT_CONCURRENCY);
	assert.equal(resolveConcurrency([], "5"), 5);
	assert.equal(resolveConcurrency(["--test-concurrency=4"], "5"), 4);
	assert.equal(resolveConcurrency(["--test-concurrency", "6"], undefined), 6);
	assert.equal(resolveConcurrency(["--test-concurrency=0"], "3"), 3);
	assert.equal(resolveConcurrency([], "nope"), DEFAULT_CONCURRENCY);
});

test("normalizeConcurrency strips every user form and returns one effective count", () => {
	assert.deepEqual(normalizeConcurrency(["--test-concurrency", "3", "tests/a.test.tsx"], undefined), {
		concurrency: 3,
		args: ["tests/a.test.tsx"],
	});
	assert.deepEqual(normalizeConcurrency(["--test-concurrency=4", "--test-timeout=5000", "tests/a.test.tsx"], "5"), {
		concurrency: 4,
		args: ["--test-timeout=5000", "tests/a.test.tsx"],
	});
	assert.deepEqual(normalizeConcurrency(["tests/a.test.tsx", "--test-concurrency"], "7"), {
		concurrency: 7,
		args: ["tests/a.test.tsx"],
	});
});

test("normalizeConcurrency falls back to the default for a non-numeric TEST_CONCURRENCY", () => {
	assert.deepEqual(normalizeConcurrency(["tests/a.test.tsx"], "abc"), { concurrency: DEFAULT_CONCURRENCY, args: ["tests/a.test.tsx"] });
	assert.deepEqual(normalizeConcurrency(["tests/a.test.tsx"], "7"), { concurrency: 7, args: ["tests/a.test.tsx"] });
});

test("normalizeConcurrency never swallows a flag or test file after a bare --test-concurrency", () => {
	assert.deepEqual(normalizeConcurrency(["--test-concurrency", "--test-timeout=5000", "tests/a.test.tsx"], undefined), {
		concurrency: DEFAULT_CONCURRENCY,
		args: ["--test-timeout=5000", "tests/a.test.tsx"],
	});
	assert.deepEqual(normalizeConcurrency(["--test-concurrency", "abc", "tests/a.test.tsx"], undefined), {
		concurrency: DEFAULT_CONCURRENCY,
		args: ["tests/a.test.tsx"],
	});
});

test("wrapCommand builds a capped, OOM-grouped systemd scope argv", () => {
	const w = wrapCommand("6G", "/usr/bin/node", ["a", "--b"], "lh-tests-1");
	assert.equal(w.command, "systemd-run");
	assert.deepEqual(w.args, [
		"--user", "--scope", "--quiet", "--slice=lh-tests.slice", "--unit=lh-tests-1",
		"-p", "MemoryMax=6G", "-p", "MemorySwapMax=0", "-p", "OOMPolicy=kill", "-p", "TimeoutStopSec=5",
		"--", "/usr/bin/node", "a", "--b",
	]);
	assert.ok(scopeArgs("6G").includes("--collect"));
});

test("oomMessage distinguishes scope and shared limits and accounts for aggregate pressure", () => {
	const m = oomMessage("12G", 3);
	assert.match(m, /scope limit is 12G/);
	assert.match(m, /share an 8 GiB limit/);
	assert.match(m, /3 test worker/);
	assert.match(m, /other guarded suites/);
	assert.match(m, /raising TEST_MEMORY_MAX cannot raise the shared limit/);
});

test("probeScope is silent and false off Linux", () => {
	assert.equal(probeScope("1G", "darwin"), false);
	assert.equal(probeScope("1G", "win32"), false);
});
