import React, { act, type ReactNode } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { AgentSection } from "../components/settings/agent-section.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { WizardShell } from "../components/wizard/wizard-shell.tsx";
import { WizardDialog } from "../components/wizard/wizard-dialog.tsx";
import { DEFAULT_TUTOR_VOICE, type TutorVoice } from "../src/core/index.ts";
import { installModalDom } from "./modal-dom.ts";

type Call = { method: string; url: string; body?: unknown; signal?: AbortSignal };
type Responder = (call: Call) => Response | Promise<Response>;

const voiceBody = (voice: TutorVoice, configured: boolean) => Response.json({ voice, configured });

/** Mounts `node` in a linkedom DOM with a stubbed fetch; every request is logged. */
async function mount(node: ReactNode, respond: Responder) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.assign(dom.window, { innerWidth: 1280, innerHeight: 800 });
	const globals = globalThis as Record<string, unknown>;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	const calls: Call[] = [];
	const fixed: Record<string, unknown> = {
		"/api/search": { available: false, engine: null, reason: "x" },
		"/api/keys": { keys: [] },
		"/api/models": { models: [], slots: { strong: null, cheap: null, vision: null } },
		"/api/settings/prompts": { prober: [], teacher: [], practice: [] },
		"/api/personal-instructions": { text: "" },
	};
	for (const [key, value] of Object.entries({
		window: dom.window,
		document: dom.document,
		navigator: globals.navigator ?? { userAgent: "", platform: "" },
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		CustomEvent: dom.window.CustomEvent,
		requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
		cancelAnimationFrame: (id: number) => clearTimeout(id),
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string, init?: RequestInit) => {
			if (!url.startsWith("/api/tutor-voice")) return new Response(JSON.stringify(fixed[url] ?? {}));
			const call: Call = { method: init?.method ?? "GET", url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}), ...(init?.signal ? { signal: init.signal } : {}) };
			calls.push(call);
			return respond(call);
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const restoreModalDom = installModalDom(dom);
	const root = createRoot(document.getElementById("root")!);
	await act(async () => root.render(<InteractionLayersProvider>{node}</InteractionLayersProvider>));
	const cleanup = async () => {
		await act(async () => { root.unmount(); await new Promise((resolve) => setTimeout(resolve, 5)); });
		restoreModalDom();
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	};
	return { calls, cleanup };
}

const byId = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
const text = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent ?? "";
const click = (id: string) => act(async () => byId(id).click());

const saved: TutorVoice = { ...DEFAULT_TUTOR_VOICE, tone: "warm" };

it("voice step: loads the saved voice, selection marks the value, Save PUTs the exact draft", async () => {
	const { calls, cleanup } = await mount(<WizardDialog open onClose={() => {}} />, (call) =>
		call.method === "PUT" ? voiceBody(call.body as TutorVoice, true) : voiceBody(saved, true));
	try {
		assert.equal(byId("voice-tone-warm").getAttribute("aria-checked"), "true", "loaded voice is selected");
		assert.equal(byId("voice-save").disabled, true, "clean draft cannot save");
		await click("voice-length-concise");
		await click("voice-humor-light");
		assert.equal(byId("voice-length-concise").getAttribute("aria-checked"), "true");
		assert.equal(byId("voice-length-balanced").getAttribute("aria-checked"), "false");
		await click("voice-save");
		const put = calls.find((c) => c.method === "PUT");
		assert.ok(put);
		assert.equal(put.url, "/api/tutor-voice");
		assert.deepEqual(put.body, { ...saved, length: "concise", humor: "light" });
		assert.equal(text("voice-status"), "Saved");
		assert.equal(byId("voice-save").disabled, true, "saved draft is clean");
	} finally {
		await cleanup();
	}
});

it("voice step: Preview POSTs the draft and shows the text; a change clears it", async () => {
	const { calls, cleanup } = await mount(<WizardDialog open onClose={() => {}} />, (call) =>
		call.method === "POST" ? Response.json({ text: "Sure, here is a short explanation." }) : voiceBody(DEFAULT_TUTOR_VOICE, false));
	try {
		await click("voice-examples-many");
		await click("voice-preview");
		const post = calls.find((c) => c.method === "POST");
		assert.ok(post);
		assert.equal(post.url, "/api/tutor-voice/preview");
		assert.deepEqual(post.body, { ...DEFAULT_TUTOR_VOICE, examples: "many" });
		assert.equal(text("voice-preview-text"), "Sure, here is a short explanation.");
		await click("voice-tone-direct");
		assert.equal(document.querySelector('[data-testid="voice-preview-text"]'), null, "stale preview is dropped");
	} finally {
		await cleanup();
	}
});

function deferred() {
	let resolve!: (response: Response) => void;
	const promise = new Promise<Response>((r) => { resolve = r; });
	return { promise, resolve };
}

