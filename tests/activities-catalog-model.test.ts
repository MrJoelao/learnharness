import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PLUGINS_FILTER, filterCatalogEntries, resultsHeading, resultsNoun, type PluginCardData } from "../components/activities-catalog/catalog-model.ts";
import { launchBlockMessage, resolveModeImageUrl } from "../components/activities-catalog/mode-status.ts";
import { getModeIcon } from "../components/activities-catalog/mode-visuals.tsx";
import type { PluginModeMetadata } from "../src/core/index.ts";

const mode = (over: Partial<PluginModeMetadata>): PluginModeMetadata => ({
	pluginId: "p",
	id: "m",
	name: "Mode",
	description: "",
	category: "Math",
	...over,
}) as PluginModeMetadata;

describe("activities catalog model", () => {
	it("filters modes by category and difficulty and sorts by name", () => {
		const modes = [mode({ id: "b", name: "Beta", difficulty: "advanced" }), mode({ id: "a", name: "Alpha", difficulty: "advanced" }), mode({ id: "c", name: "Gamma", category: "Art" })];
		const names = (category: string, difficulty: string) =>
			filterCatalogEntries(modes, [], { query: "", category, difficulty }).map(e => e.name);
		assert.deepEqual(names("all", "all"), ["Alpha", "Beta", "Gamma"]);
		assert.deepEqual(names("Math", "all"), ["Alpha", "Beta"]);
		assert.deepEqual(names("all", "advanced"), ["Alpha", "Beta"]);
	});

	it("keeps plugin cards only for the all and plugins filters", () => {
		const card = { key: "k", pluginId: "p", action: { id: "a", name: "Tool" }, busy: false, pluginName: "P", description: "" } as unknown as PluginCardData;
		const kinds = (category: string, difficulty = "all") =>
			filterCatalogEntries([], [card], { query: "", category, difficulty }).map(e => e.kind);
		assert.deepEqual(kinds("all"), ["plugin"]);
		assert.deepEqual(kinds(PLUGINS_FILTER), ["plugin"]);
		assert.deepEqual(kinds("Math"), []);
		assert.deepEqual(kinds("all", "advanced"), []);
	});

	it("describes the result summary", () => {
		assert.equal(resultsHeading("x", "all"), "Search results for “x”");
		assert.equal(resultsHeading("", PLUGINS_FILTER), "Plugins");
		assert.equal(resultsHeading("", "all"), "Results");
		assert.equal(resultsNoun(1, true), "result");
		assert.equal(resultsNoun(2, false), "modes");
	});
});

describe("activities mode status", () => {
	it("resolves image urls", () => {
		assert.equal(resolveModeImageUrl(mode({}), undefined), null);
		assert.equal(resolveModeImageUrl(mode({ image: "https://x/y.png" }), undefined), "https://x/y.png");
		assert.equal(resolveModeImageUrl(mode({ image: "/a.png" }), undefined), "/a.png");
		assert.equal(resolveModeImageUrl(mode({ image: "assets/a.png" }), undefined), "/api/plugins/p/assets/a.png");
		assert.equal(resolveModeImageUrl(mode({ image: "a.png" }), undefined), "/api/plugins/p/assets/a.png");
	});

	it("reports why a launch is blocked", () => {
		const m = mode({});
		const base = { modes: [m], plugins: [], renderers: [{ pluginId: "p", modeId: "m" }], manager: null };
		assert.equal(launchBlockMessage(m, base), null);
		assert.match(launchBlockMessage(m, { ...base, modes: [] }) ?? "", /no longer available/);
		assert.match(launchBlockMessage(m, { ...base, renderers: [] }) ?? "", /not registered/);
		const plugin = (phase: string) => ({ info: { id: "p", enabled: true }, phase });
		assert.match(launchBlockMessage(m, { ...base, plugins: [plugin("disabled")] }) ?? "", /is disabled/);
		assert.match(launchBlockMessage(m, { ...base, plugins: [plugin("error")] }) ?? "", /Initialization failed/);
	});

	it("falls back to the grid icon for unknown names", () => {
		assert.equal(getModeIcon("constructor"), getModeIcon());
		assert.notEqual(getModeIcon("Brain"), getModeIcon());
	});
});
