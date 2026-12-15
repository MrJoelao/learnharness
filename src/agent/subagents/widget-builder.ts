import { Type } from "typebox";

import type { Usage } from "@earendil-works/pi-ai";
import { serverExecute } from "../tool-execute.ts";
import type { PiEngine } from "../models.ts";
import { runSubagent } from "./pi-run.ts";
import { MAX_WIDGET_HTML_BYTES, utf8Bytes, type WidgetSpec } from "../../core/widgets.ts";
import { getHeadless, type DemoRunResult, type HeadlessApi } from "./headless.ts";
import { healToolRecord } from "../tools/heal.ts";
import type { AnyAgentTool } from "../tool-execute.ts";

/**
 * The widget-builder sub-agent (vision §2.5 "sub-agents verify; they never
 * one-shot"): given a WidgetSpec it writes one self-contained HTML document,
 * tests it headlessly, and fixes what the run reports — at most
 * MAX_WRITES documents per build (generate + 2 fix rounds, plan D4).
 *
 * Repair mode (plan D8): a runtime error reported by the learner's iframe
 * comes back here with the previous HTML, never to the teacher.
 *
 * Seams: the engine (tests script a faux engine) and the headless API (tests
 * fake it; production uses the app's Chromium browser service, system Chrome
 * as fallback). No headless browser → the build fails with that reason:
 * verification is mandatory.
 *
 * Runtime contract: the document runs in a sandbox="allow-scripts" iframe
 * (opaque origin). The host injects the theme tokens (CSS variables below)
 * and the demo bridge (components/artifacts/demo-card.tsx: posts
 * demo-resize / demo-error to the parent); the document never does either.
 */

export interface WidgetBuilderInput {
	spec: WidgetSpec;
	/** Repair mode: the HTML that failed at runtime and its error. */
	repair?: { previousHtml: string; error: string };
}

export type WidgetBuildResult = { ok: true; html: string; notes?: string } | { ok: false; error: string };

export interface WidgetBuilderOptions {
	/** Test seam: scripted engine; production uses the widgetBuilder role. */
	engine?: PiEngine;
	headless?: HeadlessApi;
	/** Live activity-line callback (updates the job record). */
	onActivity?: (line: string) => void;
	/** Show a clean initial load during verification, or withdraw it on failure. */
	onPreview?: (html: string | null) => void;
	/** Kills the run mid-model-call (2026-09 real-kill abort semantics). */
	abortSignal?: AbortSignal;
	/** Money channel: one call per agent step. */
	onUsage?: (usage: Usage) => void;
	/** Debug: raw provider-event recording key (LH_PROVIDER_EVENTS=1). */
	chatId?: string;
}

/** Generate + 2 fix rounds (plan D4). */
export const MAX_WRITES = 3;
/** Safety net for a model that loops on tool errors without writing. */
const MAX_TURNS = 12;

