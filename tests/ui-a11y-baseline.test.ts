import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertMayUpdateBaseline, diffBaseline, normalizeTarget, parseBaseline, serializeBaseline, toEntries } from "../scripts/ui/a11y-baseline.mjs";

const entry = (surface: string, rule: string, target: string, theme: "light" | "dark" = "light") => ({ surface, theme, rule, target, impact: "serious" });

describe("a11y baseline logic", () => {
	it("normalizes generated ids and joins iframe paths", () => {
		assert.equal(normalizeTarget(["#radix-:r5:-trigger", "iframe", "button"]), "#radix-N >>> iframe >>> button");
		assert.equal(normalizeTarget(["#\\:r1a\\:"]), "#:rN:");
		assert.equal(normalizeTarget(['[data-session-id="123e4567-e89b-12d3-a456-426614174000"]']), '[data-session-id="<uuid>"]');
		assert.equal(normalizeTarget(['[data-session-id="chat_mjuohs00_6392e8e0"]']), '[data-session-id="chat_<id>"]');
		assert.equal(normalizeTarget([".min-w-0.flex-1 > .w-\\[44px\\].a"]), normalizeTarget([".flex-1.min-w-0 > .a.w-\\[44px\\]"]));
		assert.equal(normalizeTarget(["main > .foo"]), "main > .foo");
	});

	it("dedupes, sorts and keys by surface+theme+rule+target", () => {
		const v = (id: string, t: string) => ({ id, impact: "serious", target: [t], html: "", help: "" });
		const entries = toEntries([
			{ surface: "b", theme: "dark", violations: [v("r", "x"), v("r", "x")] },
			{ surface: "a", theme: "light", violations: [v("r", "x")] },
			{ surface: "a", theme: "dark", violations: [v("r", "x")] },
		]);
		assert.deepEqual(entries.map((e: { surface: string; theme: string }) => `${e.surface}/${e.theme}`), ["a/dark", "a/light", "b/dark"]);
	});

	it("reports only unseen-in-baseline as added and baseline-only as fixed", () => {
		const base = [entry("home", "r1", "#a"), entry("home", "r2", "#b")];
		const seen = [entry("home", "r1", "#a"), entry("home", "r3", "#c"), entry("home", "r1", "#a", "dark")];
		const diff = diffBaseline(base, seen);
		assert.deepEqual(diff.added.map((e: { rule: string; theme: string }) => `${e.rule}/${e.theme}`), ["r1/dark", "r3/light"]);
		assert.deepEqual(diff.fixed.map((e: { rule: string }) => e.rule), ["r2"]);
		assert.equal(diff.unchanged, 1);
	});

	it("round-trips a sorted, versioned file and rejects bad shapes", () => {
		const text = serializeBaseline([entry("z", "r", "t"), entry("a", "r", "t")]);
		const parsed = parseBaseline(text);
		assert.deepEqual(parsed.map((e: { surface: string }) => e.surface), ["a", "z"]);
		assert.equal(JSON.parse(text).version, 1);
		assert.throws(() => parseBaseline('{"version":2,"entries":[]}'));
		assert.throws(() => parseBaseline('{"version":1,"entries":[{"surface":"a"}]}'));
	});

	it("refuses the baseline update in CI", () => {
		assert.throws(() => assertMayUpdateBaseline({ CI: "true" }), /CI/);
		assert.doesNotThrow(() => assertMayUpdateBaseline({}));
	});
});
