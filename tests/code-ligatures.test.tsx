import React, { act } from "react";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { DEFAULT_THEME, resolveSettings, sanitizeUserSettings, type AppearanceSettings } from "../src/core/index.ts";
import { parseAppearanceSettingsBody } from "../src/server/settings-body.ts";
import { AppearanceProvider, useAppearance } from "../components/settings/appearance.tsx";
import { AppearanceSection } from "../components/settings/appearance-section.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";

(globalThis as Record<string, unknown>).React = React;

it("invalid writes are rejected; invalid historical disk values are dropped, never coerced ON", () => {
  for (const value of [null, "true", "false", 0, 1, [], {}]) {
    const parsed = parseAppearanceSettingsBody({ codeLigatures: value });
    assert.equal(parsed.ok, false, JSON.stringify(value));
    if (!parsed.ok) assert.equal(parsed.error, "codeLigatures must be a boolean");
    const record = sanitizeUserSettings({ version: 1, appearance: { codeLigatures: value, proseFontSize: 20 } });
    assert.deepEqual(record?.appearance, { proseFontSize: 20 });
    assert.equal(resolveSettings(record).appearance.codeLigatures, false);
  }
});

it("native and editable code plus both coding-question editor modes opt in without changing prose or diagrams", () => {
  const native = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const plugin = readFileSync(new URL("../plugins/coding-questions/src/styles.css", import.meta.url), "utf8");
  const rule = /([^{}]+)\{[^{}]*font-variant-ligatures:\s*var\(--lh-code-ligatures, none\);[^{}]*\}/g;
  const selectors = [...native.matchAll(rule)].map(match => match[1]!.replace(/\/\*[\s\S]*?\*\//g, "").trim());
  assert.deepEqual(selectors, [[
    '[data-streamdown="inline-code"]',
    '[data-streamdown="code-block"] :is(pre, code)',
    '[data-lh-md-code]',
  ].join(",\n")]);
  const pluginSelectors = [...plugin.matchAll(rule)].map(match => match[1]!.trim());
  assert.deepEqual(pluginSelectors, [".lh-coding-question .cm-scroller"]);
  assert.equal((native.match(/font-variant-ligatures:/g) ?? []).length, 1);
  assert.equal((plugin.match(/font-variant-ligatures:/g) ?? []).length, 1);
  assert.ok(!pluginSelectors[0]!.includes("contenteditable"), "the same rule covers editable and read-only editors");
});
it("the Appearance switch preserves siblings, applies immediately through the provider, and toggles back OFF", async () => {
  const dom = parseHTML("<html><body><div id='root'></div></body></html>");
  const globals = globalThis as Record<string, unknown>;
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async (url: string) => {
      assert.equal(url, "/api/themes");
      return Response.json({ themes: [DEFAULT_THEME] });
    },
  })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.getElementById("root")!);
  const writes: AppearanceSettings[] = [];
  function Panel() {
    const { delta, onAppearanceChange } = useAppearance();
    return <AppearanceSection appearance={delta} onSectionChange={next => { writes.push(next); onAppearanceChange(next); return true; }} />;
  }
  const toggle = () => document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Code ligatures"]')!;
  const token = () => document.documentElement.style.getPropertyValue("--lh-code-ligatures");
  try {
    await act(async () => root.render(<InteractionLayersProvider><AppearanceProvider initialAppearance={{ proseFontSize: 20 }} initialTheme={{ ...DEFAULT_THEME, fonts: { ui: null, reading: "Georgia" } }}><Panel /></AppearanceProvider></InteractionLayersProvider>));
    assert.equal(toggle().getAttribute("aria-checked"), "false");
    assert.equal(token(), "none");
    assert.equal(document.querySelectorAll('[data-testid="row-code-ligatures"]').length, 1);
    const proseFont = document.documentElement.style.getPropertyValue("--font-prose");
    for (const value of [true, false, true]) {
      await act(async () => toggle().click());
      assert.equal(toggle().getAttribute("aria-checked"), String(value));
      assert.equal(token(), value ? "normal" : "none");
      assert.equal(writes.at(-1)?.codeLigatures, value);
      assert.equal(writes.at(-1)?.proseFontSize, 20);
      assert.equal(document.documentElement.style.getPropertyValue("--font-prose"), proseFont);
      assert.equal(document.documentElement.style.getPropertyValue("font-variant-ligatures"), "", "no global prose shaping override");
    }
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globals[key];
    }
  }
});