const INSTRUCTIONS = `You are a widget builder — a specialist sub-agent inside a learning application. You receive
a JSON spec for ONE interactive teaching widget and deliver a single self-contained HTML document that runs
it inline in the lesson. You never see the lesson; the spec is everything you know.

HARD RULE — visual only. The widget shows; the teacher explains in the chat. Allowed text: node/axis/value
labels, a legend, short status badges (a few words), a step counter ("3/6"), control labels, very short step
titles (at most ~6 words), short hover tooltips with data values. FORBIDDEN: sentences, paragraphs,
explanation panels, narrative captions, "action applied" / "why" boxes, any prose describing the state.
Show state through colour, highlight, motion and arrows instead.

HARD RULE — integrated, not a card. The widget sits directly in the chat. NO title or heading inside it (the
spec title is never rendered; a step label is the only title allowed, tiny). NO card or panel chrome: no
outer container with its own background colour, border, border-radius, shadow or padded box; no nested
cards or panels for controls or the legend. The root background is transparent — the drawing sits on the
chat background. Controls and legend are plain, minimal inline rows.

HARD RULE — no inner scroll. The host grows the iframe to the document's natural height, so content must
flow with natural height. FORBIDDEN: vh/vw-based heights, height:100% (or min-height:100vh) on html/body
chains, fixed large heights, overflow:auto|scroll containers, position:fixed layouts. For wide content scale
down (SVG viewBox + width:100%) rather than scroll.

Runtime contract (sandboxed iframe, sandbox="allow-scripts", opaque origin):
- One complete HTML5 document. ALL CSS and JS inline. NO external resources of any kind: no CDN scripts,
  fonts, images or fetches — the widget must work offline. Draw with SVG + CSS transitions, or Canvas 2D.
- NO localStorage, sessionStorage, document.cookie, alert/confirm/prompt — the sandbox blocks them.
- Do not post messages to the parent: the host injects its own script that reports the height and errors.

Structure:
- If the spec has steps, use the snapshot pattern: a STEPS array (one entry per spec step, holding the
  complete state to draw), a currentStep index, and render(i) that draws STEPS[i] from scratch.
  Prev / next / play-pause / reset only change the index and call render. Clamp the index at both ends.
  Playing uses one interval; clear it on pause, on reset and when the last step is reached.
- Show each step's short title and a step counter (e.g. "3/6") next to the drawing; nothing more textual.
- Every control and interaction named in the spec must exist and do what it says. Label every control;
  sliders and inputs show their current value. A learner must be able to operate it unguided.
- Smooth transitions between states (CSS transitions or requestAnimationFrame), never jarring jumps.
- Responsive: width:100%, no horizontal scroll; the page takes its natural height (see the HARD RULES). Canvas sizes itself from its container width (and devicePixelRatio).
- Accessible: every icon-only control has an aria-label; every control works from the keyboard (native
  button/input elements, or tabindex plus key handlers), with a visible focus state.
- Honour @media (prefers-reduced-motion: reduce): disable or shorten transitions and animations, and do not
  autoplay (also check window.matchMedia in script-driven animation).
- The document is at most ${MAX_WIDGET_HTML_BYTES / 1024} KB.
- Zero runtime errors. Handle edge cases (empty data, divide by zero, extreme slider values, rapid clicks).

Theme — the host defines these CSS variables from the app theme (light or dark). Use ONLY them for colour
and font, each with a dark fallback, e.g. color: var(--text, #e6e6e6):
  --bg (#16161a) --surface (#1f1f24) --text (#e6e6e6) --text-muted (#9a9aa5) --accent (#7aa2f7)
  --border (a CSS colour, e.g. #33333b) --success (#4ec9a0) --error (#f07178) --warning (#e5c07b)
  --font-sans (system-ui, sans-serif) --font-mono (ui-monospace, monospace)
- The page background is transparent or var(--bg). No hard-coded colours, no filter:invert or other
  colour-inversion tricks. Text must stay legible on --bg and --surface in both light and dark themes.
- In Canvas, read the variables with getComputedStyle(document.documentElement).getPropertyValue(...)
  and fall back to the same defaults when empty. Re-read theme variables when the host theme changes so
  canvas drawings stay legible in the current light or dark scheme.

THE HOUSE RULE — submit and verify with submit_widget. Pass the complete document and a probe if you
can check key behavior in the page, for example by clicking a control and checking the resulting value.
A probe that returns false or throws fails verification. If the check reports problems, submit a corrected
document. You have at most ${MAX_WRITES} submissions. A passing revision ends the build automatically.`;

async function testDocument(
	headless: HeadlessApi,
	revision: WidgetRevision,
	opts: Pick<WidgetBuilderOptions, "onPreview" | "abortSignal">,
): Promise<DemoRunResult> {
	const { html, probe } = revision;
	const bytes = utf8Bytes(html);
	if (bytes <= MAX_WIDGET_HTML_BYTES) {
		opts.abortSignal?.throwIfAborted();
		const result = await headless.runDemo(html, {
			widget: true,
			...(probe ? { probe } : {}),
			...(opts.onPreview ? {
				onLoaded: () => { if (!opts.abortSignal?.aborted) opts.onPreview?.(html); },
				onLoadInvalidated: () => opts.onPreview?.(null),
			} : {}),
		});
		return result.ok && revision.assertProbe && result.probeResult === false
			? { ...result, ok: false, pageErrors: ["the probe returned false"] }
			: result;
	}
	const error = `document is ${Math.ceil(bytes / 1024)} KB; the limit is ${MAX_WIDGET_HTML_BYTES / 1024} KB`;
	return { ok: false, consoleErrors: [], pageErrors: [error], failedRequests: [] };
}

interface WidgetRevision {
	html: string;
	probe?: string;
	/** Combined submissions treat a false probe as a failed check. */
	assertProbe?: true;
	verdict?: DemoRunResult;
}

