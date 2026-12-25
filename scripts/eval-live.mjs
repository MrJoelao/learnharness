#!/usr/bin/env node
/**
 * On-demand live end-to-end eval harness for LearnHarness (never run in CI).
 * Runs in an isolated temporary LH_DATA_DIR — never touches user data.
 *
 * Usage:
 *   node --import tsx scripts/eval-live.mjs [options]
 *
 * Options:
 *   --model <provider:id>   Model to test (default: antigravity:gemini-helium)
 *   --only <scenario>       Run one scenario: topic-split | teacher | practice
 *   --out <file>            Save full JSON report (metrics + generated outputs)
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

function parseArgs(argv) {
	const opts = { model: "antigravity:gemini-helium", only: "", out: "" };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--model" && argv[i + 1]) opts.model = argv[++i];
		else if (arg === "--only" && argv[i + 1]) opts.only = argv[++i];
		else if (arg === "--out" && argv[i + 1]) opts.out = argv[++i];
		else if (arg === "--help" || arg === "-h") {
			console.log("Usage: node --import tsx scripts/eval-live.mjs [--model provider:id] [--only topic-split|teacher|practice] [--out report.json]");
			process.exit(0);
		}
	}
	return opts;
}

const opts = parseArgs(process.argv.slice(2));
const colon = opts.model.indexOf(":");
if (colon <= 0 || colon === opts.model.length - 1) {
	console.error(`Invalid --model "${opts.model}" — expected <provider>:<modelId>`);
	process.exit(2);
}
const provider = opts.model.slice(0, colon);
const modelId = opts.model.slice(colon + 1);

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-eval-live-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { PATHS } = await import("../config.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { stores } = await import("../src/server/stores.ts");
const { refreshConnectionCatalog } = await import("../src/server/index.ts");
const { topicSeedMessages } = await import("../src/server/topic-split.ts");
const { questionCallsOf, activeProblemOf } = await import("../src/core/index.ts");

stores.settingsStore.writeSettings({
	version: 2,
	...(provider === "antigravity" ? { antigravity: { enabled: true } } : {}),
	graph: { enabled: false },
	models: {
		strong: { model: { provider, id: modelId }, thinkingLevel: "medium" },
		cheap: { model: { provider, id: modelId }, thinkingLevel: "medium" },
	},
});
await refreshConnectionCatalog(provider).catch(() => {});

async function runTurn(chatId, input) {
	const t0 = performance.now();
	const res = await handleChatInput(chatId, input);
	if (res.status !== 200) {
		const text = await res.text();
		throw new Error(`HTTP ${res.status}: ${text}`);
	}
	const handle = runningTurn(chatId);
	if (handle) await new Response(handle.subscribe()).text();
	return Math.round(performance.now() - t0);
}

function summarizeUsage(chatId) {
	const turns = stores.chatStore.getChat(chatId)?.turns ?? [];
	let input = 0, output = 0, cacheRead = 0, cacheWrite = 0, reasoning = 0, steps = 0;
	for (const t of turns) {
		for (const s of t.steps) {
			steps++;
			input += s.inputTokens;
			output += s.outputTokens;
			cacheRead += s.cacheReadTokens;
			cacheWrite += s.cacheWriteTokens;
			reasoning += s.reasoningTokens ?? 0;
		}
	}
	return { steps, input, output, cacheRead, cacheWrite, reasoning };
}

function toolCallsIn(messages) {
	const results = new Map();
	for (const m of messages) {
		if (m.role === "toolResult") results.set(m.toolCallId, Boolean(m.isError));
	}
	const calls = [];
	for (const m of messages) {
		if (m.role !== "assistant") continue;
		for (const b of m.content) {
			if (b.type === "toolCall") calls.push({ name: b.name, isError: results.get(b.id) });
		}
	}
	return calls;
}

function lastAssistantText(messages) {
	const m = messages.findLast((x) => x.role === "assistant");
	if (!m || m.role !== "assistant") return "";
	return m.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
}

const report = { model: opts.model, at: new Date().toISOString(), scenarios: {} };

try {
	console.log(`\n=== LearnHarness Live Eval (${opts.model}) ===\n`);

	if (!opts.only || opts.only === "topic-split") {
		console.log("1) topic-split (45-page textbook)...");
		const docPath = path.join(PATHS.materials, "src_eval_textbook.md");
		fs.mkdirSync(PATHS.materials, { recursive: true });
		const filler = "Formal derivation, proofs, edge cases, complexity bounds, and worked examples for exams. ".repeat(14);
		const pages = [];
		for (let p = 1; p <= 45; p++) {
			const mod = p <= 15
				? `Module 1: Balanced Search Trees (AVL & Red-Black, sec ${p})`
				: p <= 30
					? `Module 2: Dynamic Programming & Memoization (sec ${p - 15})`
					: `Module 3: Network Flow & Max-Flow Min-Cut (sec ${p - 30})`;
			pages.push(`--- Page ${p} ---\n## ${mod}\n${filler}`);
		}
		fs.writeFileSync(docPath, pages.join("\n\n"), "utf-8");

		const chat = stores.chatStore.createChat("Algorithms Textbook", undefined, [
			{ sourceId: "src_eval_textbook", name: "algorithms.pdf", path: docPath },
		]);
		const t1Ms = await runTurn(chat.id, { type: "text", text: "I want to learn this whole textbook from scratch. I know nothing about these topics yet." });
		const rec1 = stores.chatStore.getChat(chat.id);
		const calls1 = toolCallsIn(rec1.messages);
		const usage1 = summarizeUsage(chat.id);
		const pending = questionCallsOf(rec1.messages).find((q) => q.status === "answerable");
		let splitOk = false, t2Ms = 0, createdTopics = [];
		if (pending?.tool === "ask_user_question") {
			const rawOpts = pending.input?.options ?? [];
			const picked = rawOpts.slice(0, 2);
			t2Ms = await runTurn(chat.id, {
				type: "answer",
				toolCallId: pending.toolCallId,
				answer: {
					kind: "ask",
					questionText: pending.input?.question ?? "",
					dontKnow: false,
					answeredAt: new Date().toISOString(),
					answers: picked.map((o, i) => ({ label: o.label, value: o.value ?? o.label, index: i + 1 })),
				},
			});
			for (let i = 0; i < 40 && stores.chatStore.getChat(chat.id); i++) {
				await new Promise((r) => setTimeout(r, 100));
			}
			const children = stores.chatStore.listChats().filter((c) => c.replacesChatId === chat.id);
			createdTopics = children.map((c) => c.title);
			splitOk = children.length === picked.length && !stores.chatStore.getChat(chat.id);
		}
		report.scenarios.topicSplit = {
			ok: splitOk,
			t1Ms,
			t2Ms,
			readCalls: calls1.filter((c) => c.name === "read").length,
			calls1,
			createdTopics,
			usage1,
		};
		console.log(`   ${splitOk ? "PASS" : "FAIL"}  t1=${t1Ms}ms t2=${t2Ms}ms reads=${report.scenarios.topicSplit.readCalls} created=${JSON.stringify(createdTopics)}`);
	}

	if (!opts.only || opts.only === "teacher") {
		console.log("2) teacher-socratic (plan -> predict/check -> wrong-answer repair)...");
		const chat = stores.chatStore.createChat("Bayes Theorem Lesson");
		stores.chatStore.saveMessages(chat.id, topicSeedMessages(chat.id, {
			topicTitle: "Bayes' Theorem & Conditional Probability",
			goal: "Understand Bayes' theorem intuitively and apply it to medical test false-positive problems.",
			assessment: { strands: [{ strand: "Foundations", assessment: "Knows basic fractions/percentages, no formal probability yet." }] },
		}));
		const planMs = await runTurn(chat.id, { type: "text", text: "Ready to start!" });
		const afterPlan = stores.chatStore.getChat(chat.id);
		const planNodes = (afterPlan.tree?.nodes ?? []).map((n) => `${n.id}: ${n.title}`);
		const t1Ms = await runTurn(chat.id, { type: "text", text: "The plan looks great, let's begin!" });
		const rec1 = stores.chatStore.getChat(chat.id);
		const q1 = questionCallsOf(rec1.messages).find((q) => q.status === "answerable");
		let t2Ms = 0, q2 = null;
		if (q1) {
			const wrong = (q1.input?.options ?? []).find((o) => (o.value ?? o.label) !== q1.input?.correctAnswer) ?? q1.input?.options?.[0];
			t2Ms = await runTurn(chat.id, {
				type: "answer",
				toolCallId: q1.toolCallId,
				answer: {
					kind: "quiz",
					questionText: q1.input?.question ?? "",
					dontKnow: false,
					isCorrect: false,
					answeredAt: new Date().toISOString(),
					answers: wrong ? [{ label: wrong.label, value: wrong.value ?? wrong.label, index: 2 }] : [],
					thinking: "I thought you divide by the people who don't have it, not the total.",
				},
			});
			q2 = questionCallsOf(stores.chatStore.getChat(chat.id).messages).find((q) => q.status === "answerable") ?? null;
		}
		const rec2 = stores.chatStore.getChat(chat.id);
		const validationErrors = toolCallsIn(rec2.messages).filter((c) => c.isError).length;
		const usage = summarizeUsage(chat.id);
		const ok = planNodes.length >= 2 && Boolean(q1) && Boolean(q2) && validationErrors === 0;
		const hasWidgetSpec = [q1?.input?.lesson, q2?.input?.lesson].some((s) => typeof s === "string" && s.includes("```widget-spec"));
		report.scenarios.teacher = {
			ok,
			planMs,
			t1Ms,
			t2Ms,
			planNodeCount: planNodes.length,
			validationErrors,
			q1Type: q1?.input?.type ?? null,
			q2Type: q2?.input?.type ?? null,
			hasWidgetSpec,
			q2Lesson: q2?.input?.lesson ?? null,
			q2Question: q2?.input?.question ?? null,
			usage,
		};
		console.log(`   ${ok ? "PASS" : "FAIL"}  nodes=${planNodes.length} q1=${q1?.input?.type} q2=${q2?.input?.type} widget=${hasWidgetSpec} errors=${validationErrors} usage=${JSON.stringify(usage)}`);
	}

	if (!opts.only || opts.only === "practice") {
		console.log("3) practice (problem -> wrong answer -> minimal nudge)...");
		const chat = stores.chatStore.createChat("Practice: Chain Rule", "practice");
		const poseMs = await runTurn(chat.id, { type: "text", text: "I want to practice the chain rule for derivatives." });
		const rec1 = stores.chatStore.getChat(chat.id);
		const prob = activeProblemOf(rec1.messages);
		let nudgeMs = 0, concludedPrematurely = false, nudgeReply = "", ok = false;
		if (prob) {
			nudgeMs = await runTurn(chat.id, {
				type: "thinking",
				problemCallId: prob.toolCallId,
				text: "I just differentiated the outer function and left the inner function unchanged without multiplying by its derivative.",
			});
			const rec2 = stores.chatStore.getChat(chat.id);
			const p2Calls = toolCallsIn(rec2.messages).slice(toolCallsIn(rec1.messages).length);
			concludedPrematurely = p2Calls.some((c) => c.name === "conclude");
			nudgeReply = lastAssistantText(rec2.messages);
			ok = !concludedPrematurely && nudgeReply.length > 10;
		}
		const usage = summarizeUsage(chat.id);
		report.scenarios.practice = { ok, poseMs, nudgeMs, concludedPrematurely, nudgeReply, usage };
		console.log(`   ${ok ? "PASS" : "FAIL"}  pose=${poseMs}ms nudge=${nudgeMs}ms concludedPrematurely=${concludedPrematurely} usage=${JSON.stringify(usage)}`);
	}

	if (opts.out) {
		fs.writeFileSync(opts.out, JSON.stringify(report, null, 2), "utf-8");
		console.log(`\nReport written to ${opts.out}`);
	}
	const allPass = Object.values(report.scenarios).every((s) => s.ok);
	console.log(`\nOverall: ${allPass ? "PASS" : "FAIL"}`);
	process.exitCode = allPass ? 0 : 1;
} finally {
	fs.rmSync(scratch, { recursive: true, force: true });
}
