import React, { act, useContext, useRef } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ArtifactPanelProvider, ARTIFACT_PANEL } from "../components/artifacts/artifact-panel.tsx";
import { ArtifactPanelContext } from "../components/artifacts/artifact-panel-context.tsx";
import { ARTIFACT_HIGHLIGHT_ATTR, ARTIFACT_MESSAGE_ATTR, resolveArtifact, revealArtifactMessage, type ArtifactRef } from "../components/artifacts/artifact-ref.ts";
import { copyText } from "../components/artifacts/copy.ts";
import { RightPanelRegion } from "../components/right-panel.tsx";
import { SurfaceRegion, usePageSurfaceBoundary } from "../components/plugin-surfaces.tsx";
import { findCurrentSurfaceBoundary } from "../components/plugin-surface-targets.ts";
import { renderToStaticMarkup } from "react-dom/server";
import { SubagentSteerCard } from "../components/artifacts/steer-card.tsx";
import { buildSubagentSteer } from "../src/core/contracts.ts";
import { projectView } from "../src/core/view.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const steerFor = (toolCallId: string, kind: "demo" | "visual") => projectView([buildSubagentSteer(
	{ id: `job-${toolCallId}`, kind, toolCallId },
	kind === "demo" ? { title: "Pendulum", html: "<p>demo</p>", tested: true } : { svg: "<svg width=\"10\"/>", notes: "" } as never,
)])[0]!;
const toolCall = (toolCallId: string) => ({ id: `a-${toolCallId}`, role: "assistant", parts: [{ type: "tool-dispatch_demo", toolCallId, state: "output-available" }] }) as never;

describe("copyText", () => {
	it("reports copied after a successful write", async () => {
		const written: string[] = [];
		assert.equal(await copyText("<svg/>", { writeText: async (text) => { written.push(text); } }), "copied");
		assert.deepEqual(written, ["<svg/>"]);
	});
	it("reports failed when the write is rejected or there is no clipboard", async () => {
		assert.equal(await copyText("x", { writeText: async () => { throw new Error("denied"); } }), "failed");
		assert.equal(await copyText("x", undefined), "failed");
	});
});

describe("resolveArtifact", () => {
	const ref: ArtifactRef = { toolCallId: "c1", kind: "demo", title: "Pendulum" };
	it("is ready once the steer is delivered", () => {
		const steer = steerFor("c1", "demo");
		const view = resolveArtifact([toolCall("c1"), steer], ref);
		assert.equal(view.status, "ready");
		assert.equal(view.status === "ready" && view.messageId, steer.id);
	});
	it("is loading while only the tool call exists", () => {
		assert.equal(resolveArtifact([toolCall("c1")], ref).status, "loading");
	});
	it("is stale when neither the call nor the steer remain, or the kind differs", () => {
		assert.equal(resolveArtifact([], ref).status, "stale");
		assert.notEqual(resolveArtifact([steerFor("c1", "visual")], ref).status, "ready");
	});
});

describe("artifact cards", () => {
	it("offer copy, and open-in-panel only with a panel and a creating tool call", () => {
		const bare = renderToStaticMarkup(<SubagentSteerCard message={steerFor("c1", "demo") as never} />);
		assert.match(bare, /demo-copy/);
		assert.ok(!bare.includes("artifact-open-panel"), "no panel context, no button");
		const withPanel = renderToStaticMarkup(
			<ArtifactPanelContext.Provider value={{ open() {} }}><SubagentSteerCard message={steerFor("c1", "visual") as never} /></ArtifactPanelContext.Provider>,
		);
		assert.match(withPanel, /visual-copy/);
		assert.match(withPanel, /artifact-open-panel/);
	});
});

describe("revealArtifactMessage", () => {
	it("flags the delivered message and reports a missing one", async () => {
		const f = await mountPluginChrome({ activate() {} }, <div><div {...{ [ARTIFACT_MESSAGE_ATTR]: "m1" }} data-testid="t" /></div>);
		try {
			assert.equal(revealArtifactMessage(f.document, "m1"), true);
			assert.ok(f.document.querySelector(`[${ARTIFACT_HIGHLIGHT_ATTR}]`));
			assert.equal(revealArtifactMessage(f.document, "gone"), false);
		} finally { await f.close(); }
	});
});

function Opener({ artifact }: { artifact: ArtifactRef }) {
	const panel = useContext(ArtifactPanelContext);
	return <button data-testid="opener" onClick={() => panel?.open(artifact)}>open</button>;
}
function Page({ messages, artifact }: { messages: never[]; artifact: ArtifactRef }) {
	const body = useRef<HTMLDivElement>(null), frame = useRef<HTMLDivElement>(null), region = useRef<HTMLElement>(null);
	const target = usePageSurfaceBoundary({ active: true, viewKey: "chat", panelView: ["session", "one"], bodyRef: body, frameRef: frame, panelRef: region });
	return <div ref={frame}><div ref={body}>
		<ArtifactPanelProvider messages={messages} surfaceTarget={target}>
			<Opener artifact={artifact} />
			{messages.map((m: { id: string }) => <div key={m.id} {...{ [ARTIFACT_MESSAGE_ATTR]: m.id }} data-testid={`msg-${m.id}`} />)}
			<SurfaceRegion target={target} />
		</ArtifactPanelProvider>
	</div><RightPanelRegion regionRef={region} /></div>;
}

describe("artifact panel", () => {
	const ref: ArtifactRef = { toolCallId: "c1", kind: "demo", title: "Pendulum" };
	const steer = steerFor("c1", "demo");
	const entries = () => findCurrentSurfaceBoundary(document)?.rightPanel?.getSnapshot().entries.map((e) => e.id) ?? [];

	it("opens as one tab, links back to the message, goes stale after a rewind, and closes", async () => {
		const f = await mountPluginChrome({ activate() {} }, <Page messages={[toolCall("c1"), steer] as never[]} artifact={ref} />);
		try {
			await f.click(f.document.querySelector<HTMLElement>("[data-testid=opener]")!);
			assert.deepEqual(entries(), [ARTIFACT_PANEL]);
			const panel = f.document.querySelector("[data-testid=artifact-panel]")!;
			assert.ok(panel.querySelector("iframe"), "the demo renders in the panel");
			assert.equal(panel.querySelector("[data-testid=artifact-open-panel]"), null, "no open button inside the panel");
			await f.click(panel.querySelector<HTMLElement>("[data-testid=artifact-show-in-conversation]")!);
			assert.ok(f.document.querySelector(`[data-testid=msg-${steer.id}][${ARTIFACT_HIGHLIGHT_ATTR}]`), "origin message highlighted");

			await f.render(<Page messages={[] as never[]} artifact={ref} />);
			assert.match(f.document.querySelector("[data-testid=artifact-stale]")?.textContent ?? "", /no longer in the conversation/);
			assert.equal(f.document.querySelector("[data-testid=artifact-show-in-conversation]"), null);

			await f.click(f.document.querySelector<HTMLElement>("[data-testid=artifact-close]")!);
			assert.deepEqual(entries(), []);
		} finally { await f.close(); }
	});

	it("shows the loading state while the result has not arrived", async () => {
		const f = await mountPluginChrome({ activate() {} }, <Page messages={[toolCall("c1")] as never[]} artifact={ref} />);
		try {
			await f.click(f.document.querySelector<HTMLElement>("[data-testid=opener]")!);
			assert.ok(f.document.querySelector("[data-testid=artifact-loading]"));
		} finally { await f.close(); }
	});
});