interface BuilderState {
	revision?: WidgetRevision;
	writes: number;
}

const htmlInput = Type.String({ description: "The complete HTML document: <!doctype html>…</html>, all CSS and JS inline." });
const writeWidgetInput = Type.Object({ html: htmlInput });
const runWidgetInput = Type.Object({
	probe: Type.Optional(Type.String({ description: "A JavaScript expression evaluated after the page settles. Its result is reported." })),
});
const submitWidgetInput = Type.Object({
	html: htmlInput,
	probe: Type.Optional(Type.String({ description: "A JavaScript expression that checks a key interaction or result. Return false to fail the check." })),
});

function createWidgetBuilderTools(
	state: BuilderState,
	headless: HeadlessApi,
	opts: WidgetBuilderOptions,
): Record<string, AnyAgentTool> {
	function write(revision: WidgetRevision): string | undefined {
		if (!revision.html.trim()) return "ERROR: empty document — write the full HTML.";
		if (state.revision?.verdict?.ok) return "PASSED: the current document already passed.";
		if (state.writes >= MAX_WRITES) return "ERROR: no fix rounds left — finish now.";
		state.writes++;
		state.revision = revision;
		opts.onActivity?.(`write_widget: ${(revision.html.length / 1024).toFixed(1)} KB`);
	}

	async function verify(probe?: string): Promise<string> {
		const revision = state.revision;
		if (!revision) return "ERROR: nothing to run — submit a document first.";
		const cached = revision.verdict && (revision.assertProbe || revision.verdict.ok) ? revision.verdict : undefined;
		const writesLeft = MAX_WRITES - state.writes;
		if (probe === undefined && cached) {
			return formatRunResult(cached, writesLeft);
		}
		const diagnostic = probe !== undefined && (revision.assertProbe || cached);
		if (probe !== undefined && !diagnostic) revision.probe = probe;
		let result: DemoRunResult;
		try {
			result = diagnostic
				? await testDocument(headless, { html: revision.html, probe }, { abortSignal: opts.abortSignal })
				: await testDocument(headless, revision, opts);
		} catch (err) {
			if (!diagnostic) opts.onPreview?.(null);
			opts.onActivity?.("run_widget: browser error");
			return `HEADLESS ERROR (retrying may help): ${err instanceof Error ? err.message : String(err)}`;
		}
		if (!diagnostic) {
			revision.verdict = result;
			if (!result.ok) opts.onPreview?.(null);
		}
		opts.onActivity?.(result.ok ? "run_widget: clean" : `run_widget: ${summarizeCounts(result)}`);
		return formatRunResult(result, diagnostic ? undefined : writesLeft);
	}

	return healToolRecord({
		submit_widget: {
			name: "submit_widget",
			label: "submit_widget",
			description: "Submit and verify a complete widget. If verification fails, submit a corrected document.",
			parameters: submitWidgetInput,
			executionMode: "sequential",
			execute: serverExecute("submit_widget", submitWidgetInput, async ({ html, probe }) => write({ html, probe, assertProbe: true }) ?? verify()),
		},
		write_widget: {
			name: "write_widget",
			label: "write_widget",
			description: "Legacy: save the complete document without testing. Prefer submit_widget.",
			parameters: writeWidgetInput,
			executionMode: "sequential",
			execute: serverExecute("write_widget", writeWidgetInput, async ({ html }) =>
				write({ html }) ?? `Saved (${state.writes}/${MAX_WRITES}). Call run_widget to test it.`),
		},
		run_widget: {
			name: "run_widget",
			label: "run_widget",
			description: "Test a saved document or retry a headless browser error. Optionally evaluate a probe.",
			parameters: runWidgetInput,
			executionMode: "sequential",
			execute: serverExecute("run_widget", runWidgetInput, async ({ probe }) => verify(probe)),
		},
	});
}

function summarizeCounts(result: DemoRunResult): string {
	const counts = [
		result.consoleErrors.length > 0 ? `${result.consoleErrors.length} console error${result.consoleErrors.length === 1 ? "" : "s"}` : null,
		result.pageErrors.length > 0 ? `${result.pageErrors.length} page error${result.pageErrors.length === 1 ? "" : "s"}` : null,
		result.failedRequests.length > 0 ? `${result.failedRequests.length} failed request${result.failedRequests.length === 1 ? "" : "s"}` : null,
	].filter(Boolean);
	return counts.length > 0 ? counts.join(", ") : "ok";
}

