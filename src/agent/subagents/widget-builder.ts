import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import type { PiEngine } from "../models.ts";
import { runSubagent, type SubagentRunResult } from "./pi-run.ts";
import { EXERCISE } from "./widget-exercise.ts";
import { BUILDER_PROMPT, defectsPrompt, repairPrompt, REVIEWER_PROMPT } from "./widget-prompts.ts";
import { applyWidgetEdits, composedFragment, composeWidgetDocument, runnablePrefix, widgetFragment } from "../../core/widget-kit.ts";
import { MAX_WIDGET_HTML_BYTES, utf8Bytes, type WidgetSpec } from "../../core/widgets.ts";
import { getHeadless, type DemoRunResult, type HeadlessApi } from "./headless.ts";

/**
 * The widget-builder sub-agent (vision §2.5 "sub-agents verify; they never
 * one-shot"). Almost all of a build is the model producing text, so the build
 * is arranged around what the learner can use before that text is finished:
 *
 * 1. Write. The builder replies with plain text, an HTML fragment over the
 *    host runtime (core/widget-kit.ts). Each time one of its scripts closes,
 *    the part written so far is a working widget: it is loaded headlessly and,
 *    if clean, shown.
 * 2. Race. How long a model deliberates before writing varies a lot between
 *    identical requests. While none has started, another joins every
 *    RACE_STEP_MS; the first to write wins and the others are cancelled.
 * 3. Verify and review. The finished widget is exercised headlessly, and a
 *    second agent checks it against the spec while the learner already has
 *    it. Its corrections arrive as small edits, themselves verified.
 * 4. Mend. The exercise also measures defects that do not stop the widget
 *    (widget-exercise.ts). They go to the builder while the review runs, and
 *    both corrections reach the learner as one replacement. A defect never
 *    withdraws a widget: if it cannot be mended the widget stands.
 *
 * A runtime fault goes back to the builder, at most MAX_WRITES documents per
 * build. Repair mode (plan D8): a runtime error reported by the learner's
 * iframe comes back here with the previous HTML, never to the teacher.
 *
 * Seams: the engine (tests script a faux engine) and the headless API (tests
 * fake it; production uses the app's Chromium browser service, system Chrome
 * as fallback). No headless browser → the build fails with that reason:
 * verification is mandatory.
 *
 * Runtime contract: the document runs in a sandbox="allow-scripts" iframe
 * (opaque origin). The host injects the theme tokens and the frame bridge.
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
	/** Show a clean load (also of a widget still being written), or withdraw it on failure. */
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
/** Requests racing to start writing, and the wait before another one joins. */
export const MAX_RACERS = 3;
export const RACE_STEP_MS = 2_500;
/** Defects named in one request. */
const MAX_DEFECTS = 6;
/** Rest after the exercise, for faults in timers and animations it started. */
const SETTLE_MS = 700;

async function verify(headless: HeadlessApi, html: string, opts: WidgetBuilderOptions, onLoaded?: () => void): Promise<DemoRunResult> {
	const bytes = utf8Bytes(html);
	if (bytes > MAX_WIDGET_HTML_BYTES) {
		return { ok: false, consoleErrors: [], pageErrors: [`document is ${Math.ceil(bytes / 1024)} KB; the limit is ${MAX_WIDGET_HTML_BYTES / 1024} KB`], failedRequests: [] };
	}
	opts.abortSignal?.throwIfAborted();
	const result = await headless.runDemo(html, {
		widget: true,
		settleMs: SETTLE_MS,
		probe: EXERCISE,
		...(onLoaded ? { onLoaded } : {}),
	});
	opts.onActivity?.(result.ok ? "verify: clean" : `verify: ${faults(result)[0]}`);
	return result;
}

const defectsOf = ({ probeResult }: DemoRunResult): string[] =>
	Array.isArray(probeResult) ? probeResult.filter((defect) => typeof defect === "string") : [];

