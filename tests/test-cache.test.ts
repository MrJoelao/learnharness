import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { computeTestFileHash, readTestCache, writeTestCache } from "../scripts/lib/test-cache.mjs";

const roots: string[] = [];
after(() => {
	for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
});

function makeFixture(): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-test-cache-"));
	roots.push(root);
	fs.mkdirSync(path.join(root, "src", "core"), { recursive: true });
	fs.mkdirSync(path.join(root, "tests"), { recursive: true });
	fs.writeFileSync(path.join(root, "src", "core", "leaf.ts"), "export const leaf = 1;\n");
	fs.writeFileSync(path.join(root, "src", "core", "mid.ts"), 'import { leaf } from "./leaf.ts";\nexport const mid = leaf + 1;\n');
	fs.writeFileSync(path.join(root, "tests", "sample.test.ts"), 'import { mid } from "@/src/core/mid";\nexport const v = mid;\n');
	return root;
}

test("computeTestFileHash is deterministic and invalidates on transitive dependency changes", () => {
	const root = makeFixture();
	const h1 = computeTestFileHash(root, "tests/sample.test.ts");
	const h2 = computeTestFileHash(root, "tests/sample.test.ts");
	assert.equal(h1, h2);

	fs.writeFileSync(path.join(root, "src", "core", "leaf.ts"), "export const leaf = 2;\n");
	const h3 = computeTestFileHash(root, "tests/sample.test.ts");
	assert.notEqual(h3, h1);
});

test("readTestCache and writeTestCache round-trip entries safely", () => {
	const root = makeFixture();
	const cachePath = path.join(root, ".cache", "test-cache-v1.json");
	assert.deepEqual(readTestCache(cachePath), {});
	writeTestCache(cachePath, { "tests/sample.test.ts": "abc123" });
	assert.deepEqual(readTestCache(cachePath), { "tests/sample.test.ts": "abc123" });
});
