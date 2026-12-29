/**
 * StudyTimeBody static render: the pure body of
 * the Study time overlay — explanation, empty states, titles, grid.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { StudySummary } from "../src/core";
import { StudyTimeBody } from "../components/study-time-overlay.tsx";

const MIN = 60_000;

function summary(over: Partial<StudySummary> = {}): StudySummary {
	const days: StudySummary["grid"]["days"] = [];
	for (let i = 0; i < 364; i++) {
		const d = new Date(Date.UTC(2025, 10, 3 + i));
		days.push({ date: d.toISOString().slice(0, 10), ms: i === 363 ? 60 * MIN : 0, level: i === 363 ? 4 : 0 });
	}
	return {
		cards: { todayMs: 25 * MIN, weekMs: 108 * MIN, totalMs: 30 * 60 * MIN },
		range: {
			key: "week",
			perChat: [
				{ chatId: "c1", ms: 90 * MIN },
				{ chatId: "gone", ms: 18 * MIN },
			],
			hours: Array.from({ length: 24 }, (_, h) => (h === 14 ? 65 * MIN : 0)),
		},
		grid: { weekStart: "monday", days },
		idleMinutes: 5,
		...over,
	};
}

const render = (props: Partial<React.ComponentProps<typeof StudyTimeBody>> = {}) =>
	renderToStaticMarkup(
		<StudyTimeBody
			summary={summary()}
			titles={new Map([["c1", "Linear algebra"]])}
			range="week"
			onRange={() => {}}
			state="ready"
			{...props}
		/>,
	);

describe("StudyTimeBody", () => {
	it('renders N as "1 minute" when it is 1', () => {
		const html = render({ summary: summary({ idleMinutes: 1 }) });
		assert.ok(html.includes("Pauses after 1 minute without input."));
	});

	it("cards use hours-and-minutes formatting", () => {
		const html = render();
		assert.ok(html.includes("25m"));
		assert.ok(html.includes("1h 48m"));
		assert.ok(html.includes("30h 0m"));
	});

	it("joins titles by chat id; a missing id reads as deleted chat", () => {
		const html = render();
		assert.ok(html.includes("Linear algebra"));
		assert.ok(html.includes("deleted chat"));
		assert.ok(!html.includes(">c1<"));
	});

	it("aggregates multiple deleted chats into a single deleted chats row sorted by total duration", () => {
		const html = render({
			summary: summary({
				range: {
					key: "week",
					perChat: [
						{ chatId: "c1", ms: 10 * MIN },
						{ chatId: "gone-1", ms: 8 * MIN },
						{ chatId: "gone-2", ms: 7 * MIN },
						{ chatId: "gone-3", ms: 0 },
					],
					hours: Array.from({ length: 24 }, () => 0),
				},
			}),
		});
		assert.equal(html.split("deleted chats").length - 1, 2, "title attribute and visible label for one combined row");
		assert.ok(html.includes("15m"), "sums deleted chat durations (8m + 7m + 0m)");
		assert.ok(html.indexOf("deleted chats") < html.indexOf("Linear algebra"), "re-sorts combined row above smaller active chat");
		assert.ok(html.includes("width:100%"), "recomputes maxChat from aggregated total (15m = 100%)");
	});

	it("an empty range shows the period text but keeps cards and grid", () => {
		const html = render({ summary: summary({ range: { key: "last7", perChat: [], hours: new Array(24).fill(0) } }), range: "last7" });
		assert.equal(html.split("No study time in this period.").length - 1, 2, "per-chat and histogram");
		assert.ok(html.includes("study-card-today"));
		assert.ok(html.includes('data-testid="study-grid"'));
	});

	it("histogram has 24 bars titled with the hour span and duration", () => {
		const html = render();
		assert.equal(html.split('data-testid="study-hour-bar"').length - 1, 24);
		assert.ok(html.includes("14:00–15:00 · 1h 5m"));
	});

	it("grid renders one cell per day with its level; level 0 uses the muted token", () => {
		const html = render();
		assert.equal(html.split('data-testid="study-grid-cell"').length - 1, 364);
		assert.equal(html.split('data-level="4"').length - 1, 1);
		assert.ok(html.includes("var(--muted)"));
		assert.ok(html.includes("1h 0m"), "a cell title carries the duration");
	});

	it("renders calibration, autonomy, and blind spots with practice CTA when metacognition is present", () => {
		const html = render({
			summary: summary({
				metacognition: {
					calibration: {
						sampleCount: 6,
						minSamplesRequired: 5,
						dontKnowExcludedCount: 1,
						calibrationBias: 20,
						expectedCalibrationError: 20,
						verdict: "overconfident",
						summaryText: "Overestimating certainty: when you rate 80–100% sure, you answer right 68% of the time.",
						buckets: [
							{ id: "low", label: "Low (0–49%)", minConfidence: 0, maxConfidence: 49, count: 1, avgConfidence: 30, accuracy: 100 },
							{ id: "medium", label: "Medium (50–69%)", minConfidence: 50, maxConfidence: 69, count: 1, avgConfidence: 60, accuracy: 100 },
							{ id: "high", label: "High (70–79%)", minConfidence: 70, maxConfidence: 79, count: 1, avgConfidence: 75, accuracy: 100 },
							{ id: "certain", label: "Very sure (80–100%)", minConfidence: 80, maxConfidence: 100, count: 3, avgConfidence: 90, accuracy: 66.7 },
						],
					},
					autonomy: {
						totalChecks: 5,
						autonomousCount: 3,
						guidedCount: 1,
						hintDependentCount: 1,
						autonomousRate: 60,
						guidedRate: 20,
						hintDependentRate: 20,
					},
					blindSpots: {
						totalCount: 2,
						repairedCount: 1,
						openCount: 1,
						items: [
							{ nodeId: "n_1", name: "Chain Rule", statement: "d/dx f(g(x))", occurredAt: "2026-10-01T12:00:00Z", confidence: 90, status: "open", repairedAt: null },
							{ nodeId: "n_2", name: "Product Rule", statement: "d/dx (fg)", occurredAt: "2026-10-01T10:00:00Z", confidence: 85, status: "repaired", repairedAt: "2026-10-02T10:00:00Z" },
						],
					},
				},
			}),
			onStartReview: () => {},
		});
		assert.ok(html.includes('data-testid="study-calibration"'));
		assert.ok(html.includes("68% of the time"));
		assert.ok(html.includes('data-testid="study-calibration-dontknow-note"'));
		assert.ok(html.includes('data-testid="study-autonomy"'));
		assert.ok(html.includes("60% autonomous"));
		assert.ok(html.includes('data-testid="study-blind-spots"'));
		assert.ok(html.includes("Chain Rule"));
		assert.ok(html.includes("Product Rule"));
		assert.ok(html.includes('data-testid="study-blind-spots-practice"'));
	});

	it("renders sober low-data calibration and empty autonomy states without misleading charts", () => {
		const html = render({
			summary: summary({
				metacognition: {
					calibration: {
						sampleCount: 2,
						minSamplesRequired: 5,
						dontKnowExcludedCount: 0,
						calibrationBias: null,
						expectedCalibrationError: null,
						verdict: "insufficient_data",
						summaryText: "Answer 3 more confidence-rated checks in this period to see your calibration curve.",
						buckets: [],
					},
					autonomy: {
						totalChecks: 0,
						autonomousCount: 0,
						guidedCount: 0,
						hintDependentCount: 0,
						autonomousRate: null,
						guidedRate: null,
						hintDependentRate: null,
					},
					blindSpots: {
						totalCount: 0,
						repairedCount: 0,
						openCount: 0,
						items: [],
					},
				},
			}),
		});
		assert.ok(html.includes("Answer 3 more confidence-rated checks"));
		assert.ok(!html.includes("study-cal-bucket-"));
		assert.ok(html.includes('data-testid="study-autonomy-empty"'));
		assert.ok(html.includes('data-testid="study-blind-spots-empty"'));
	});
});
