/**
 * Time one widget build with a real model, in whichever checkout this file is
 * copied to: node --import tsx live.ts <arm> <spec> <provider/id:level> <outDir>
 * `usable` is the first clean load that was never withdrawn afterwards. Token
 * counts leave out cancelled racers: providers do not report them.
 */
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import puppeteer from "puppeteer-core";
import type { ThinkingLevel } from "../../../config.ts";
import type { HeadlessApi } from "../../../src/agent/subagents/headless.ts";
import type { PiEngine } from "../../../src/agent/models.ts";
import { SPECS } from "./specs.ts";

const [arm, specName, modelSpec, out] = process.argv.slice(2);
const spec = SPECS[specName ?? ""];
assert.ok(arm && spec && out, "usage: live.ts <arm> <spec> <provider/id:level> <outDir>");
const [, provider, id, level] = /^([^/]+)\/([^:]+):(\w+)$/.exec(modelSpec ?? "") ?? [];
assert.ok(provider && id && level, "the model is written provider/id:level");

const scratch = mkdtempSync(join(tmpdir(), "lh-live-"));
process.env.LH_DATA_DIR = join(scratch, "data");
process.env.LH_AUTH_FILE = join(scratch, "auth.json");
writeFileSync(process.env.LH_AUTH_FILE, "{}");
mkdirSync(out, { recursive: true });
const { piEngineForSpec } = await import("../../../src/agent/models.ts");
const { runWidgetBuilder } = await import("../../../src/agent/subagents/widget-builder.ts");
const { runDemoOnPage, realHeadless } = await import("../../../src/agent/subagents/headless.ts");

const base = piEngineForSpec({ provider, id, thinkingLevel: level as ThinkingLevel });
const browser = await puppeteer.launch({
	executablePath: process.env.CHROME_PATH ?? "/usr/bin/chromium",
	headless: true,
	args: ["--no-sandbox", "--disable-gpu"],
});
try {
	const page = await browser.newPage();
	const started = performance.now();
	const at = () => Math.round(performance.now() - started);
	/** Per model request: when each kind of stream event first arrived. */
	const calls: Array<{ first: Record<string, number>; end?: number; output?: number; error?: string }> = [];
	const engine: PiEngine = {
		...base,
		streamFn: (model, context, options) => {
			const call: (typeof calls)[number] = { first: { request: at() } };
			calls.push(call);
			const stream = base.streamFn(model, context, options);
			const push = stream.push.bind(stream);
			stream.push = (event) => {
				call.first[event.type] ??= at();
				if (event.type === "done" || event.type === "error") {
					const message = event.type === "done" ? event.message : event.error;
					call.end = at();
					call.output = message.usage.output;
					call.error = message.errorMessage;
				}
				push(event);
			};
			return stream;
		},
	};
	const previews: Array<{ at: number; shown: boolean }> = [];
	const headless: HeadlessApi = { ...realHeadless, unavailableReason: () => null, runDemo: (html, options) => runDemoOnPage(page, html, options) };
	let outTok = 0;
	const activity: string[] = [];
	const result = await runWidgetBuilder({ spec }, {
		onActivity: (line) => activity.push(`${at()} ${line}`),
		engine,
		headless,
		onPreview: (html) => previews.push({ at: at(), shown: html !== null }),
		onUsage: (usage: Usage) => { outTok += usage.output; },
	});
	const row = {
		arm, spec: specName, model: modelSpec, ok: result.ok, error: result.ok ? undefined : result.error,
		usable: previews[previews.findLastIndex((preview) => !preview.shown) + 1]?.at,
		complete: at(), notes: result.ok ? result.notes : undefined, outTok, activity, previews, calls,
	};
	console.log(JSON.stringify(row));
	appendFileSync(join(out, "results.jsonl"), `${JSON.stringify(row)}\n`);
	if (result.ok) writeFileSync(join(out, `${arm}-${specName}-${id}-${level}-${Date.now()}.html`), result.html);
} finally {
	await browser.close();
	rmSync(scratch, { recursive: true, force: true });
}
process.exit(0);
