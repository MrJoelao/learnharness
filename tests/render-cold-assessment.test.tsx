import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ClientColdAssessment } from "../src/core/index.ts";
import { ColdAssessmentView } from "../components/cold-assessment-view.tsx";

describe("ColdAssessmentView static render", () => {
	it("renders in-progress exam without spoiler labels, hints, or side-chat", () => {
		const inProgress: ClientColdAssessment = {
			id: "assess_ui_1",
			title: "Cold assessment: Calculus",
			status: "in_progress",
			scope: { kind: "course", courseId: "c1", label: "Calculus", nodeCount: 4 },
			questionCount: 2,
			createdAt: "2026-12-29T10:00:00.000Z",
			startedAt: "2026-12-29T10:00:00.000Z",
			submittedAt: null,
			elapsedSeconds: 95,
			questions: [
				{ id: "q1", index: 0, kind: "open", prompt: "Compute the derivative of sin(x^2)." },
				{ id: "q2", index: 1, kind: "open", prompt: "Evaluate the integral of x e^x dx." },
			],
			responses: {},
			report: null,
		};

		const html = renderToStaticMarkup(<ColdAssessmentView initialAssessment={inProgress} />);
		assert.ok(html.includes("cold-assessment-exam"));
		assert.ok(html.includes("01:35"));
		assert.ok(html.includes("0 / 2 answered"));
		assert.ok(html.includes("Submit assessment"));
		assert.ok(html.includes("Your thinking"));
		assert.ok(html.includes("dictation-toggle"));
		assert.ok(html.includes("Confidence"));
		assert.ok(html.includes("I don&#x27;t know"));
		// Structural isolation: no hints, no side-chat, no report yet
		assert.equal(html.includes("cold-assessment-report"), false);
		assert.equal(html.includes("Ask about this question"), false);
		assert.equal(html.includes("Practice missed concepts"), false);
	});

	it("renders graded diagnostic report with revealed concepts, blind spots, and 1-click practice CTA", () => {
		const graded: ClientColdAssessment = {
			id: "assess_ui_2",
			title: "Cold assessment: Calculus",
			status: "graded",
			scope: { kind: "course", courseId: "c1", label: "Calculus", nodeCount: 2, nodeIds: ["n1", "n2"] },
			questionCount: 2,
			createdAt: "2026-12-29T10:00:00.000Z",
			startedAt: "2026-12-29T10:00:00.000Z",
			submittedAt: "2026-12-29T10:12:00.000Z",
			elapsedSeconds: 720,
			questions: [
				{
					id: "q1",
					index: 0,
					kind: "open",
					prompt: "Compute the derivative of sin(x^2).",
					targetNodeIds: ["n1"],
					revealedTopic: "Lesson 2: Derivatives",
					revealedPropositions: [{ id: "n1", name: "Chain Rule", statement: "d/dx f(g(x))" }],
					solutionOutline: "2x cos(x^2)",
				},
				{
					id: "q2",
					index: 1,
					kind: "open",
					prompt: "Evaluate the integral of x e^x dx.",
					targetNodeIds: ["n2"],
					revealedTopic: "Lesson 5: Integrals",
					revealedPropositions: [{ id: "n2", name: "Integration by Parts", statement: "int u dv" }],
					solutionOutline: "(x - 1) e^x + C",
				},
			],
			responses: {
				q1: { questionId: "q1", answerText: "2x cos(x^2)", thinking: "Composite derivative", confidence: 90, dontKnow: false, updatedAt: "2026-12-29T10:05:00.000Z" },
				q2: { questionId: "q2", answerText: "0.5 x^2 e^x", thinking: "Integrated factors separately", confidence: 90, dontKnow: false, updatedAt: "2026-12-29T10:10:00.000Z" },
			},
			report: {
				gradedAt: "2026-12-29T10:12:05.000Z",
				totalQuestions: 2,
				correctCount: 1,
				partialCount: 0,
				incorrectCount: 1,
				dontKnowCount: 0,
				accuracyPct: 50,
				avgConfidencePct: 90,
				calibrationGapPct: 40,
				dominantMissClass: "discrimination",
				dominantPatternSummary: "1 of 1 miss was method discrimination (choosing the wrong tool, theorem, or approach without lesson cues).",
				blindSpotCount: 1,
				repairedBlindSpotCount: 0,
				failedNodeIds: ["n2"],
				grades: [
					{
						questionId: "q1",
						verdict: "correct",
						score: 1,
						explanation: "Correctly applied the chain rule.",
						correctSolution: "2x cos(x^2)",
						missClass: null,
						isBlindSpot: false,
						repairedBlindSpot: false,
					},
					{
						questionId: "q2",
						verdict: "incorrect",
						score: 0,
						explanation: "Factors cannot be integrated independently; this requires integration by parts.",
						correctSolution: "(x - 1) e^x + C",
						missClass: "discrimination",
						isBlindSpot: true,
						repairedBlindSpot: false,
					},
				],
			},
		};

		const html = renderToStaticMarkup(<ColdAssessmentView initialAssessment={graded} />);
		assert.ok(html.includes("cold-assessment-report"));
		assert.ok(html.includes("1 / 2"));
		assert.ok(html.includes("Avg confidence 90% vs 50% accuracy (+40%)"));
		assert.ok(html.includes("Discrimination"));
		assert.ok(html.includes("Blind spot"));
		assert.ok(html.includes("Lesson 5: Integrals"));
		assert.ok(html.includes("Integration by Parts"));
		assert.ok(html.includes("Practice missed concepts (1)"));
		assert.ok(html.includes("Ask about this question"));
	});
});
