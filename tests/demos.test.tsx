
/**
 * Demo + visual artifact tests (W6) — deterministic, zero network, no real
 * Chrome:
 *
 *   1. bridge-script injection (buildDemoSrcDoc) + the pure bridge-message
 *      reducer (reduceDemoBridgeState)
 *   2. card rendering (static markup): inline demo, error chip,
 *      failure notes, SVG image documents
 *   3. the demo-builder loop with a FAKE model + FAKE headless (success with
 *      a fix iteration, untested-final verification, never-clean failure,
 *      no-Chrome failure)
 *   4. the visual-maker loop (fake model + fake headless): render-and-look
 *      success, forced look on premature finish, never-writes failure
 *   5. job runners + dispatch (demo part → demo job → steer via a fake
 *      deliver; visual failure path; end-to-end dispatch through
 *      handleChatRequest with the ack protocol)
 *   6. tool registry wiring (server-executed dispatch tools, schemas)
 *
 * Cleanup follows tests/jobs.test.ts idioms (created chat/job files removed
 * in the after() hook; overrides reset in finally blocks).
 */

import React from "react";
(globalThis as Record<string, unknown>).React = React; // tsx classic-JSX shim (see render-cards.test.tsx)

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createCanvas } from "@napi-rs/canvas";
import { Value } from "typebox/value";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type FauxResponseStep, type ToolCall } from "@earendil-works/pi-ai";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { PATHS } from "../config.ts";
import {
	buildFrameSrcDoc as buildDemoSrcDoc,
	INITIAL_FRAME_BRIDGE_STATE as INITIAL_DEMO_BRIDGE_STATE,
	reduceFrameBridgeState,
} from "../components/artifacts/frame-bridge.ts";

const reduceDemoBridgeState = (state: typeof INITIAL_DEMO_BRIDGE_STATE, data: unknown) => reduceFrameBridgeState(state, data, { min: 80, max: 2400 });
import { SubagentSteerCard } from "../components/artifacts/steer-card.tsx";
import { DispatchCard } from "../components/artifacts/dispatch-card.tsx";
import { JobCard } from "../components/artifacts/job-card.tsx";
import { ToolCallCard } from "../components/artifacts/tool-call-card.tsx";
import { JobsContext } from "../components/jobs-context.ts";
import { jobTools, pdfInputSchema, visualInputSchema } from "../src/agent/tools/jobs.ts";
import { MAX_WRITES, runWidgetBuilder } from "../src/agent/subagents/widget-builder.ts";
import { RACE_STEP_MS } from "../src/agent/subagents/widget-request.ts";
import { BUILDER_PROMPT, REVIEWER_PROMPT } from "../src/agent/subagents/widget-prompts.ts";
import { composeWidgetDocument, runnablePrefix, widgetFragment } from "../src/core/widget-kit.ts";
import { headlessOverride, realHeadless, type DemoRunResult, type HeadlessApi } from "../src/agent/subagents/headless.ts";
import { createJobRunner, visualModelOverride } from "../src/agent/subagents/runner.ts";
import { runVisualMaker } from "../src/agent/subagents/visual-maker.ts";
import { buildAbortSteer, buildSubagentSteer, isSubagentFailure, setSteerUiInverted, type SteerMessage } from "../src/core/contracts.ts";
import type { JobRecord } from "../src/core/contracts.ts";
import { chatStore } from "../src/store/chats.ts";
import { jobStore } from "../src/store/jobs.ts";
import { projectView as projectNative } from "../src/core/view.ts";
import type { PiEngine } from "../src/agent/models.ts";

/**
 * A fake deliver seam + a runner wired like the chat-handler's, per test:
 * capture the steer and mimic the pipeline's final status flip so the job
 * record reads exactly as production does after the wake turn completes.
 */
function testRunner() {
	const steers: SteerMessage[] = [];
	const runner = createJobRunner({
		chatStore,
		jobStore,
		deliver: async (steer) => {
			steers.push(steer);
			const jobId = (steer.details as { jobId: string }).jobId;
			const job = jobStore.getJob(jobId);
			if (job && job.status === "running") {
				const failed = job.result ? isSubagentFailure(job.kind, job.result as never) : true;
				jobStore.updateJob(jobId, { status: failed ? "error" : "done", activity: failed ? "failed" : "delivered" });
			}
		},
	});
	return { steers, runner };
}

// The key-presence turn gate (provider-key interlude, 2026-09-25): scripted
// turns pin openrouter per chat — the gate reads env-first truth, so the
// key must be present in the test process like any real setup.
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const JOBS_DIR = path.join(PATHS.data, "jobs");
const createdChats: string[] = [];
const createdJobs: string[] = [];

after(() => {
	for (const id of createdChats) {
		try {
			fs.unlinkSync(path.join(PATHS.chats, `${id}.json`));
		} catch {
			/* already gone */
		}
	}
	for (const id of createdJobs) {
		try {
			fs.unlinkSync(path.join(JOBS_DIR, `${id}.json`));
		} catch {
			/* already gone */
		}
	}
	headlessOverride.current = undefined;
	visualModelOverride.current = undefined;
});

/** A scripted pi engine (faux provider): the response queue replaces the old
 *  doGenerate turn counter — one queued response per model call (tool-call
 *  turn or final text), consumed in order. */
