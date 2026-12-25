/**
 * Settings-surface render tests (thin settings wave): SSR of the section
 * components pins the THIN markup — toggle rows, the graph ladder's
 * graying, the mode control's honest disabled state, the role rows and
 * tool rows. Fetches don't run under renderToStaticMarkup (effects never
 * fire), so the SSR state IS the loading state — asserted as such.
 * Same tsx classic-JSX shim as render-sidebar.test.tsx.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { renderToStaticMarkup as renderStatic } from "react-dom/server";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { TOGGLE_TOOLS, AgentSection } from "../components/settings/agent-section.tsx";
import { AppearanceSection, GraphSection } from "../components/settings/appearance-section.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { BUILTIN_THEMES, parseHex, resolveTheme, type AppearanceSettings, type Theme } from "../src/core/index.ts";
import { KeyboardSection } from "../components/settings/keyboard-section.tsx";
import { KEYBOARD_ACTIONS } from "../src/core/index.ts";

function renderToStaticMarkup(node: React.ReactNode) {
	return renderStatic(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
}

/** The full opening tag of the element carrying a testid — attribute
 *  order in React output is not contractual, so assertions run on the
 *  whole tag instead of ordered regex chains. */
function tagOf(html: string, testid: string): string {
	const i = html.indexOf(`data-testid="${testid}"`);
	assert.ok(i >= 0, `missing ${testid}`);
	return html.slice(html.lastIndexOf("<", i), html.indexOf(">", i) + 1);
}

