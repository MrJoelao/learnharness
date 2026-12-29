/**
 * Topic-split v3 planner & outline tests with scripted faux engines.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import { allocateOutlineBudgets, buildDocumentOutline } from "../src/agent/source-documents.ts";
import { planTopics, refineTopics, validateSubmittedPlan, SUBMIT_TOPIC_PLAN_TOOL } from "../src/agent/subagents/topic-planner.ts";

assert.equal(process.env.NODE_ENV, "test", "Run with NODE_ENV=test; these tests must not invoke real providers.");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-topic-planner-"));

after(() => {
	fs.rmSync(scratch, { recursive: true, force: true });
});

function makeFauxEngine(steps: FauxResponseStep[], onPrompt?: (text: string) => void): PiEngine {
	const faux = createFauxCore({ provider: "faux-planner", models: [{ id: "planner-model" }] });
	const model = faux.getModel("planner-model")!;
	faux.setResponses(steps);
	return {
		model,
		streamFn: (m, context, options) => {
			onPrompt?.(JSON.stringify(context));
			return faux.stream(m, context, options);
		},
	};
}

function writeDoc(name: string, content: string): string {
	const full = path.join(scratch, name);
	fs.writeFileSync(full, content, "utf-8");
	return full;
}

describe("outline budget allocation", () => {
	it("divides total budget fairly across documents while respecting the hard total", () => {
		assert.deepEqual(allocateOutlineBudgets(0, 24_000), []);
		assert.deepEqual(allocateOutlineBudgets(1, 24_000), [24_000]);
		assert.deepEqual(allocateOutlineBudgets(4, 24_000), [6_000, 6_000, 6_000, 6_000]);
		assert.equal(allocateOutlineBudgets(10, 24_000).reduce((a, b) => a + b, 0), 24_000);
		assert.ok(allocateOutlineBudgets(100, 24_000).reduce((a, b) => a + b, 0) <= 24_000);
		assert.deepEqual(allocateOutlineBudgets(3, 2), [0, 0, 0]);
	});

	it("truncates large outlines at maxChars and reports valid line range on short unpaginated docs", () => {
		const shortMd = writeDoc("short.md", "# Title\n\nBody line.");
		const shortOutline = buildDocumentOutline(shortMd, 500)!;
		assert.match(shortOutline, /Lines 1\u20133/);

		const bigLines = Array.from({ length: 400 }, (_, i) => `## Section ${i + 1}\n\nParagraph text for section ${i + 1}.`);
		const bigMd = writeDoc("big.md", bigLines.join("\n"));
		const bigOutline = buildDocumentOutline(bigMd, 600)!;
		assert.ok(bigOutline.length <= 700);
		assert.match(bigOutline, /outline truncated/);
	});
});

describe("topic planner subagent", () => {
	const pdfPath = writeDoc("course.pdf.md", "--- Page 1 ---\nIntro\n\n--- Page 2 ---\nLimits\n\n--- Page 3 ---\nDerivatives");
	const notesPath = writeDoc("notes.md", ["# Notes", "", "Line three", "Line four", "Line five"].join("\n"));
	const secretPath = writeDoc("secret.txt", "DO NOT READ");
	const docs = [
		{ sourceId: "dsrc_1", name: "course.pdf", path: pdfPath, pages: 3 },
		{ sourceId: "dsrc_2", name: "notes.md", path: notesPath, lines: 5, nonblankLines: 4 },
	];

	it("bounds read to draft files, rejects invalid terminal submit, and retries to a valid plan", async () => {
		const seenContexts: string[] = [];
		const engine = makeFauxEngine(
			[
				// 1. Try reading an outside file (must be denied) + a valid staged file.
				fauxAssistantMessage([
					{ type: "toolCall", id: "r1", name: "read", arguments: { path: secretPath } },
					{ type: "toolCall", id: "r2", name: "read", arguments: { path: "dsrc_2", offset: 1, limit: 3 } },
				]),
				// 2. Submit an out-of-range page and line range (must be rejected with guidance).
				fauxAssistantMessage([
					{
						type: "toolCall",
						id: "s1",
						name: SUBMIT_TOPIC_PLAN_TOOL,
						arguments: {
							subject: "Calculus",
							topics: [
								{ id: "t1", title: "Bad", goal: "Bad range", material: [{ kind: "pages", sourceId: "dsrc_1", fromPage: 1, toPage: 99 }] },
								{ id: "t2", title: "Bad lines", goal: "Bad line range", material: [{ kind: "lines", sourceId: "dsrc_2", fromLine: 1, toLine: 99 }] },
							],
						},
					},
				]),
				// 3. Submit corrected valid plan.
				fauxAssistantMessage([
					{
						type: "toolCall",
						id: "s2",
						name: SUBMIT_TOPIC_PLAN_TOOL,
						arguments: {
							subject: "Calculus",
							topics: [
								{ id: "t1", title: "Limits", goal: "Understand limits", material: [{ kind: "pages", sourceId: "dsrc_1", fromPage: 1, toPage: 2 }] },
								{ id: "t2", title: "Notes intro", goal: "Study notes", material: [{ kind: "lines", sourceId: "dsrc_2", fromLine: 1, toLine: 4 }] },
							],
						},
					},
				]),
			],
			(ctx) => seenContexts.push(ctx),
		);

		const result = await planTopics({
			engine,
			documents: docs,
			maxTopics: 8,
			existingTopicTitles: ["Prerequisites"],
			instructions: "Keep it focused",
		});

		assert.equal(result.subject, "Calculus");
		assert.equal(result.topics.length, 2);
		assert.deepEqual(result.topics[1]!.material, [{ kind: "lines", sourceId: "dsrc_2", fromLine: 1, toLine: 4 }]);
		assert.match(seenContexts[0]!, /Prerequisites/);
		assert.match(seenContexts[0]!, /Syllabus recognition/);
		assert.match(seenContexts[1]!, /Access denied/);
		assert.match(seenContexts[1]!, /Line three/);
		assert.doesNotMatch(seenContexts[1]!, /DO NOT READ/);
		assert.match(seenContexts[2]!, /outside the document's pages 1-3/);
		assert.match(seenContexts[2]!, /outside the document's lines 1-5/);
	});

	it("refineTopics sends the current edited draft and instruction", async () => {
		let promptText = "";
		const engine = makeFauxEngine(
			[
				fauxAssistantMessage([
					{
						type: "toolCall",
						id: "s1",
						name: SUBMIT_TOPIC_PLAN_TOOL,
						arguments: {
							subject: "Calculus",
							topics: [
								{ id: "t1", title: "Intro & Limits", goal: "Combined", material: [{ kind: "pages", sourceId: "dsrc_1", fromPage: 1, toPage: 2 }] },
								{ id: "t3", title: "Notes", goal: "Read notes", material: [{ kind: "lines", sourceId: "dsrc_2", fromLine: 3, toLine: 5 }] },
							],
						},
					},
				]),
			],
			(ctx) => {
				promptText = ctx;
			},
		);

		const refined = await refineTopics({
			engine,
			documents: docs,
			maxTopics: 8,
			current: {
				subject: "Calculus",
				topics: [
					{ id: "t1", title: "Intro", goal: "Start", material: [{ kind: "pages", sourceId: "dsrc_1", fromPage: 1, toPage: 1 }] },
				],
			},
			instruction: "Include limits and add notes",
		});

		assert.equal(refined.topics.length, 2);
		assert.match(promptText, /Include limits and add notes/);
		assert.match(promptText, /\\"title\\": \\"Intro\\"/);
	});

	it("honors an already-aborted signal", async () => {
		const controller = new AbortController();
		controller.abort();
		const engine = makeFauxEngine([]);
		await assert.rejects(
			() => planTopics({ engine, documents: docs, maxTopics: 8, abortSignal: controller.signal }),
			(err: unknown) => err instanceof Error && err.name === "AbortError",
		);
	});
});

it("reports the course goal limit when validating a long outline goal", () => {
	const result = validateSubmittedPlan({
		subject: "Analysis",
		topics: [{ id: "limits", title: "Limits", goal: "x".repeat(4001), material: [] }],
	}, new Map(), 100, []);
	assert.equal(result.ok, false);
	if (result.ok) return;
	assert.match(result.error, /goal exceeds 4000 characters/);
});
