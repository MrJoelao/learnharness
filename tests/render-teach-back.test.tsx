import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ClientTeachBack } from "../src/core/index.ts";
import { TeachBackView } from "../components/teach-back-view.tsx";

describe("TeachBackView static render", () => {
	it("renders Tempo 1 closed-book screen with dictation, keyboard input, and zero spoilers", () => {
		const freeRecall: ClientTeachBack = {
			id: "tb_ui_1",
			title: "Teach-back: Bayes Theorem",
			status: "free_recall",
			scope: { kind: "lesson", chatId: "chat_1", label: "Bayes Theorem" },
			prompt: "Explain \"Bayes Theorem\" from scratch to someone who knows the basics.",
			maxProbingTurns: 4,
			probingTurnCount: 0,
			createdAt: "2026-12-29T10:00:00.000Z",
			startedAt: "2026-12-29T10:00:00.000Z",
			completedAt: null,
			elapsedSeconds: 42,
			monologue: "",
			probingTurns: [],
			selfConfidence: null,
			report: null,
		};

		const html = renderToStaticMarkup(<TeachBackView initialTeachBack={freeRecall} />);
		assert.ok(html.includes("teach-back-closed-book"));
		assert.ok(html.includes("teach-back-tempo-1"));
		assert.ok(html.includes("Closed book"));
		assert.ok(html.includes("00:42"));
		assert.ok(html.includes("dictation-toggle"));
		assert.ok(html.includes("teach-back-monologue-input"));
		assert.ok(html.includes("Submit explanation"));
		// Zero spoilers
		assert.equal(html.includes("teach-back-report"), false);
		assert.equal(html.includes("Practice gaps now"), false);
	});

	it("renders Tempo 2 skeptical peer probing with turn cap, I don't know, and early finish", () => {
		const probing: ClientTeachBack = {
			id: "tb_ui_2",
			title: "Teach-back: Bayes Theorem",
			status: "probing",
			scope: { kind: "lesson", chatId: "chat_1", label: "Bayes Theorem" },
			prompt: "Explain \"Bayes Theorem\" from scratch.",
			maxProbingTurns: 4,
			probingTurnCount: 1,
			createdAt: "2026-12-29T10:00:00.000Z",
			startedAt: "2026-12-29T10:00:00.000Z",
			completedAt: null,
			elapsedSeconds: 120,
			monologue: "You multiply prior and likelihood.",
			probingTurns: [
				{
					id: "t1",
					role: "student",
					text: "Wait — if you only multiply prior and likelihood, why does the result stay a valid probability?",
					at: "2026-12-29T10:02:00.000Z",
				},
			],
			selfConfidence: null,
			report: null,
		};

		const html = renderToStaticMarkup(<TeachBackView initialTeachBack={probing} />);
		assert.ok(html.includes("teach-back-tempo-2"));
		assert.ok(html.includes("Skeptical peer (1/4)"));
		assert.ok(html.includes("valid probability"));
		assert.ok(html.includes("teach-back-dont-know-btn"));
		assert.ok(html.includes("finish-probing-btn"));
		assert.ok(html.includes("dictation-toggle"));
	});

	it("renders Tempo 3a optional self-rating before revealing the book", () => {
		const ready: ClientTeachBack = {
			id: "tb_ui_3",
			title: "Teach-back: Bayes Theorem",
			status: "ready_to_evaluate",
			scope: { kind: "lesson", chatId: "chat_1", label: "Bayes Theorem" },
			prompt: "Explain \"Bayes Theorem\" from scratch.",
			maxProbingTurns: 4,
			probingTurnCount: 2,
			createdAt: "2026-12-29T10:00:00.000Z",
			startedAt: "2026-12-29T10:00:00.000Z",
			completedAt: null,
			elapsedSeconds: 210,
			monologue: "You multiply prior and likelihood.",
			probingTurns: [],
			selfConfidence: null,
			report: null,
		};

		const html = renderToStaticMarkup(<TeachBackView initialTeachBack={ready} />);
		assert.ok(html.includes("teach-back-tempo-3a"));
		assert.ok(html.includes("Before opening the book"));
		assert.ok(html.includes("evaluate-teach-back-btn"));
		assert.ok(html.includes("skip-rating-evaluate-btn"));
	});

	it("renders Tempo 3b reopened diagnostic report with 4 outcomes, misconception diff, chains, and 1-click actions", () => {
		const evaluated: ClientTeachBack = {
			id: "tb_ui_4",
			title: "Teach-back: Bayes Theorem",
			status: "evaluated",
			scope: { kind: "lesson", chatId: "chat_1", label: "Bayes Theorem", nodeIds: ["n1", "n2", "n3", "n4"] },
			prompt: "Explain \"Bayes Theorem\" from scratch.",
			maxProbingTurns: 4,
			probingTurnCount: 2,
			createdAt: "2026-12-29T10:00:00.000Z",
			startedAt: "2026-12-29T10:00:00.000Z",
			completedAt: "2026-12-29T10:04:00.000Z",
			elapsedSeconds: 240,
			monologue: "You start with a prior and multiply by likelihood.",
			probingTurns: [],
			selfConfidence: 85,
			report: {
				evaluatedAt: "2026-12-29T10:04:00.000Z",
				totalPropositions: 4,
				autonomousCount: 1,
				promptedCount: 1,
				omittedCount: 1,
				inaccurateCount: 1,
				scorePct: 38,
				autonomousPct: 25,
				selfConfidencePct: 85,
				calibrationGapPct: 47,
				isOverconfidentBlindSpot: true,
				solidPoint: "Clear intuition for priors.",
				mainGap: "Normalization by marginal evidence P(E).",
				summary: "Solid grasp of priors, but the normalization step was omitted and the posterior formula was inverted.",
				propositions: [
					{
						nodeId: "n1",
						name: "Prior probability",
						statement: "Initial belief P(H).",
						outcome: "autonomous",
						evidence: "Explained accurately in monologue.",
					},
					{
						nodeId: "n2",
						name: "Likelihood",
						statement: "Probability of evidence given hypothesis.",
						outcome: "prompted",
						evidence: "Clarified after probing.",
					},
					{
						nodeId: "n3",
						name: "Marginal evidence",
						statement: "Normalizing constant P(E).",
						outcome: "omitted",
						evidence: "Not mentioned.",
					},
					{
						nodeId: "n4",
						name: "Posterior update",
						statement: "P(H|E) = P(E|H) P(H) / P(E).",
						outcome: "inaccurate",
						evidence: "Dropped denominator.",
						learnerSaid: "Posterior is just prior times likelihood.",
						whatActuallyHolds: "Posterior divides prior times likelihood by P(E).",
					},
				],
				chains: [
					{
						chainId: "arg_1",
						premiseNames: ["Prior probability", "Likelihood"],
						conclusionName: "Posterior update",
						relation: "implies",
						status: "broken",
						breakPoint: "Skipped dividing by P(E).",
						note: "Chain broke at the normalization link.",
					},
				],
				gapNodeIds: ["n3", "n4"],
			},
		};

		const html = renderToStaticMarkup(<TeachBackView initialTeachBack={evaluated} />);
		assert.ok(html.includes("teach-back-report"));
		assert.ok(html.includes("teach-back-prop-autonomous"));
		assert.ok(html.includes("teach-back-prop-prompted"));
		assert.ok(html.includes("teach-back-prop-omitted"));
		assert.ok(html.includes("teach-back-prop-inaccurate"));
		assert.ok(html.includes("What you said"));
		assert.ok(html.includes("What actually holds"));
		assert.ok(html.includes("teach-back-chain-broken"));
		assert.ok(html.includes("Skipped dividing by P(E)."));
		assert.ok(html.includes("Practice gaps now (2)"));
		assert.ok(html.includes("Retry closed-book"));
	});
});