describe("AgentSection (thin SSR)", () => {
	it("reasoning token estimation is an accessible Context toggle, off by default and reflecting saved choices", () => {
		for (const includeReasoning of [undefined, false, true]) {
			const html = renderToStaticMarkup(<AgentSection
				agent={undefined} models={undefined} graph={undefined}
				compaction={includeReasoning === undefined ? undefined : { thresholdTokens: 120_000, includeReasoning }}
				onSectionChange={() => true} onModelsChange={() => {}} onCompactionChange={() => true}
			/>);
			const context = html.split('data-testid="group-context"')[1]?.split('data-testid="group-prompts"')[0] ?? "";
			const toggle = tagOf(context, "toggle-include-reasoning-in-token-estimates-openai-responses-only-");
			assert.ok(toggle.includes('role="switch"'));
			assert.ok(toggle.includes(`aria-checked="${includeReasoning === true}"`));
			assert.ok(toggle.includes('aria-label="Include reasoning in token estimates (OpenAI Responses only)"'));
			assert.ok(context.includes(">Include reasoning in token estimates (OpenAI Responses only)</span>"));
			assert.ok(context.includes("Off uses the original text-based estimate."));
			assert.ok(context.indexOf('data-testid="compaction-row-threshold"') < context.indexOf('data-testid="compaction-row-reasoning"'),
				"the opt-in sits below the threshold within Context");
		}
	});
	it("a DeepSeek Search pin reads by its label", () => {
		const html = renderToStaticMarkup(
			<AgentSection agent={{ search: { engine: "deepseek-search" } }} models={undefined} graph={undefined} onSectionChange={() => true} onModelsChange={() => {}} compaction={undefined} onCompactionChange={() => true} />,
		);
		assert.ok(html.includes("DeepSeek Search"), "a DeepSeek Search pin reads by its label");
	});

	it("graph disabled dims the graph-tools row with the honest hint (the predicate composes)", () => {
		const html = renderToStaticMarkup(
			<AgentSection agent={undefined} models={undefined} graph={{ enabled: false }} onSectionChange={() => true} onModelsChange={() => {}} compaction={undefined} onCompactionChange={() => true} />,
		);
		const row = html.split('data-testid="graph-tools-row"')[1]?.split('data-testid="session-tools-row"')[0] ?? "";
		assert.ok(row.includes("opacity-40"), "row dims when the graph is off");
		assert.ok(row.includes("Graph is disabled"), "the reason hint replaces the description");
		assert.ok(row.includes("disabled"), "toggle untouchable while the graph is off");
	});

	it("an explicit graphTools off shows stored-off (the record never lies)", () => {
		const html = renderToStaticMarkup(
			<AgentSection agent={{ graphTools: { enabled: false } }} models={undefined} graph={undefined} onSectionChange={() => true} onModelsChange={() => {}} compaction={undefined} onCompactionChange={() => true} />,
		);
		const row = html.split('data-testid="graph-tools-row"')[1] ?? "";
		assert.ok(row.includes('aria-checked="false"'), "stored-off renders off");
	});

	it("tools default ON (absent key = enabled)", () => {
		const html = renderToStaticMarkup(<AgentSection agent={undefined} models={undefined} graph={undefined} onSectionChange={() => true} onModelsChange={() => {}} compaction={undefined} onCompactionChange={() => true} />);
		for (const id of TOGGLE_TOOLS) {
			assert.ok(tagOf(html, `toggle-tool-${id}`).includes('aria-checked="true"'), `${id} defaults on`);
		}
	});

	it("shows one Session tools switch between Graph tools and Quizzing with the hint and stored state", () => {
		for (const value of [undefined, false]) {
			const { document } = parseHTML(renderToStaticMarkup(<AgentSection agent={value === undefined ? undefined : { tools: { query_sessions: value } }}
				models={undefined} graph={{ enabled: false }} onSectionChange={() => true} onModelsChange={() => {}} compaction={undefined} onCompactionChange={() => true} />));
			const rows = document.querySelectorAll('[data-testid="group-tools"] [data-testid="session-tools-row"]');
			assert.equal(rows.length, 1);
			const row = rows[0]!;
			assert.equal(row.previousElementSibling?.getAttribute("data-testid"), "graph-tools-row");
			assert.equal(row.nextElementSibling?.getAttribute("data-testid"), "quiz-mechanics-row");
			assert.equal(row.firstElementChild?.firstElementChild?.textContent, "Session tools");
			const switches = row.querySelectorAll('[role="switch"]');
			assert.equal(switches.length, 1);
			assert.equal(switches[0]!.getAttribute("aria-label"), "Session tools");
			assert.equal(switches[0]!.getAttribute("aria-checked"), String(value ?? true));
			assert.equal(switches[0]!.hasAttribute("disabled"), false, "session tools remain available while graph tools are disabled");
			assert.ok(!document.querySelector('[data-testid="tool-row-grep_sessions"]'));
			assert.equal(row.firstElementChild?.lastElementChild?.textContent, "Lets the main session agent search and query saved learning sessions.");
		}
	});

	it("an overridden SLOT shows its model in the trigger, tools carry the delta", () => {
		const html = renderToStaticMarkup(
			<AgentSection
				agent={{ tools: { research: false } }}
				models={{ strong: { model: { provider: "zai", id: "glm-4.7-flash" } } }}
				onSectionChange={() => true}
				onModelsChange={() => {}}
			graph={undefined} compaction={undefined} onCompactionChange={() => true} />,
		);
		// The trigger shows the stored id even with no catalog loaded (a
		// trigger reading "Default" over a live override would lie).
		assert.ok(html.includes("glm-4.7-flash"), "the override id is visible (prettyModel form, no auto-caps)");
		assert.ok(tagOf(html, "toggle-tool-research").includes('aria-checked="false"'), "research off");
		assert.ok(tagOf(html, "toggle-tool-visual").includes('aria-checked="true"'), "visual still on");
	});

});

