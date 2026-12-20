import assert from "node:assert/strict";
import test from "node:test";
import { TIERS } from "../scripts/qa.mjs";

type Step = { name: string; args: string[] };
const tiers = TIERS as Record<"fast" | "verify" | "deep", Step[]>;

test("fast skips the verify tests step and ends with test:changed", () => {
	assert.ok(tiers.fast[0]?.args.includes("--skip=tests"));
	assert.equal(tiers.fast.at(-1)?.name, "test:changed");
});

test("verify runs the full suite, build and e2e like CI standard", () => {
	const names = tiers.verify.map((s) => s.name);
	assert.ok(tiers.verify.some((s) => s.args.includes("--full")));
	assert.ok(names.indexOf("build") < names.indexOf("test:e2e"));
});

test("deep is verify plus the standalone smokes", () => {
	assert.deepEqual(tiers.deep.slice(0, tiers.verify.length), tiers.verify);
	assert.ok(tiers.deep.length > tiers.verify.length);
});
