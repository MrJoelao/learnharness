import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { ToolAnnouncerProvider } from "../components/artifacts/tool-announcer.tsx";
import { ToolCallCard } from "../components/artifacts/tool-call-card.tsx";
import { LiveToolCard } from "../components/artifacts/live-tool-card.tsx";

Object.assign(globalThis, { React });

test("one persistent region announces running then done across the card remount, none inside summaries", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
	const root = createRoot(document.getElementById("root")!);
	const part = { type: "tool-read", toolCallId: "c1", input: { path: "a" } };
	const show = (node: React.ReactNode) => act(async () => root.render(<ToolAnnouncerProvider>{node}</ToolAnnouncerProvider>));
	const live = () => document.querySelector('[data-testid="tool-announcer"]')!.textContent;
	await show(<LiveToolCard part={{ ...part, state: "input-streaming" } as never} />);
	assert.match(live()!, /running/);
	await show(<ToolCallCard part={{ ...part, state: "output-available", output: "x" } as never} />);
	assert.equal(live(), "read done");
	assert.equal(document.querySelectorAll("summary [role='status']").length, 0);
	await act(async () => root.unmount());
});