describe("GraphSection — master switch + chunk budget (wave 7 + 2026-10-02)", () => {
	it("a stored off record shows the extraction switch off", () => {
		const html = renderToStaticMarkup(<GraphSection graph={{ enabled: false }} onSectionChange={() => true} />);
		assert.ok(tagOf(html, "toggle-extraction-enabled").includes('aria-checked="false"'));
	});

	it("the GRAPH RENDERING row (2026-10-06): display-only — absent record = factory ON, stored off shows off", () => {
		const html = renderToStaticMarkup(<GraphSection graph={undefined} onSectionChange={() => true} />);
		assert.ok(html.includes('data-testid="graph-row-rendering"'));
		assert.ok(html.includes(">Graph rendering<"));
		assert.ok(tagOf(html, "toggle-graph-rendering-enabled").includes('aria-checked="true"'), "the home defaults to the canvas");
		const off = renderToStaticMarkup(<GraphSection graph={{ rendering: false }} onSectionChange={() => true} />);
		assert.ok(tagOf(html, "toggle-extraction-enabled").includes('aria-checked="true"'), "rendering off does NOT touch extraction");
		assert.ok(tagOf(off, "toggle-graph-rendering-enabled").includes('aria-checked="false"'));
	});

	it("the chunk-budget row: unset shows EMPTY with the factory placeholder + hint — one truth with the trigger", () => {
		const html = renderToStaticMarkup(<GraphSection graph={undefined} onSectionChange={() => true} />);
		const input = tagOf(html, "input-chunk-tokens");
		assert.ok(input.includes('placeholder="10240"'), "the placeholder IS the resolved factory default");
		assert.ok(!/value="\d/.test(input), "unset renders EMPTY, not a materialized 10240");
		assert.ok(html.includes(">10240 tok</"), "the hint reports the resolved truth");
	});

	it("a stored budget shows its value and denominates the hint", () => {
		const html = renderToStaticMarkup(
			<GraphSection graph={{ enabled: true, extractionChunkTokens: 6000 }} onSectionChange={() => true} />,
		);
		assert.ok(tagOf(html, "input-chunk-tokens").includes('value="6000"'));
		assert.ok(html.includes(">6000 tok</"));
	});

	it("renders stored topic unification selection correctly", () => {
		const html = renderToStaticMarkup(
			<GraphSection
				graph={{ topics: { unification: "strict" } }}
				onSectionChange={() => true}
			/>,
		);
		assert.ok(tagOf(html, "topic-unification-folder").includes('aria-checked="false"'));
		assert.ok(tagOf(html, "topic-unification-strict").includes('aria-checked="true"'));
	});

});

/** The section as the app mounts it: under the provider the layout feeds
 *  from the record (the active theme resolved server-side). */
function renderAppearance(appearance: AppearanceSettings | undefined, customs: Theme[] = []): string {
	const theme = resolveTheme(appearance?.theme, customs);
	return renderToStaticMarkup(
		<AppearanceProvider initialAppearance={appearance} initialTheme={theme}>
			<AppearanceSection appearance={appearance} onSectionChange={() => true} />
		</AppearanceProvider>,
	);
}

describe("AppearanceSection (thin SSR)", () => {
	it("keeps advanced appearance controls collapsed by default", () => {
		const html = renderAppearance(undefined);
		const advanced = tagOf(html, "appearance-advanced");
		assert.ok(!advanced.includes(" open"));
		assert.match(html, /<summary[^>]*>Advanced<\/summary>/);
	});
	it("the theme grid lists every preset; the stored theme is pressed", () => {
		const html = renderAppearance({ theme: "catppuccin-latte" });
		for (const t of BUILTIN_THEMES) assert.ok(html.includes(`data-testid="theme-card-${t.id}"`), t.id);
		assert.ok(tagOf(html, "theme-card-catppuccin-latte").includes('aria-pressed="true"'));
		for (const t of BUILTIN_THEMES.filter((t) => t.id !== "catppuccin-latte")) {
			assert.ok(tagOf(html, `theme-card-${t.id}`).includes('aria-pressed="false"'), t.id);
		}
		const themeRow = html.slice(html.indexOf('data-testid="row-theme"'));
		assert.equal((themeRow.match(/lucide-check/g) ?? []).length, 1, "one check, on the selected card");
		assert.match(html, /Catppuccin Latte · light · sets every color below/);
		assert.ok(html.includes('data-testid="theme-import"'));
		assert.ok(html.includes('data-testid="theme-export"'));
		assert.ok(!html.includes("theme-remove-"), "presets cannot be removed");
	});

	it("absent theme = the Default card pressed", () => {
		const html = renderAppearance(undefined);
		assert.ok(tagOf(html, "theme-card-default").includes('aria-pressed="true"'));
	});

	it("an imported theme gets a custom card with a remove button", () => {
		const custom: Theme = { ...BUILTIN_THEMES[0]!, id: "my-ayu", name: "My Ayu", builtin: false };
		const html = renderAppearance({ theme: "my-ayu" }, [custom]);
		assert.ok(tagOf(html, "theme-card-my-ayu").includes('aria-pressed="true"'));
		assert.ok(html.includes('data-testid="theme-remove-my-ayu"'));
		assert.match(html, />custom</);
	});

	it("the colour rows show the active theme's values; a custom copy names its preset", () => {
		const mocha = BUILTIN_THEMES.find((t) => t.id === "catppuccin-mocha")!;
		const custom: Theme = {
			...mocha, id: "mocha-custom", name: "Mocha (custom)", builtin: false, basedOn: "catppuccin-mocha",
			colors: { ...mocha.colors, background: parseHex("#101010"), warning: parseHex("#fab387") },
		};
		const html = renderAppearance({ theme: "mocha-custom" }, [custom]);
		assert.ok(tagOf(html, "input-color-background").includes('value="#101010"'));
		assert.ok(tagOf(html, "input-color-warning").includes('value="#fab387"'));
		assert.ok(tagOf(html, "swatch-warning").includes("#fab387"));
		assert.ok(html.includes('data-testid="reset-color-background"'));
		assert.ok(!html.includes('data-testid="reset-color-text"'), "only changed rows reset");
		assert.ok(html.includes('data-testid="colors-reset"'));
		assert.match(html, /custom · from Catppuccin Mocha/);
		assert.ok(tagOf(html, "input-theme-name").includes('value="Mocha (custom)"'));
	});

	it("a preset has no reset, no name field; an imported theme without basedOn has no reset", () => {
		const preset = renderAppearance({ theme: "catppuccin-mocha" });
		assert.ok(!preset.includes("reset-color-") && !preset.includes("colors-reset") && !preset.includes("input-theme-name"));
		assert.match(preset, /Editing a built-in theme saves a copy\./);
		const imported: Theme = { ...BUILTIN_THEMES[0]!, id: "my-ayu", name: "My Ayu", builtin: false, basedOn: null, colors: { ...BUILTIN_THEMES[0]!.colors, accent: parseHex("#ffb454") } };
		const html = renderAppearance({ theme: "my-ayu" }, [imported]);
		assert.ok(html.includes('data-testid="input-theme-name"'));
		assert.ok(!html.includes("reset-color-") && !html.includes("colors-reset"));
	});

	it("the border row shows auto with the auto swatch", () => {
		const html = renderAppearance({ theme: "catppuccin-mocha" });
		assert.ok(tagOf(html, "input-color-border").includes('value="auto"'));
	});


});

describe("KeyboardSection (thin SSR)", () => {
	it("displayOnly actions list but never offer Rebind", () => {
		const html = renderToStaticMarkup(<KeyboardSection />);
		assert.ok(html.includes("Fixed — part of this screen"));
		assert.ok(!html.includes(`data-testid="kbd-rebind-question-next-row"`), "surface keys stay put");
		// The model-menu entries are GONE entirely (owner, 2026-10-10):
		// obvious in-field navigation, not settings material.
		assert.ok(!html.includes("Model menu"), "model-menu rows removed");
		assert.ok(!KEYBOARD_ACTIONS.some((a) => a.id as string === "model-menu-walk"));
		assert.ok(!KEYBOARD_ACTIONS.some((a) => a.id as string === "model-menu-pick"));
	});
});
