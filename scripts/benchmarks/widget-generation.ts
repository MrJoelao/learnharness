/**
 * Run from an isolated checkout with CHROME_PATH set:
 * node --import tsx scripts/benchmarks/widget-generation.ts warm|cold|repair|fast
 *
 * Copy this file to the same path in the baseline checkout. Alternate separate
 * processes for each revision and scenario. Timings start at the closed fence.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, getCurrentTools } from "@earendil-works/pi-ai";
import puppeteer from "puppeteer-core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { HeadlessApi } from "../../src/agent/subagents/headless.ts";
import { isolatedEnv } from "../isolated-env.mjs";

const scenario = process.argv[2];
assert.ok(scenario === "warm" || scenario === "cold" || scenario === "repair" || scenario === "fast");
const executablePath = process.env.CHROME_PATH;
assert.ok(executablePath, "Set CHROME_PATH to a local Chromium executable");
const scratch = mkdtempSync(join(tmpdir(), "lh-widget-bench-"));
process.env.LH_DATA_DIR = join(scratch, "data");
process.env.LH_AUTH_FILE = join(scratch, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_BACKGROUND_CAPTURE;
delete process.env.LH_PROVIDER_EVENTS;
writeFileSync(process.env.LH_AUTH_FILE, "{}");

const html = `<!doctype html><html lang="en"><head><title>Loan simulator</title></head>
<body><label>Principal <input type="range" min="100" max="500" step="100" value="200"></label>
<svg width="200" height="48" role="img" aria-label="Total repayment">
<rect x="0" y="12" height="24" fill="royalblue"/></svg><output></output>
<script>
const input = document.querySelector("input");
const output = document.querySelector("output");
const bar = document.querySelector("rect");
function render() {
  const interest = Number(input.value) * .1;
  output.textContent = "$" + (Number(input.value) + interest);
  bar.setAttribute("width", (Number(input.value) + interest) / 3);
}
input.addEventListener("input", render);
render();
</script></body></html>`;
const broken = html.replace("</script>", "setTimeout(() => { throw new Error('late calculation error'); }, 500);</script>");
const probe = "document.querySelector('output').textContent === '$220'";

const launch = (profile: string) => puppeteer.launch({
	executablePath,
	userDataDir: join(scratch, profile),
	env: isolatedEnv({ dataDir: join(scratch, "data"), authFile: join(scratch, "auth.json") }),
	headless: true,
	args: ["--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage", "--disable-background-networking"],
});

const browsers: Awaited<ReturnType<typeof launch>>[] = [];
try {
	const { runWidgetBuilder } = await import("../../src/agent/subagents/widget-builder.ts");
	const { runDemoOnPage, realHeadless } = await import("../../src/agent/subagents/headless.ts");
	const { createWidgetService } = await import("../../src/server/widgets.ts");
	const { chatStore } = await import("../../src/store/chats.ts");
	const { subscribe } = await import("../../src/core/events.ts");
	const { isWidgetId } = await import("../../src/core/widgets.ts");
	const { WidgetCard } = await import("../../components/widgets/inline-widget.tsx");
	const learner = await launch("learner");
	browsers.push(learner);
	const learnerPage = await learner.newPage();
	const warm = scenario === "cold" ? null : await launch("verification");
	if (warm) browsers.push(warm);
	const warmPage = warm ? await warm.newPage() : null;
	if (warmPage) assert.equal((await runDemoOnPage(warmPage, "<p>warmup</p>", { settleMs: 0 })).ok, true);

	let generationMs = 0;
	let controlMs = 0;
	let writes = 0;
	let requests = 0;
	let combined = false;
	const models = createFauxCore({ tokenSize: { min: 4096, max: 4096 } });
	models.setResponses(Array.from({ length: 10 }, () => async (context) => {
		requests++;
		const start = performance.now();
		const last = context.messages.at(-1);
		combined = getCurrentTools(context.messages).some(tool => tool.name === "submit_widget");
		const result = last?.role === "toolResult" ? JSON.stringify(last.content) : "";
		if (writes === 0 || result.includes("FAILED:")) {
			await sleep(scenario === "fast" ? 150 : 900);
			generationMs += performance.now() - start;
			const doc = scenario === "repair" && writes === 0 ? broken : html;
			writes++;
			return fauxAssistantMessage(fauxToolCall(combined ? "submit_widget" : "write_widget", combined ? { html: doc, probe } : { html: doc }), { stopReason: "toolUse" });
		}
		await sleep(scenario === "fast" ? 75 : 180);
		controlMs += performance.now() - start;
		return result.includes("PASSED:")
			? fauxAssistantMessage("Use the slider to explore how principal changes repayment.")
			: fauxAssistantMessage(fauxToolCall("run_widget", { probe }), { stopReason: "toolUse" });
	}));

	const verification = { wallMs: 0, toLoadMs: 0, runs: 0 };
	const headless: HeadlessApi = {
		...realHeadless,
		unavailableReason: () => null,
		async runDemo(doc, options) {
			const start = performance.now();
			const cold = warmPage ? null : await launch("cold-" + verification.runs);
			const page = warmPage ?? await cold?.newPage();
			assert.ok(page);
			const captureLoad = () => { verification.toLoadMs += performance.now() - start; };
			page.once("load", captureLoad);
			verification.runs++;
			try {
				return await runDemoOnPage(page, doc, options);
			} finally {
				page.off("load", captureLoad);
				await cold?.close();
				verification.wallMs += performance.now() - start;
			}
		},
	};

	let queueMs = 0;
	let admissionMs = 0;
	const service = createWidgetService({
		chatStore,
		build: (_chatId, input, abortSignal, onPreview) => {
			queueMs = performance.now() - started - admissionMs;
			return runWidgetBuilder(input, { engine: { model: models.getModel(), streamFn: models.streamSimple }, headless, abortSignal, onPreview });
		},
	});
	const chat = chatStore.createChat("widget benchmark");
	let firstInteraction: Promise<number> | undefined;
	let firstDeliveryMs = 0;
	let completeMs = 0;
	let provisional = false;
	let faultyPreview = false;
	let withdrawn = false;
	const unsubscribe = subscribe((event) => {
		if (event.type !== "widget-changed" || event.chatId !== chat.id || !isWidgetId(event.widgetId)) return;
		const record = service.get(chat.id, event.widgetId);
		if (!record) return;
		if (record.status === "building" && !admissionMs) admissionMs = performance.now() - started;
		if (record.status === "ready") completeMs = performance.now() - started;
		const preview = record.status === "building" ? record.preview?.html : undefined;
		const doc = record.status === "ready" ? record.html : preview;
		if (preview === broken) faultyPreview = true;
		if (faultyPreview && record.status === "building" && !preview) withdrawn = true;
		// In the repair fixture the first revision is deliberately withdrawn.
		// Count only interaction with the revision that ultimately passes.
		if (typeof doc !== "string" || doc !== html || firstInteraction) return;
		firstDeliveryMs = performance.now() - started;
		provisional = record.status === "building";
		firstInteraction = (async () => {
			await learnerPage.setContent(renderToStaticMarkup(createElement(WidgetCard, {
				state: { kind: "ready", title: "Loan simulator", html: doc },
				themeCss: "",
			})));
			const iframe = await learnerPage.waitForSelector('iframe[sandbox="allow-scripts"]');
			const frame = await iframe?.contentFrame();
			assert.ok(frame);
			assert.equal(await frame.$eval("output", element => element.textContent), "$220");
			await frame.focus("input");
			await learnerPage.keyboard.press("ArrowRight");
			await frame.waitForFunction(() => document.querySelector("output")?.textContent === "$330");
			assert.equal(await frame.$eval("rect", element => element.getAttribute("width")), "110");
			return performance.now() - started;
		})();
	});
	const started = performance.now();
	try {
		const spec = { title: "Loan simulator", description: "Show total repayment at 10% interest as the principal slider changes." };
		const message = fauxAssistantMessage("```widget-spec\n" + JSON.stringify(spec) + "\n```");
		service.observe(chat.id, { type: "message_end", message });
		await service.idle();
		assert.ok(completeMs > 0, JSON.stringify(chatStore.listWidgets(chat.id).map(widget => widget.status === "failed" ? widget.error : widget.status)));
		assert.equal(verification.runs, scenario === "repair" ? 2 : 1);
		assert.equal(requests, combined ? verification.runs : verification.runs * 2 + 1);
		if (combined && scenario === "repair") {
			assert.ok(faultyPreview && withdrawn, "The late browser error must withdraw the first revision");
		}
		assert.ok(firstInteraction, "Verified revision should be delivered to the browser");
		const usableMs = await firstInteraction;
		assert.equal(chatStore.listWidgets(chat.id).some(widget => widget.status === "ready" && widget.html === html), true);
		console.log(JSON.stringify({ scenario, usableMs, firstDeliveryMs, completeMs, requests, generationMs, controlMs, queueMs, admissionMs, provisional, verification }));
	} finally {
		unsubscribe();
	}
} finally {
	await Promise.allSettled(browsers.map(browser => browser.close()));
	rmSync(scratch, { recursive: true, force: true });
}