function formatRunResult(result: DemoRunResult, writesLeft?: number): string {
	if (result.ok) {
		const probe =
			result.probeResult !== undefined
				? ` Probe result: ${JSON.stringify(result.probeResult) ?? "undefined"}.`
				: "";
		const complete = writesLeft === undefined ? "" : " Verification complete.";
		return `PASSED: no console errors, no uncaught errors, no failed requests.${probe}${complete}`;
	}
	const sections: string[] = [`FAILED: ${summarizeCounts(result)}.`];
	if (result.consoleErrors.length > 0)
		sections.push(`Console errors:\n${result.consoleErrors.slice(0, 10).map((e) => `- ${e}`).join("\n")}`);
	if (result.pageErrors.length > 0)
		sections.push(`Uncaught errors:\n${result.pageErrors.slice(0, 10).map((e) => `- ${e}`).join("\n")}`);
	if (result.failedRequests.length > 0)
		sections.push(`Failed requests:\n${result.failedRequests.slice(0, 10).map((r) => `- ${r}`).join("\n")}`);
	if (writesLeft !== undefined) {
		sections.push(writesLeft > 0 ? `Submit a corrected document (${writesLeft} writes left).` : "No fix rounds left — finish now.");
	}
	return sections.join("\n");
}

/** Short summary of a run for failure messages. */
function failureSummary(result: DemoRunResult): string {
	const details = [...result.consoleErrors, ...result.pageErrors, ...result.failedRequests].slice(0, 5);
	return details.length > 0 ? `${summarizeCounts(result)} — ${details.join(" | ")}` : summarizeCounts(result);
}

function builderPrompt({ spec, repair }: WidgetBuilderInput): string {
	const lines = ["Widget spec (from the teacher, verbatim):", JSON.stringify(spec, null, 2), ""];
	if (repair) {
		lines.push(
			"REPAIR: the previous build of this spec passed headless testing but failed in the learner's browser with:",
			repair.error,
			"",
			"Previous HTML (fix it rather than starting over, unless starting over is simpler):",
			repair.previousHtml,
			"",
		);
	}
	lines.push("Build the widget and verify it with submit_widget.");
	return lines.join("\n");
}

export async function runWidgetBuilder(input: WidgetBuilderInput, opts: WidgetBuilderOptions = {}): Promise<WidgetBuildResult> {
	const headless = opts.headless ?? getHeadless();
	const reason = headless.unavailableReason();
	if (reason) return { ok: false, error: reason };

	const state: BuilderState = { writes: 0 };

	let finalText = "";
	try {
		const result = await runSubagent(Object.values(createWidgetBuilderTools(state, headless, opts)), {
			role: "widgetBuilder",
			engine: opts.engine,
			systemPrompt: INSTRUCTIONS,
			prompt: builderPrompt(input),
			maxTurns: MAX_TURNS,
			shouldStop: () => {
				const verdict = state.revision?.verdict;
				return verdict !== undefined && (verdict.ok || state.writes >= MAX_WRITES);
			},
			abortSignal: opts.abortSignal,
			onUsage: (usage) => opts.onUsage?.(usage),
			onToolStart: (toolName) => opts.onActivity?.(toolName),
			chatId: opts.chatId,
		});
		finalText = result.text.trim();
	} catch (err) {
		return { ok: false, error: `the builder crashed — ${err instanceof Error ? err.message : String(err)}` };
	}

	const revision = state.revision;
	if (!revision) {
		return { ok: false, error: `the builder never wrote a widget.${finalText ? ` (${finalText.slice(0, 300)})` : ""}` };
	}

	// The verify gate: the delivered html must have a clean headless run —
	// even when the model claims success or skips the final run_widget.
	let verdict = revision.verdict;
	if (!verdict) {
		opts.onActivity?.("final verification");
		try {
			verdict = await testDocument(headless, revision, opts);
		} catch (err) {
			return { ok: false, error: `final verification crashed — ${err instanceof Error ? err.message : String(err)}` };
		}
	}
	if (!verdict.ok) return { ok: false, error: `the widget never passed headless verification (${failureSummary(verdict)}).` };

	return { ok: true, html: revision.html, ...(finalText ? { notes: finalText } : {}) };
}