function scriptedModel(turns: Array<{ toolCalls?: Array<{ toolCallId: string; toolName: string; input: unknown }>; text?: string }>): PiEngine {
	const steps: FauxResponseStep[] = turns.map((step) => {
		if (step.toolCalls) {
			return fauxAssistantMessage(
				step.toolCalls.map((c) => fauxToolCall(c.toolName, c.input as ToolCall["arguments"], { id: c.toolCallId })),
				{ stopReason: "toolUse" },
			);
		}
		return fauxAssistantMessage(step.text ?? "");
	});
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

// ─── fake headless ───────────────────────────────────────────────────────────

const CLEAN_RUN: DemoRunResult = { consoleErrors: [], pageErrors: [], failedRequests: [], ok: true };
const BROKEN_RUN: DemoRunResult = {
	consoleErrors: ["Uncaught ReferenceError: foo is not defined"],
	pageErrors: [],
	failedRequests: [],
	ok: false,
};

function fakeHeadless(opts: {
	/** Return BROKEN_RUN for html matching this substring, else CLEAN_RUN. */
	brokenWhenIncludes?: string;
	/** The defects the exercise measures in a document that runs. */
	defects?: (html: string) => string[];
	/** Throw for the first N renderSvg calls (then succeed). */
	renderFailures?: number;
} = {}): HeadlessApi & { demoRuns: string[]; svgRenders: string[] } {
	const api = {
		demoRuns: [] as string[],
		svgRenders: [] as string[],
		available() {
			return true;
		},
		unavailableReason() {
			return null;
		},
		async runDemo(html: string): Promise<DemoRunResult> {
			api.demoRuns.push(html);
			return opts.brokenWhenIncludes && html.includes(opts.brokenWhenIncludes) ? BROKEN_RUN : { ...CLEAN_RUN, probeResult: opts.defects?.(html) };
		},
		async renderSvg(svg: string): Promise<Buffer> {
			api.svgRenders.push(svg);
			if (opts.renderFailures && api.svgRenders.length <= opts.renderFailures) {
				throw new Error("XML parse error");
			}
			// The shared native image processor decodes renders, so a signature
			// alone is no longer a successful fake raster.
			const canvas = createCanvas(1, 1);
			canvas.getContext("2d").fillRect(0, 0, 1, 1);
			return canvas.toBuffer("image/png");
		},
	};
	return api as HeadlessApi & { demoRuns: string[]; svgRenders: string[] };
}

function noChromeHeadless(): HeadlessApi {
	return {
		available: () => false,
		unavailableReason: () => "No Chrome/Chromium found for headless testing. Install Google Chrome or set CHROME_PATH.",
		runDemo: async () => {
			throw new Error("should not run");
		},
		renderSvg: async () => {
			throw new Error("should not render");
		},
		renderPdfPages: async () => {
			throw new Error("should not render");
		},
	};
}

// ─── 1. bridge injection + reducer ───────────────────────────────────────────

describe("demo bridge", () => {
	it("injects the resize + error hooks before </body>", () => {
		const srcDoc = buildDemoSrcDoc("<!doctype html><html><body><canvas id=\"c\"></canvas></body></html>");
		assert.match(srcDoc, /demo-resize/);
		assert.match(srcDoc, /demo-error/);
		assert.match(srcDoc, /ResizeObserver/);
		assert.match(srcDoc, /window\.addEventListener\("error"/);
		// the bridge lands inside the document, and the original content survives
		assert.ok(srcDoc.indexOf("ResizeObserver") < srcDoc.indexOf("</body>"));
		assert.match(srcDoc, /<canvas id="c">/);
	});

	it("appends the bridge when the document has no </body>", () => {
		const srcDoc = buildDemoSrcDoc("<div>fragment demo</div>");
		assert.match(srcDoc, /demo-resize/);
		assert.ok(srcDoc.endsWith("</script>"));
		assert.match(srcDoc, /fragment demo/);
	});

	it("reduceDemoBridgeState handles resize, error, and garbage", () => {
		let state = INITIAL_DEMO_BRIDGE_STATE;
		state = reduceDemoBridgeState(state, { type: "demo-resize", height: 421.7 });
		assert.equal(state.height, 422);
		assert.equal(state.error, null);
		// clamped
		state = reduceDemoBridgeState(state, { type: "demo-resize", height: 99999 });
		assert.equal(state.height, 2400);
		state = reduceDemoBridgeState(state, { type: "demo-resize", height: 5 });
		assert.equal(state.height, 80);
		// invalid payloads ignored
		assert.equal(reduceDemoBridgeState(state, { type: "demo-resize", height: "tall" }).height, 80);
		assert.equal(reduceDemoBridgeState(state, { type: "demo-resize" }).height, 80);
		// errors recorded, with a fallback message
		state = reduceDemoBridgeState(state, { type: "demo-error", message: "x is not defined" });
		assert.equal(state.error, "x is not defined");
		assert.equal(state.height, 80, "error does not clobber height");
		state = reduceDemoBridgeState(state, { type: "demo-error" });
		assert.equal(state.error, "unknown error");
		// unknown types and non-objects ignored
		assert.deepEqual(reduceDemoBridgeState(state, { type: "something-else" }), state);
		assert.deepEqual(reduceDemoBridgeState(state, "demo-resize"), state);
		assert.deepEqual(reduceDemoBridgeState(state, null), state);
	});
});

// ─── 2. card rendering ───────────────────────────────────────────────────────

const DEMO_HTML = "<!doctype html><html><body><h1>oscillator</h1><script>let t=0;</script></body></html>";

describe("dispatch card rendering (the tool-call ack box)", () => {
	const ackPart = { type: "tool-research", state: "output-available", toolCallId: "call-1", input: { question: "q" }, output: "Dispatched (job j1)." };
	const mkJob = (status: string, activity = "web_search: \"plato\""): JobRecord =>
		({ id: "j1", kind: "research", chatId: "c", toolCallId: "call-1", status, activity, createdAt: new Date(Date.now() - 5000).toISOString(), updatedAt: new Date().toISOString() }) as JobRecord;

	it("shows a static unknown status with no job or saved return", () => {
		const html = renderToStaticMarkup(
			<JobsContext.Provider value={[]}>
				<JobCard part={ackPart as never} />
			</JobsContext.Provider>,
		);
		assert.match(html, /Research agent/);
		assert.match(html, /Status unavailable/);
		assert.doesNotMatch(html, /braille-spinner/);
	});
	it("renders nothing for a still-streaming tool input", () => {
		const html = renderToStaticMarkup(
			<JobsContext.Provider value={[]}>
				<JobCard part={{ ...ackPart, state: "input-streaming" } as never} />
			</JobsContext.Provider>,
		);
		assert.equal(html, "");
	});
});

describe("steer card rendering (the delivered artifact)", () => {
	it("renders the demo inline without showing verification notes", () => {
		const steer = buildSubagentSteer(
			{ id: "jd", kind: "demo", toolCallId: "cd" },
			{ title: "Damped oscillator", html: DEMO_HTML, tested: true, notes: "Verification notes for teacher" },
		);
		const html = renderToStaticMarkup(<SubagentSteerCard message={projectNative([steer])[0]!} />);
		assert.match(html, /<iframe[^>]*data-testid="demo-iframe"/);
		assert.match(html, /Interactive demo/);
		assert.match(html, /Damped oscillator/);
		assert.doesNotMatch(html, /demo-preview|Verification notes for teacher|do NOT wait/);
	});

	it("renders the demo failure note with no iframe when the build FAILED", () => {
		const steer = buildSubagentSteer(
			{ id: "jd", kind: "demo", toolCallId: "cd" },
			{ title: "T", html: "", tested: true, notes: "FAILED: never passed verification" },
		);
		const html = renderToStaticMarkup(<SubagentSteerCard message={projectNative([steer])[0] as never} />);
		assert.match(html, /FAILED: never passed verification/);
		assert.ok(!html.includes("<iframe"), "no iframe for a failed build");
	});

	it("renders the abort chip for an aborted job's steer (2026-09 dock semantics; the message type is the marker PART)", () => {
		const steer = buildAbortSteer({ id: "jc", kind: "research", toolCallId: "cc" });
		// Wave B: the steer is a native marker — the card renders its
		// PROJECTION (the same view the transcript renderer hands it).
		const view = projectNative([steer])[0]!;
		assert.equal((steer.details as { aborted: boolean }).aborted, true);
		assert.equal(view.parts.length, 2, "text (teacher-facing) + the data-subagent-aborted marker part");
		const html = renderToStaticMarkup(<SubagentSteerCard message={view as never} />);
		assert.match(html, /job-aborted-badge/);
		assert.match(html, /research/, "the job's kind, lower-cased like the complete-badge idiom");
		assert.match(html, /aborted by the learner/);
		// the teacher-facing protocol text never renders for the learner
		assert.ok(!html.includes("no brief is coming"), "no protocol glue in the chip");
		// the badge renders off the PART, not metadata (the custom-message scheme)
		const noMeta = { ...view, metadata: {} };
		const htmlNoMeta = renderToStaticMarkup(<SubagentSteerCard message={noMeta as never} />);
		assert.match(htmlNoMeta, /job-aborted-badge/, "metadata is pump mechanics, never the render seam");
	});

	it("renders the visual failure note with no svg when the build FAILED", () => {
		const steer = buildSubagentSteer({ id: "jv", kind: "visual", toolCallId: "cv" }, { svg: "", notes: "FAILED: iteration limit" });
		const html = renderToStaticMarkup(<SubagentSteerCard message={projectNative([steer])[0] as never} />);
		assert.match(html, /FAILED: iteration limit/);
		assert.ok(!html.includes("circle") && !html.includes("<svg"), "no svg for a failed build");
	});

});

describe("setSteerUiInverted (the persisted invert switch, 2026-10-07)", () => {
	const demoSteer = buildSubagentSteer(
		{ id: "jx", kind: "demo", toolCallId: "cx" },
		{ title: "T", html: "<p>x</p>", tested: true },
	);
	const other = { id: "other", role: "user" as const, content: "hi", timestamp: 1 };

	it("writes ui.inverted on the target steer and leaves everything else untouched", () => {
		const out = setSteerUiInverted([other, demoSteer], demoSteer.id, true);
		assert.equal(out.length, 2);
		assert.deepEqual(
			(out[1] as { details: { ui?: { inverted?: boolean } } }).details.ui,
			{ inverted: true },
		);
		assert.equal(out[0], other, "untouched messages pass through by identity");
	});

	it("toggles back to false; missing or non-artifact messages are no-ops (same array members)", () => {
		const on = setSteerUiInverted([demoSteer], demoSteer.id, true);
		const off = setSteerUiInverted(on, demoSteer.id, false);
		assert.equal((off[0] as { details: { ui?: { inverted?: boolean } } }).details.ui?.inverted, false);
		const missing = setSteerUiInverted([demoSteer], "nope", true);
		assert.equal(missing[0], demoSteer, "no target → identity");
	});
});

// Generated-figure image boundaries are covered in svg-image.test.tsx.
// There is no longer a partial regex sanitizer in the display path.

// ─── 3. the widget builder ───────────────────────────────────────────────────

const SPEC = { title: "Sine explorer", description: "Plot sin(x); a slider sets the phase." };
const WIDGET = '<svg viewBox="0 0 640 200"><g id="scene"></g></svg>\n<script>const y = "sin(x + p)"; render(() => {});</script>\n<script>on("go", () => {});</script>';
const BROKEN_WIDGET = WIDGET.replace("render(() => {})", "foo()");
const composed = (fragment: string) => composeWidgetDocument(fragment, SPEC);
const edit = (find: string, replacement: string) => `<<<<<<< FIND\n${find}\n=======\n${replacement}\n>>>>>>> END`;

/** An engine that answers the builder and the reviewer separately, whatever order they ask in. */
function widgetEngine(builder: FauxResponseStep[], reviewer: FauxResponseStep[] = []): PiEngine & { prompts: string[] } {
	const prompts: string[] = [];
	const faux = createFauxCore({ tokenSize: { min: 8, max: 8 } });
	const answer: FauxResponseStep = async (context, ...rest) => {
		const prompt = JSON.stringify(context.messages.at(-1));
		const reviewing = JSON.stringify(context).includes("You review interactive teaching widgets");
		if (!reviewing) prompts.push(prompt);
		const step = (reviewing ? reviewer : builder).shift() ?? fauxAssistantMessage("OK");
		return typeof step === "function" ? step(context, ...rest) : step;
	};
	faux.setResponses(Array.from({ length: 12 }, () => answer));
	return { model: faux.getModel(), streamFn: faux.streamSimple, prompts };
}

describe("widget builder (fake model + fake headless)", () => {
	it("keeps one copy when the model writes the widget twice in a reply", () => {
		const copy = `<svg><g id="scene"></g></svg>\n<nav data-steps></nav>\n<script>const s = '<g id="scene">';</script>\n<p id="note">Note</p>\n<script>more()</script>`;
		assert.equal(widgetFragment(`${copy}\n_locator ವಾರ್ತೆ\n<!-- plan -->\n${copy}`), copy);
		for (let end = copy.length; end <= copy.length * 2; end++) {
			assert.equal(runnablePrefix(widgetFragment(`${copy}\n${copy}`.slice(0, end))), copy, "the draft never grows into the second copy");
		}
		assert.equal(widgetFragment(`${copy}\n<p>After the script</p>`), `${copy}\n<p>After the script</p>`);
	});

	it("writes plain text, verifies it and delivers the document over the kit", async () => {
		const headless = fakeHeadless();
		const seen: Array<string | null> = [];
		const engine = widgetEngine([fauxAssistantMessage(`Here it is:\n\`\`\`html\n<!-- y = sin(x + p), 0<p <svg> -->\n${WIDGET}\n\`\`\`\nEnjoy`)]);
		const result = await runWidgetBuilder({ spec: SPEC }, { engine, headless, onPreview: (html) => seen.push(html) });
		assert.deepEqual(result, { ok: true, html: composed(WIDGET) });
		assert.equal(seen.at(-1), composed(WIDGET));
		assert.ok(!seen.includes(null), "a clean build is never withdrawn");
	});

	it("shows a clean prefix as soon as its script closes, before the rest is written", async () => {
		const first = WIDGET.slice(0, WIDGET.indexOf("</script>") + "</script>".length);
		const seen: Array<string | null> = [];
		const faux = createFauxCore({ tokenSize: { min: 4, max: 4 }, tokensPerSecond: 200 });
		faux.setResponses([fauxAssistantMessage(WIDGET), fauxAssistantMessage("OK")]);
		await runWidgetBuilder({ spec: SPEC }, {
			engine: { model: faux.getModel(), streamFn: faux.streamSimple },
			headless: fakeHeadless(),
			onPreview: (html) => seen.push(html),
		});
		assert.equal(seen[0], composed(first));
		assert.equal(seen.at(-1), composed(WIDGET));
	});

	it("delivers the reviewer's correction once it has been verified", async () => {
		const headless = fakeHeadless();
		const engine = widgetEngine([fauxAssistantMessage(WIDGET)], [fauxAssistantMessage(edit("sin(x + p)", "sin(x - p)"))]);
		const result = await runWidgetBuilder({ spec: SPEC }, { engine, headless });
		const corrected = composed(WIDGET.replace("x + p", "x - p"));
		assert.deepEqual(result, { ok: true, html: corrected, notes: "reviewed" });
		assert.equal(headless.demoRuns.at(-1), corrected);
	});

	it("keeps the verified widget when the correction breaks it, does not match or never comes", async () => {
		const answers: FauxResponseStep[] = [
			fauxAssistantMessage(edit("render(() => {})", "foo()")),
			fauxAssistantMessage(edit("not in the widget", "x")),
			fauxAssistantMessage("", { stopReason: "error", errorMessage: "overloaded" }),
		];
		for (const reviewer of answers) {
			const result = await runWidgetBuilder({ spec: SPEC }, {
				engine: widgetEngine([fauxAssistantMessage(WIDGET)], [reviewer]),
				headless: fakeHeadless({ brokenWhenIncludes: "foo()" }),
			});
			assert.deepEqual(result, { ok: true, html: composed(WIDGET) });
		}
	});

	it("mends measured defects together with the review, in one replacement", async () => {
		const seen: Array<string | null> = [];
		const engine = widgetEngine(
			[fauxAssistantMessage(WIDGET), fauxAssistantMessage(edit("render(() => {})", "render(() => { tidy })"))],
			[fauxAssistantMessage(edit("sin(x + p)", "sin(x - p)"))],
		);
		const result = await runWidgetBuilder({ spec: SPEC }, {
			engine,
			headless: fakeHeadless({ defects: (html) => html.includes("tidy }") ? [] : ['at load: the text "8" is nearly invisible'] }),
			onPreview: (html) => seen.push(html),
		});
		const both = composed(WIDGET.replace("x + p", "x - p").replace("render(() => {})", "render(() => { tidy })"));
		assert.deepEqual(result, { ok: true, html: both, notes: "reviewed, mended" });
		assert.match(engine.prompts[1]!, /nearly invisible/);
		assert.ok(!seen.includes(null), "a defect never withdraws the widget");
	});

	it("keeps the widget when mending breaks it, trades one defect for another or fails", async () => {
		const answers: Array<[FauxResponseStep, string[]]> = [
			[fauxAssistantMessage(edit("render(() => {})", "foo()")), []],
			[fauxAssistantMessage(edit("render(() => {})", "render(() => { other })")), ['at load: the text "9" is cut off']],
			[fauxAssistantMessage("", { stopReason: "error", errorMessage: "overloaded" }), []],
		];
		for (const [answer, after] of answers) {
			const result = await runWidgetBuilder({ spec: SPEC }, {
				engine: widgetEngine([fauxAssistantMessage(WIDGET), answer]),
				headless: fakeHeadless({
					brokenWhenIncludes: "foo()",
					defects: (html) => html === composed(WIDGET) ? ['at load: the text "7" is hidden', 'at load: the text "8" is hidden'] : after,
				}),
			});
			assert.deepEqual(result, { ok: true, html: composed(WIDGET) });
		}
	});

	it("withdraws a faulty widget and repairs it with an edit", async () => {
		const seen: Array<string | null> = [];
		const engine = widgetEngine([fauxAssistantMessage(BROKEN_WIDGET), fauxAssistantMessage(edit("foo()", "render(() => {})"))]);
		const result = await runWidgetBuilder({ spec: SPEC }, {
			engine,
			headless: fakeHeadless({ brokenWhenIncludes: "foo()" }),
			onPreview: (html) => seen.push(html),
		});
		assert.deepEqual(result, { ok: true, html: composed(WIDGET) });
		assert.ok(seen.includes(null));
		assert.match(engine.prompts[1]!, /foo is not defined/, "the fault goes back to the builder");
	});

	it("fails after MAX_WRITES faulty documents, naming the fault", async () => {
		const engine = widgetEngine(Array.from({ length: MAX_WRITES }, () => fauxAssistantMessage(BROKEN_WIDGET)));
		const result = await runWidgetBuilder({ spec: SPEC }, { engine, headless: fakeHeadless({ brokenWhenIncludes: "foo()" }) });
		assert.equal(result.ok, false);
		if (!result.ok) assert.match(result.error, /after 3 attempts: Uncaught ReferenceError: foo is not defined/);
		assert.equal(engine.prompts.length, MAX_WRITES);
	});

	it("lets a second request overtake one that does not start writing", async (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		let firstAsked: () => void = () => {};
		const asked = new Promise<void>((resolve) => { firstAsked = resolve; });
		const engine = widgetEngine([
			async () => { firstAsked(); return new Promise(() => {}); },
			fauxAssistantMessage(WIDGET),
		]);
		const building = runWidgetBuilder({ spec: SPEC }, { engine, headless: fakeHeadless() });
		await asked;
		t.mock.timers.tick(RACE_STEP_MS);
		assert.deepEqual(await building, { ok: true, html: composed(WIDGET) });
		assert.equal(engine.prompts.length, 2);
	});

	it("repair mode edits the learner's widget with its runtime error", async () => {
		const engine = widgetEngine([fauxAssistantMessage(edit("foo()", "render(() => {})"))]);
		const result = await runWidgetBuilder(
			{ spec: SPEC, repair: { previousHtml: composed(BROKEN_WIDGET), error: "TypeError: late" } },
			{ engine, headless: fakeHeadless({ brokenWhenIncludes: "foo()" }) },
		);
		assert.deepEqual(result, { ok: true, html: composed(WIDGET) });
		assert.match(engine.prompts[0]!, /TypeError: late/);
	});

	it("repair mode rewrites a widget stored before the kit", async () => {
		const engine = widgetEngine([fauxAssistantMessage(WIDGET)]);
		const result = await runWidgetBuilder({ spec: SPEC, repair: { previousHtml: "<!doctype html><p>old</p>", error: "late" } }, { engine, headless: fakeHeadless() });
		assert.deepEqual(result, { ok: true, html: composed(WIDGET) });
	});

	it("fails honestly without a browser, and when the model writes no widget", async () => {
		const offline = await runWidgetBuilder({ spec: SPEC }, { engine: widgetEngine([]), headless: noChromeHeadless() });
		assert.equal(offline.ok, false);
		if (!offline.ok) assert.match(offline.error, /No Chrome/);
		const refused = await runWidgetBuilder({ spec: SPEC }, { engine: widgetEngine([fauxAssistantMessage("I cannot do that.")]), headless: fakeHeadless() });
		assert.equal(refused.ok, false);
		if (!refused.ok) assert.match(refused.error, /^the builder never wrote a widget/);
	});

	it("uses low thinking on first fresh write and review, and engine default on retry, repair, and mend", async () => {
		const seenLevels: Array<{ role: "builder" | "reviewer"; reasoning: unknown }> = [];
		const faux = createFauxCore({ tokenSize: { min: 8, max: 8 } });
		const builderReplies = [
			fauxAssistantMessage(BROKEN_WIDGET),
			fauxAssistantMessage(edit("foo()", "render(() => {})")),
			fauxAssistantMessage(edit("render(() => {})", "render(() => { tidy })")),
		];
		const reviewerReplies = [fauxAssistantMessage("OK")];
		faux.setResponses(Array.from({ length: 8 }, () => async (context, options) => {
			const reviewing = JSON.stringify(context).includes("You review interactive teaching widgets");
			seenLevels.push({ role: reviewing ? "reviewer" : "builder", reasoning: options?.reasoning });
			return (reviewing ? reviewerReplies : builderReplies).shift() ?? fauxAssistantMessage("OK");
		}));
		const model = { ...faux.getModel(), reasoning: true };
		const engine: PiEngine = { model, streamFn: faux.streamSimple, level: "high" };
		const result = await runWidgetBuilder({ spec: SPEC }, {
			engine,
			headless: fakeHeadless({
				brokenWhenIncludes: "foo()",
				defects: (html) => html.includes("tidy }") ? [] : ['at load: the text "8" is nearly invisible'],
			}),
		});
		assert.equal(result.ok, true);
		const builderCalls = seenLevels.filter((c) => c.role === "builder").map((c) => c.reasoning);
		const reviewerCalls = seenLevels.filter((c) => c.role === "reviewer").map((c) => c.reasoning);
		assert.deepEqual(builderCalls, ["low", "high", "high"], "first write uses low; retry and mend use engine default");
		assert.ok(reviewerCalls.length >= 1 && reviewerCalls.every((level) => level === "low"), "review uses low thinking");

		const repairLevels: unknown[] = [];
		const repairFaux = createFauxCore({ tokenSize: { min: 8, max: 8 } });
		const repairSteps = [fauxAssistantMessage(edit("foo()", "render(() => {})"))];
		repairFaux.setResponses(Array.from({ length: 4 }, () => async (context, options) => {
			const reviewing = JSON.stringify(context).includes("You review interactive teaching widgets");
			if (!reviewing) repairLevels.push(options?.reasoning);
			return (reviewing ? [fauxAssistantMessage("OK")] : repairSteps).shift() ?? fauxAssistantMessage("OK");
		}));
		const repairEngine: PiEngine = { model: { ...repairFaux.getModel(), reasoning: true }, streamFn: repairFaux.streamSimple, level: "high" };
		const repaired = await runWidgetBuilder(
			{ spec: SPEC, repair: { previousHtml: composed(BROKEN_WIDGET), error: "TypeError: late" } },
			{ engine: repairEngine, headless: fakeHeadless({ brokenWhenIncludes: "foo()" }) },
		);
		assert.equal(repaired.ok, true);
		assert.deepEqual(repairLevels, ["high"], "repair mode keeps engine default thinking");
	});

	it("starts review concurrently with verify and aborts it if verify fails", async () => {
		let reviewStarted!: () => void;
		const started = new Promise<void>((resolve) => { reviewStarted = resolve; });
		let reviewAborted = false;
		const faux = createFauxCore({ tokenSize: { min: 8, max: 8 } });
		const steps = [fauxAssistantMessage(BROKEN_WIDGET)];
		faux.setResponses(Array.from({ length: 6 }, () => async (context, options) => {
			const reviewing = JSON.stringify(context).includes("You review interactive teaching widgets");
			if (!reviewing) return steps.shift() ?? fauxAssistantMessage(BROKEN_WIDGET);
			reviewStarted();
			return new Promise((_resolve, reject) => {
				options?.signal?.addEventListener("abort", () => {
					reviewAborted = true;
					reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
				}, { once: true });
			});
		}));
		let releaseVerify!: () => void;
		const verifyGate = new Promise<void>((resolve) => { releaseVerify = resolve; });
		let settlePassed: number | undefined;
		const headless: HeadlessApi = {
			...fakeHeadless(),
			async runDemo(_html, opts) {
				settlePassed = opts?.settleMs;
				await started;
				releaseVerify();
				await verifyGate;
				return BROKEN_RUN;
			},
		};
		const result = await runWidgetBuilder({ spec: SPEC }, { engine: { model: faux.getModel(), streamFn: faux.streamSimple }, headless });
		assert.equal(result.ok, false);
		assert.equal(reviewAborted, true, "review aborted when verify fails");
		assert.equal(settlePassed, 0, "verify skips extra settleMs when using EXERCISE probe");
	});

	it("does not block delivery on a slow draft preview and cancels stale previews", async () => {
		const seen: Array<string | null> = [];
		let releaseDraft!: () => void;
		let draftCalls = 0;
		const headless: HeadlessApi = {
			...fakeHeadless(),
			async runDemo(html, opts) {
				if (!opts?.probe) {
					draftCalls++;
					await new Promise<void>((resolve) => { releaseDraft = resolve; });
					return CLEAN_RUN;
				}
				opts.onLoaded?.();
				return CLEAN_RUN;
			},
		};
		const faux = createFauxCore({ tokenSize: { min: 4, max: 4 }, tokensPerSecond: 500 });
		faux.setResponses([fauxAssistantMessage(WIDGET), fauxAssistantMessage("OK")]);
		const result = await runWidgetBuilder({ spec: SPEC }, {
			engine: { model: faux.getModel(), streamFn: faux.streamSimple },
			headless,
			onPreview: (html) => seen.push(html),
		});
		assert.deepEqual(result, { ok: true, html: composed(WIDGET) });
		assert.equal(draftCalls >= 1, true, "draft preview started while streaming");
		releaseDraft();
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.deepEqual(seen, [composed(WIDGET)], "late draft preview never overwrites the delivered widget");
	});

	it("shares the static contract prefix between builder and reviewer prompts and tunes racing", () => {
		assert.equal(RACE_STEP_MS, 7_000);
		assert.ok(BUILDER_PROMPT.startsWith("Markup the runtime wires for you"));
		assert.ok(REVIEWER_PROMPT.startsWith("Markup the runtime wires for you"));
		const contractEnd = BUILDER_PROMPT.indexOf("onRestoreAnswer(fn)");
		assert.ok(contractEnd > 0);
		assert.equal(BUILDER_PROMPT.slice(0, contractEnd), REVIEWER_PROMPT.slice(0, contractEnd));
		assert.match(BUILDER_PROMPT, /at most 5 short lines \(omit for simple steppers or tables\)/);
	});
});

// ─── 4. the visual-maker loop ────────────────────────────────────────────────

const SVG_1 = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><line x1="10" y1="50" x2="290" y2="50"/></svg>';

describe("visual maker (fake model + fake headless)", () => {
	it("continues past eight turns and still makes the model inspect its final SVG", async () => {
		const headless = fakeHeadless();
		const engine = scriptedModel([
			...Array.from({ length: 9 }, (_, index) => ({ toolCalls: [{ toolCallId: `write_${index}`, toolName: "write_svg", input: { svg: SVG_1 } }] })),
			{ text: "Not inspected yet." },
			{ text: "Inspected the final SVG." },
		]);
		let calls = 0;
		const result = await runVisualMaker({ brief: "b" }, { engine, headless, onUsage: () => calls++ });
		assert.equal(calls, 11);
		assert.equal(result.svg, SVG_1);
		assert.equal(result.notes, "Inspected the final SVG.");
		assert.equal(headless.svgRenders.length, 1);
	});

	it("native rendering repairs do not rewrite the figure delivered by the model loop", async () => {
		const svg = '<svg width="80" height="40"><rect width="80" height="40" fill="red"/><text x="2" y="20">A&nbsp;B</text></svg>';
		const model = scriptedModel([
			{ toolCalls: [{ toolCallId: "w1", toolName: "write_svg", input: { svg } }] },
			{ toolCalls: [{ toolCallId: "r1", toolName: "render_svg", input: {} }] },
			{ text: "Looked at the native render." },
		]);
		const result = await runVisualMaker({ brief: "b" }, { engine: model, headless: { ...fakeHeadless(), renderSvg: realHeadless.renderSvg } });
		assert.equal(result.svg, svg, "saved/download source remains the original, not the render-only repaired source");
		assert.equal(result.notes, "Looked at the native render.");
	});

	it("refuses an unverified final SVG when its final render throws", async () => {
		const headless = fakeHeadless({ renderFailures: 1 });
		const model = scriptedModel([
			{ toolCalls: [{ toolCallId: "w1", toolName: "write_svg", input: { svg: SVG_1 } }] },
			{ text: "Done without looking." },
		]);
		const result = await runVisualMaker({ brief: "b" }, { engine: model, headless });
		assert.equal(result.svg, "");
		assert.match(result.notes ?? "", /^FAILED: rendering the final SVG failed — XML parse error/);
		assert.equal(headless.svgRenders.length, 1);
	});

	it("write → render → look → finish delivers the svg with notes", async () => {
		const headless = fakeHeadless();
		const model = scriptedModel([
			{ toolCalls: [{ toolCallId: "w1", toolName: "write_svg", input: { svg: SVG_1 } }] },
			{ toolCalls: [{ toolCallId: "r1", toolName: "render_svg", input: {} }] },
			{ text: "A number line from -3 to 3 with the root marked at 0." },
		]);
		const activities: string[] = [];
		const result = await runVisualMaker({ brief: "Number line, root at 0." }, { engine: model, headless, onActivity: (l) => activities.push(l) });

		assert.equal(result.svg, SVG_1);
		assert.equal(result.notes, "A number line from -3 to 3 with the root marked at 0.");
		assert.equal(headless.svgRenders.length, 1);
		assert.ok(activities.some((a) => a.startsWith("render_svg")), "render activity recorded");
	});

	it("forces a look when the model finishes without rendering the final svg", async () => {
		const headless = fakeHeadless();
		const model = scriptedModel([
			{ toolCalls: [{ toolCallId: "w1", toolName: "write_svg", input: { svg: SVG_1 } }] },
			{ text: "Done." }, // premature finish — no render yet
			{ text: "Looked at it — correct." }, // after the forced look
		]);
		const result = await runVisualMaker({ brief: "b" }, { engine: model, headless });
		assert.equal(result.svg, SVG_1, "delivered after the forced look");
		assert.equal(result.notes, "Looked at it — correct.");
		assert.equal(headless.svgRenders.length, 1, "the gate rendered the svg once itself");
	});

	it("edit_svg: exact-match single replacement, with fuzzy context on a miss", async () => {
		const headless = fakeHeadless();
		const model = scriptedModel([
			{ toolCalls: [{ toolCallId: "w1", toolName: "write_svg", input: { svg: SVG_1 } }] },
			{ toolCalls: [{ toolCallId: "r1", toolName: "render_svg", input: {} }] },
			// A miss: old_text not in the document (error fed back, nothing changed)
			{ toolCalls: [{ toolCallId: "e1", toolName: "edit_svg", input: { old_text: "NOT-PRESENT", new_text: "x" } }] },
			// A hit: exactly one occurrence — applied
			{ toolCalls: [{ toolCallId: "e2", toolName: "edit_svg", input: { old_text: '<line x1="10"', new_text: '<line x1="20"' } }] },
			{ toolCalls: [{ toolCallId: "r2", toolName: "render_svg", input: {} }] },
			{ text: "Moved the start of the line." },
		]);
		const result = await runVisualMaker({ brief: "b" }, { engine: model, headless });

		assert.equal(result.svg, SVG_1.replace('<line x1="10"', '<line x1="20"'), "the edit was applied to the delivered svg");
		assert.equal(result.notes, "Moved the start of the line.");
		assert.equal(headless.svgRenders.length, 2, "re-rendered after the edit (the look gate saw the change)");
	});

	it("edit_svg before write_svg errors and never edits nothing into a deliverable", async () => {
		const headless = fakeHeadless();
		const model = scriptedModel([
			// Nothing written yet — the edit must error, not crash the loop
			{ toolCalls: [{ toolCallId: "e0", toolName: "edit_svg", input: { old_text: "svg", new_text: "x" } }] },
			{ text: "Cannot proceed." },
		]);
		const result = await runVisualMaker({ brief: "b" }, { engine: model, headless });
		assert.equal(result.svg, "", "the failed edit produced no deliverable");
		assert.match(result.notes ?? "", /never wrote an SVG/);
	});

	it("feeds render errors back to the model instead of crashing", async () => {
		const headless = fakeHeadless({ renderFailures: 1 });
		const model = scriptedModel([
			{ toolCalls: [{ toolCallId: "w1", toolName: "write_svg", input: { svg: "<svg>broken" } }] },
			{ toolCalls: [{ toolCallId: "r1", toolName: "render_svg", input: {} }] },
			{ toolCalls: [{ toolCallId: "w2", toolName: "write_svg", input: { svg: SVG_1 } }] },
			{ toolCalls: [{ toolCallId: "r2", toolName: "render_svg", input: {} }] },
			{ text: "Fixed and verified." },
		]);
		const result = await runVisualMaker({ brief: "b" }, { engine: model, headless });
		assert.equal(result.svg, SVG_1);
		assert.equal(result.notes, "Fixed and verified.");
	});

	it("fails when the model never writes an svg", async () => {
		const model = scriptedModel([{ text: "This idea is purely relational — belongs in mermaid." }]);
		const result = await runVisualMaker({ brief: "b" }, { engine: model, headless: fakeHeadless() });
		assert.equal(result.svg, "");
		assert.match(result.notes ?? "", /^FAILED: the maker never wrote an SVG/);
	});

});

// ─── 5. job runners + dispatch ───────────────────────────────────────────────

const DEMO_INPUT = { title: "Compound interest", brief: "Slider for rate, curve of growth over 30 years." };

/** A learner message and the job tool call it led to, as the agent saves them:
 *  the runner's transcript scan reads this native history through the projection. */
function saveDispatchedCall(chatId: string, asked: string, call: { id: string; name: string; arguments: object }) {
	chatStore.saveMessages(chatId, [
		{ id: "u1", role: "user", content: asked, timestamp: 1 } as never,
		{
			id: "a1",
			role: "assistant",
			content: [{ type: "toolCall", ...call }],
			api: "openai-completions",
			provider: "openrouter",
			model: "test",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			stopReason: "stop",
			timestamp: 1,
		} as never,
		{
			id: "r1",
			role: "toolResult",
			toolCallId: call.id,
			toolName: call.name,
			content: [{ type: "text", text: "Dispatched." }],
			details: "Dispatched.",
			isError: false,
			timestamp: 1,
		} as never,
	]);
}

describe("job runners", () => {
	it("a retired demo job recovered mid-run settles as a failure without running", async () => {
		const chat = chatStore.createChat("Test: retired demo job");
		createdChats.push(chat.id);
		saveDispatchedCall(chat.id, "show me compounding", { id: "call-d1", name: "demo", arguments: DEMO_INPUT });

		const job = jobStore.createJob({ kind: "demo", chatId: chat.id, toolCallId: "call-d1" });
		createdJobs.push(job.id);

		const { steers, runner } = testRunner();
		await runner.runJob(job.id);

		const done = jobStore.getJob(job.id)!;
		assert.equal(done.status, "error");
		assert.match(done.error ?? "", /replaced by inline widgets/);
		assert.equal(steers.length, 1, "exactly one steer — the waiting lesson learns the outcome");
		const data = steers[0]!.details as { kind: string; result: { title: string; html: string } };
		assert.equal(data.kind, "demo");
		assert.equal(data.result.title, "Compound interest");
		assert.equal(data.result.html, "");

		// The old tool part still projects, so legacy chats keep rendering.
		const saved = projectNative(chatStore.getChat(chat.id)!.messages);
		const part = saved[1]!.parts.find((p) => p.type === "tool-demo");
		assert.ok(part && part.type === "tool-demo", "demo tool part persisted");
	});

	it("runJob still steers on visual failure and the job lands error", async () => {
		const chat = chatStore.createChat("Test: visual runner failure");
		createdChats.push(chat.id);
		saveDispatchedCall(chat.id, "draw it", { id: "call-v1", name: "visual", arguments: { brief: "b" } });

		const job = jobStore.createJob({ kind: "visual", chatId: chat.id, toolCallId: "call-v1" });
		createdJobs.push(job.id);

		visualModelOverride.current = scriptedModel([{ text: "cannot" }]);
		const { steers, runner } = testRunner();
		try {
			await runner.runJob(job.id);
		} finally {
			visualModelOverride.current = undefined;
		}

		const errored = jobStore.getJob(job.id)!;
		assert.equal(errored.status, "error");
		assert.match(errored.error ?? "", /never wrote an SVG/);

		assert.ok(steers[0], "failure still delivers a steer — the teacher learns the outcome");
		const result = (steers[0]!.details as { result: unknown }).result as { svg: string; notes?: string };
		assert.equal(result.svg, "");
		assert.match(result.notes ?? "", /^FAILED:/);
	});

});

// ─── 6. registry wiring ──────────────────────────────────────────────────────

describe("tool + renderer registry wiring", () => {
	it("the job tools are SERVER-EXECUTED dispatch tools with the contract schemas; demo is gone", async () => {
		const { runner } = testRunner();
		const tools = jobTools({ chatId: "chat_registry", jobStore, spawn: (job) => void runner.runJob(job.id) });
		assert.deepEqual(Object.keys(tools).sort(), ["pdf", "research", "visual"]);
		for (const name of ["visual", "research", "pdf"] as const) {
			assert.equal(typeof (tools[name] as { execute?: unknown }).execute, "function", `${name} executes server-side — fire-and-forget ack per THE ASYNC PROTOCOL`);
		}
		assert.equal(Value.Check(visualInputSchema, { brief: "b", image: "a.png" }), true);
		assert.equal(Value.Check(visualInputSchema, { brief: "b", pdf: { path: "a.pdf", page: 1 } }), true);
		await assert.rejects(tools.visual!.execute!("neither", { brief: "b" }), /Pass image or pdf\./, "visual only annotates: image or pdf is required");
		assert.equal(Value.Check(visualInputSchema, { image: "a.png" }), false, "visual requires a brief");
		assert.equal(Value.Check(pdfInputSchema, { path: "/tmp/doc.pdf", question: "q" }), true);
		assert.equal(Value.Check(pdfInputSchema, { question: "q" }), false, "pdf requires a path");
		assert.equal(Value.Check(pdfInputSchema, { path: "/tmp/doc.pdf" }), false, "pdf requires a question");
	});

	it("the tool-call card: the prober's graph tools — collapsed headline + their compact row output", () => {
		// list_propositions: the session id is the call's subject
		const propPart = {
			type: "tool-list_propositions",
			state: "output-available",
			toolCallId: "g1",
			input: { session: "chat_mtiudjao_776beada" },
			output: "2 proposition(s) born in this session:\n- Kepler's laws — solid (as of 2026-09-20)\n- Tidal locking — shaky (as of 2026-09-21)",
		};
		const html = renderToStaticMarkup(<ToolCallCard part={propPart as never} />);
		assert.match(html, /list_propositions/);
		assert.match(html, /chat_mtiudjao_776beada/); // the collapsed headline
		assert.match(html, /Kepler&#x27;s laws/); // the row output, verbatim (apostrophe HTML-escaped)
		assert.ok(html.includes("<details"), "collapsed by default");

		// list_sessions: no headline arg (empty input) — the tool name alone,
		// exactly the ls-with-no-path discipline
		const sessPart = {
			type: "tool-list_sessions",
			state: "output-available",
			toolCallId: "g2",
			input: {},
			output: "3 session(s) in the knowledge graph, most recent first:\n1. Orbital mechanics (chat, 8 propositions, born 2026-09-18)",
		};
		const html2 = renderToStaticMarkup(<ToolCallCard part={sessPart as never} />);
		assert.match(html2, /list_sessions/);
		assert.match(html2, /Orbital mechanics/);
		const headline = html2.split("<summary")[1]?.split("</summary>")[0] ?? "";
		assert.doesNotMatch(headline, /Orbital/, "the collapsed line shows the tool name only — no noise");
	});
});