it("voice step: while a preview is pending the choices are locked, and its answer lands on the draft that was sent", async () => {
	const pending = deferred();
	const { calls, cleanup } = await mount(<WizardDialog open onClose={() => {}} />, (call) =>
		call.method === "POST" ? pending.promise : voiceBody(DEFAULT_TUTOR_VOICE, false));
	try {
		await click("voice-preview");
		assert.equal(text("voice-preview"), "Generating…");
		assert.equal(byId("voice-tone-warm").disabled, true, "radios are locked while busy");
		await click("voice-tone-warm");
		assert.equal(byId("voice-tone-neutral").getAttribute("aria-checked"), "true", "a click during the preview changes nothing");
		assert.equal(calls.filter((c) => c.method === "POST").length, 1);
		await act(async () => { pending.resolve(Response.json({ text: "Late sample." })); await new Promise((resolve) => setTimeout(resolve, 5)); });
		assert.equal(text("voice-preview-text"), "Late sample.");
		assert.equal(byId("voice-tone-warm").disabled, false, "unlocked once settled");
	} finally {
		await cleanup();
	}
});

it("voice step: a pending save locks the choices and says Saved only after the response", async () => {
	const pending = deferred();
	const { cleanup } = await mount(<WizardDialog open onClose={() => {}} />, (call) =>
		call.method === "PUT" ? pending.promise : voiceBody(DEFAULT_TUTOR_VOICE, false));
	try {
		await click("voice-save");
		assert.equal(byId("voice-humor-light").disabled, true);
		assert.equal(document.querySelector('[data-testid="voice-status"]'), null, "no Saved yet");
		await act(async () => { pending.resolve(voiceBody(DEFAULT_TUTOR_VOICE, true)); await new Promise((resolve) => setTimeout(resolve, 5)); });
		assert.equal(text("voice-status"), "Saved");
		assert.equal(byId("voice-humor-light").disabled, false);
	} finally {
		await cleanup();
	}
});

it("voice step: closing the wizard aborts the in-flight preview", async () => {
	const pending = deferred();
	const { calls, cleanup } = await mount(<WizardDialog open onClose={() => {}} />, (call) =>
		call.method === "POST" ? pending.promise : voiceBody(DEFAULT_TUTOR_VOICE, false));
	await click("voice-preview");
	const signal = calls.find((c) => c.method === "POST")?.signal;
	assert.ok(signal);
	assert.equal(signal.aborted, false);
	await cleanup();
	assert.equal(signal.aborted, true);
});

it("voice step: a preview 503 and a failed save show the server's message", async () => {
	const { cleanup } = await mount(<WizardDialog open onClose={() => {}} />, (call) => {
		if (call.method === "POST") return Response.json({ error: "No strong model configured" }, { status: 503 });
		if (call.method === "PUT") return Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
		return voiceBody(DEFAULT_TUTOR_VOICE, false);
	});
	try {
		await click("voice-preview");
		assert.equal(text("voice-preview-error"), "No strong model configured");
		await click("voice-save");
		assert.equal(text("voice-status"), "Restore from sync is in progress");
		assert.equal(byId("voice-save").disabled, false, "still unsaved, retry possible");
	} finally {
		await cleanup();
	}
});

it("voice step: a failed load disables the selectors and says why", async () => {
	const { cleanup } = await mount(<WizardDialog open onClose={() => {}} />, () => new Response("no", { status: 500 }));
	try {
		assert.equal(text("voice-status"), "Load failed: 500");
		assert.equal(byId("voice-tone-warm").disabled, true);
		assert.equal(byId("voice-save").disabled, true);
	} finally {
		await cleanup();
	}
});

it("shell: injected steps navigate Back/Next, the last step offers Done which fires onDone", async () => {
	const steps = [
		{ id: "a", title: "First", Component: () => <p data-testid="body-a">A</p> },
		{ id: "b", title: "Second", Component: () => <p data-testid="body-b">B</p> },
		{ id: "c", title: "Third", Component: () => <p data-testid="body-c">C</p> },
	];
	let done = 0;
	const { cleanup } = await mount(<WizardShell steps={steps} onDone={() => { done += 1; }} />, () => new Response("{}"));
	try {
		assert.equal(text("wizard-step-title"), "First");
		assert.equal(text("wizard-progress"), "Step 1 of 3");
		assert.equal(byId("wizard-back").disabled, true);
		await click("wizard-next");
		assert.equal(text("wizard-step-title"), "Second");
		assert.ok(byId("body-b") && !document.querySelector('[data-testid="body-a"]'), "one step mounted at a time");
		await click("wizard-back");
		assert.equal(text("wizard-step-title"), "First");
		await click("wizard-next");
		await click("wizard-next");
		assert.equal(text("wizard-next"), "Done");
		assert.equal(done, 0);
		await click("wizard-next");
		assert.equal(done, 1);
	} finally {
		await cleanup();
	}
});

it("settings: the Agent section button opens the wizard on the tutor voice step, and close dismisses it", async () => {
	const { calls, cleanup } = await mount(
		<AgentSection agent={undefined} models={undefined} graph={undefined} compaction={undefined}
			isSettingsSaving={() => false} onSectionChange={() => true} onModelsChange={() => {}} onCompactionChange={() => true} />,
		() => voiceBody(DEFAULT_TUTOR_VOICE, false));
	try {
		assert.equal(document.querySelector('[data-testid="wizard-dialog"]'), null, "closed by default");
		assert.equal(calls.length, 0);
		await click("open-wizard");
		assert.ok(byId("wizard-dialog"));
		assert.equal(text("wizard-step-title"), "Tutor voice");
		assert.ok(calls.some((c) => c.method === "GET" && c.url === "/api/tutor-voice"));
		await click("wizard-close");
		assert.equal(document.querySelector('[data-testid="wizard-dialog"]'), null);
	} finally {
		await cleanup();
	}
});