/** A defect without the state it was first seen in. */
const defectKind = (defect: string) => defect.replace(/^[^"]*?: /, "");

const faults = (result: DemoRunResult) => [...new Set([...result.pageErrors, ...result.consoleErrors, ...result.failedRequests])].slice(0, 8);

/** Loads each runnable prefix of a widget being written and shows it when it
 *  is clean. One at a time: a prefix overtaken by a longer one is skipped. */
function createDraftPreview(headless: HeadlessApi, compose: (fragment: string) => string, opts: WidgetBuilderOptions) {
	let latest: string | null = null;
	let shown: string | null = null;
	let running: Promise<void> | undefined;
	const pump = async () => {
		while (latest !== null && latest !== shown && !opts.abortSignal?.aborted) {
			const prefix = shown = latest;
			const html = compose(prefix);
			const result = await headless.runDemo(html, { widget: true, settleMs: 0 }).catch(() => null);
			if (result?.ok && !opts.abortSignal?.aborted) opts.onPreview?.(html);
		}
	};
	return {
		update(text: string) {
			if (!opts.onPreview) return;
			const prefix = runnablePrefix(widgetFragment(text));
			if (prefix === null || prefix === latest) return;
			latest = prefix;
			running ??= pump().finally(() => { running = undefined; });
		},
		idle: async () => { await running; },
	};
}

interface Asked {
	messages: AgentMessage[];
	prompt: string;
}

function ask(asked: Asked, systemPrompt: string, opts: WidgetBuilderOptions, signal: AbortSignal | undefined, onText?: (text: string) => void): Promise<SubagentRunResult> {
	let text = "";
	return runSubagent([], {
		role: "widgetBuilder",
		engine: opts.engine,
		systemPrompt,
		messages: asked.messages,
		prompt: asked.prompt,
		maxTurns: 1,
		abortSignal: signal,
		onUsage: opts.onUsage,
		onEvent: (event: AgentEvent) => {
			if (event.type !== "message_update" || event.assistantMessageEvent.type !== "text_delta") return;
			text += event.assistantMessageEvent.delta;
			onText?.(text);
		},
		chatId: opts.chatId,
	});
}

/** One answer from several identical requests: the first that starts writing
 *  is kept, the rest are cancelled. */
async function race(asked: Asked, opts: WidgetBuilderOptions, onText: (text: string) => void): Promise<SubagentRunResult> {
	const racers: AbortController[] = [];
	let winner: AbortController | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const abortAll = () => racers.forEach((racer) => racer.abort());
	opts.abortSignal?.addEventListener("abort", abortAll, { once: true });
	try {
		return await new Promise<SubagentRunResult>((resolve, reject) => {
			let alive = 0;
			const join = () => {
				const racer = new AbortController();
				racers.push(racer);
				alive++;
				if (racers.length < MAX_RACERS) timer = setTimeout(join, RACE_STEP_MS);
				const win = () => {
					winner = racer;
					clearTimeout(timer);
					racers.forEach((other) => { if (other !== racer) other.abort(); });
				};
				ask(asked, BUILDER_PROMPT, opts, racer.signal, (text) => {
					if (!winner) win();
					if (winner === racer) onText(text);
				}).then(
					(result) => { if (!winner) win(); if (winner === racer) resolve(result); },
					(error: unknown) => {
						alive--;
						// A racer that fails before writing leaves the field to the others.
						if (winner === racer || (!winner && alive === 0)) reject(error);
					},
				);
			};
			join();
		});
	} finally {
		clearTimeout(timer);
		opts.abortSignal?.removeEventListener("abort", abortAll);
	}
}

/** The reviewer's corrected fragment, or null when it has nothing to correct
 *  or could not be heard: the verified widget then stands. */
async function review(spec: WidgetSpec, fragment: string, opts: WidgetBuilderOptions, signal: AbortSignal): Promise<string | null> {
	opts.onActivity?.("review");
	const prompt = `Widget spec:\n${JSON.stringify(spec, null, 1)}\n\nWidget:\n${fragment}`;
	try {
		const { text } = await ask({ messages: [], prompt }, REVIEWER_PROMPT, opts, signal);
		return applyWidgetEdits(fragment, text);
	} catch {
		return null;
	}
}

/** The builder's reply to the measured defects: edits, or null without any. */
async function mend(asked: Asked, defects: string[], opts: WidgetBuilderOptions, signal: AbortSignal): Promise<string | null> {
	if (defects.length === 0) return null;
	opts.onActivity?.(`mend: ${defects[0]}`);
	try {
		return (await ask({ ...asked, prompt: defectsPrompt(defects.slice(0, MAX_DEFECTS)) }, BUILDER_PROMPT, opts, signal)).text;
	} catch {
		return null;
	}
}

/** What stays the same from the first write of a build to the last. */
interface Build {
	spec: WidgetSpec;
	headless: HeadlessApi;
	opts: WidgetBuilderOptions;
	compose: (fragment: string) => string;
}

/** The mended document, or null unless it has fewer of the same defects. */
async function acceptMend({ headless, opts, compose }: Build, fragment: string, edits: string | null, defects: string[]): Promise<string | null> {
	const mended = edits === null ? null : applyWidgetEdits(fragment, edits);
	if (mended === null) return null;
	const html = compose(mended);
	const checked = await verify(headless, html, opts);
	const left = defectsOf(checked);
	const known = new Set(defects.map(defectKind));
	return checked.ok && left.length < defects.length && left.every((defect) => known.has(defectKind(defect))) ? html : null;
}

/** Verifies a written widget and shows it, then corrects it while the learner
 *  has it. Fails with its runtime faults; a correction that does not hold
 *  leaves the widget as written. */
async function deliver(build: Build, fragment: string, spoken: AgentMessage[]): Promise<WidgetBuildResult> {
	const { spec, headless, opts, compose } = build;
	const html = compose(fragment);
	const correcting = new AbortController();
	const abort = () => correcting.abort();
	opts.abortSignal?.addEventListener("abort", abort, { once: true });
	try {
		// The reviewer starts with the verification: by the time the page
		// has been exercised it is well into the source.
		const correction = review(spec, fragment, opts, correcting.signal);
		const verdict = await verify(headless, html, opts, () => opts.onPreview?.(html));
		if (!verdict.ok) {
			opts.onPreview?.(null);
			return { ok: false, error: faults(verdict).join("\n") };
		}
		const defects = defectsOf(verdict);
		const [corrected, edits] = await Promise.all([correction, mend({ messages: spoken, prompt: "" }, defects, opts, correcting.signal)]);
		opts.abortSignal?.throwIfAborted();
		const mended = await acceptMend(build, corrected ?? fragment, edits, defects);
		if (mended !== null) return { ok: true, html: mended, notes: corrected === null ? "mended" : "reviewed, mended" };
		if (corrected === null) return { ok: true, html };
		const reviewed = compose(corrected);
		return (await verify(headless, reviewed, opts)).ok ? { ok: true, html: reviewed, notes: "reviewed" } : { ok: true, html };
	} finally {
		correcting.abort();
		opts.abortSignal?.removeEventListener("abort", abort);
	}
}

function firstRequest({ spec, repair }: WidgetBuilderInput, previous: string | null): string {
	const lines = ["Widget spec:", JSON.stringify(spec, null, 1), ""];
	if (repair && previous !== null) lines.push("This widget was built from it and is in front of the learner:", previous, "", repairPrompt(repair.error));
	else lines.push("Write the widget now. Your reply starts with the comment `<!--`.");
	return lines.join("\n");
}

export async function runWidgetBuilder(input: WidgetBuilderInput, opts: WidgetBuilderOptions = {}): Promise<WidgetBuildResult> {
	const headless = opts.headless ?? getHeadless();
	const reason = headless.unavailableReason();
	if (reason) return { ok: false, error: reason };

	// A widget from before the kit has no fragment to edit: it is rewritten.
	const previous = input.repair ? composedFragment(input.repair.previousHtml) : null;
	const compose = (fragment: string) => composeWidgetDocument(fragment, input.spec);
	const build: Build = { spec: input.spec, headless, opts, compose };
	const asked: Asked = { messages: [], prompt: firstRequest(input, previous) };
	let draft = previous;
	let error = "";

	try {
		for (let writes = 1; writes <= MAX_WRITES; writes++) {
			const preview = createDraftPreview(headless, compose, opts);
			const result = draft !== null
				? await ask(asked, BUILDER_PROMPT, opts, opts.abortSignal)
				: await race(asked, opts, (text) => preview.update(text));
			await preview.idle();
			const spoken: AgentMessage[] = [...asked.messages, { role: "user", content: asked.prompt, timestamp: Date.now() }, ...result.newMessages];
			const edited = draft === null ? null : applyWidgetEdits(draft, result.text);
			const fragment = edited ?? widgetFragment(result.text);
			opts.onActivity?.(`write: ${(fragment.length / 1024).toFixed(1)} KB`);
			if (!fragment) {
				const said = result.text.trim();
				if (draft === null) return { ok: false, error: `the builder never wrote a widget.${said ? ` (${said.slice(0, 300)})` : ""}` };
				error = "the edits did not match the widget text";
			} else {
				draft = fragment;
				const delivered = await deliver(build, fragment, spoken);
				if (delivered.ok) return delivered;
				error = delivered.error;
			}
			asked.messages = spoken;
			asked.prompt = repairPrompt(error);
		}
	} catch (err) {
		opts.onPreview?.(null);
		return { ok: false, error: `the builder crashed — ${err instanceof Error ? err.message : String(err)}` };
	}
	return { ok: false, error: `the widget still fails verification after ${MAX_WRITES} attempts: ${error}` };
}
