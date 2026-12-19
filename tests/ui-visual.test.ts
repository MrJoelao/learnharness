import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PNG } from "pngjs";
import { compareToBaseline, visualFailed } from "../scripts/ui/visual.mjs";

const viewport = { width: 20, height: 10 };

function solid(color: [number, number, number], paint?: (png: PNG) => void): Buffer {
	const png = new PNG(viewport);
	for (let i = 0; i < png.data.length; i += 4) png.data.set([...color, 255], i);
	paint?.(png);
	return PNG.sync.write(png);
}

function setup() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-visual-test."));
	const input = (png: Buffer, extra: Record<string, unknown> = {}) => ({ name: "n", surface: "home", theme: "light", viewport, png, baselineDir: path.join(root, "base"), outDir: path.join(root, "out"), platform: "test-x64", update: false, ...extra });
	const baseline = path.join(root, "base", "test-x64", "home--light--20x10.png");
	return { root, input, baseline };
}

test("missing baseline is reported, not failed, unless strict", () => {
	const { root, input } = setup();
	try {
		const r = compareToBaseline(input(solid([255, 255, 255])));
		assert.equal(r.status, "missing-baseline");
		assert.ok(fs.existsSync(r.actualPath));
		assert.equal(visualFailed(r, false), false);
		assert.equal(visualFailed(r, true), true);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("update writes the baseline, then identical pixels match", () => {
	const { root, input, baseline } = setup();
	try {
		const png = solid([10, 20, 30]);
		assert.equal(compareToBaseline(input(png, { update: true })).status, "updated");
		assert.ok(fs.existsSync(baseline));
		const r = compareToBaseline(input(png));
		assert.equal(r.status, "match");
		assert.equal(r.diffRatio, 0);
		assert.equal(r.diffPath, null);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("mismatch over maxDiffRatio writes diff.png; under it still matches", () => {
	const { root, input } = setup();
	try {
		compareToBaseline(input(solid([255, 255, 255]), { update: true }));
		const changed = solid([255, 255, 255], (png) => {
			for (let x = 0; x < 10; x++) png.data.set([0, 0, 0, 255], x * 4);
		});
		const r = compareToBaseline(input(changed));
		assert.equal(r.status, "mismatch");
		assert.equal(r.diffPixels, 10);
		assert.equal(r.diffRatio, 10 / 200);
		assert.ok(r.diffPath && fs.existsSync(r.diffPath));
		assert.equal(visualFailed(r, false), true);
		assert.equal(compareToBaseline(input(changed, { maxDiffRatio: 0.1 })).status, "match");
		const faint = solid([255, 255, 255], (png) => png.data.set([250, 250, 250, 255], 0));
		assert.equal(compareToBaseline(input(faint)).status, "match", "sub-threshold color drift is ignored");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("size change is a mismatch; update refuses in CI", () => {
	const { root, input } = setup();
	const ci = process.env.CI;
	try {
		compareToBaseline(input(solid([1, 2, 3]), { update: true }));
		const big = PNG.sync.write(new PNG({ width: 30, height: 10 }));
		const r = compareToBaseline(input(big));
		assert.equal(r.status, "mismatch");
		assert.equal(r.diffRatio, 1);
		process.env.CI = "1";
		assert.throws(() => compareToBaseline(input(solid([1, 2, 3]), { update: true })), /CI/);
	} finally {
		if (ci === undefined) delete process.env.CI;
		else process.env.CI = ci;
		fs.rmSync(root, { recursive: true, force: true });
	}
});
