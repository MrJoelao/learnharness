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
		const rowsHtml = html.slice(html.indexOf('data-testid="study-per-chat-row"'));
		assert.equal(rowsHtml.split('data-testid="study-per-chat-row"').length - 1, 2, "one combined deleted chats row plus one active chat row");
		assert.equal(rowsHtml.split("deleted chats").length - 1, 2, "title attribute and visible label for one combined row");
		assert.ok(html.includes("15m"), "sums deleted chat durations (8m + 7m + 0m)");
		assert.ok(rowsHtml.indexOf("deleted chats") < rowsHtml.indexOf("Linear algebra"), "re-sorts combined row above smaller active chat");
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

	it("keeps range switch visible when study time is zero but metacognition has data, and hides it when both are empty", () => {
		const withMeta = render({
			summary: summary({
				cards: { todayMs: 0, weekMs: 0, totalMs: 0 },
				range: { key: "week", perChat: [], hours: new Array(24).fill(0) },
				metacognition: {
					calibration: {
						sampleCount: 2,
						minSamplesRequired: 5,
						dontKnowExcludedCount: 0,
						calibrationBias: null,
						expectedCalibrationError: null,
						verdict: "insufficient_data",
						summaryText: "Need more checks.",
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
					blindSpots: { totalCount: 0, repairedCount: 0, openCount: 0, items: [] },
				},
			}),
		});
		assert.ok(withMeta.includes('data-testid="study-range-switch"'), "range switch stays visible for metacognition-only data");
		assert.ok(withMeta.includes('data-testid="study-metacognition"'));

		const emptyAll = render({
			summary: summary({
				cards: { todayMs: 0, weekMs: 0, totalMs: 0 },
				range: { key: "week", perChat: [], hours: new Array(24).fill(0) },
				metacognition: undefined,
			}),
		});
		assert.ok(!emptyAll.includes('data-testid="study-range-switch"'), "range switch hides when both time and metacognition are empty");
	});

	it("renders truly proportional time-by-chat segments based on session duration", () => {
		const html = render({
			titles: new Map([
				["c1", "Heavy session"],
				["c2", "Short check"],
			]),
			summary: summary({
				range: {
					key: "week",
					perChat: [
						{ chatId: "c1", ms: 90 * MIN },
						{ chatId: "c2", ms: 10 * MIN },
					],
					hours: new Array(24).fill(0),
				},
			}),
		});
		assert.ok(html.includes('data-testid="study-per-chat-distribution"'));
		assert.ok(html.includes("width:90%"), "dominant chat segment reflects 90% share");
		assert.ok(html.includes("width:10%"), "small chat segment reflects 10% share");
		assert.ok(html.includes("90%"), "dominant chat displays 90%");
		assert.ok(html.includes("10%"), "small chat displays 10%");
	});

	it("renders proportional autonomy bar, calibration confidence/sample counts, un-clamped bias scale, and overflow blind-spot note", () => {
		const html = render({
			summary: summary({
				metacognition: {
					calibration: {
						sampleCount: 8,
						minSamplesRequired: 5,
						dontKnowExcludedCount: 0,
						calibrationBias: 45,
						expectedCalibrationError: 22.4,
						verdict: "overconfident",
						summaryText: "Strongly overestimating certainty.",
						buckets: [
							{ id: "low", label: "Low (0–49%)", minConfidence: 0, maxConfidence: 49, count: 0, avgConfidence: null, accuracy: null },
							{ id: "medium", label: "Medium (50–69%)", minConfidence: 50, maxConfidence: 69, count: 2, avgConfidence: 60, accuracy: 50 },
							{ id: "high", label: "High (70–79%)", minConfidence: 70, maxConfidence: 79, count: 0, avgConfidence: null, accuracy: null },
							{ id: "certain", label: "Very sure (80–100%)", minConfidence: 80, maxConfidence: 100, count: 6, avgConfidence: 95, accuracy: 50 },
						],
					},
					autonomy: {
						totalChecks: 10,
						autonomousCount: 6,
						guidedCount: 3,
						hintDependentCount: 1,
						autonomousRate: 60,
						guidedRate: 30,
						hintDependentRate: 10,
					},
					blindSpots: {
						totalCount: 5,
						repairedCount: 0,
						openCount: 5,
						items: Array.from({ length: 5 }, (_, i) => ({
							nodeId: `n_${i + 1}`,
							name: `Concept ${i + 1}`,
							statement: `Statement ${i + 1}`,
							occurredAt: "2026-10-01T12:00:00Z",
							confidence: 90,
							status: "open" as const,
							repairedAt: null,
						})),
					},
				},
			}),
		});
		assert.ok(html.includes('data-testid="study-autonomy-bar"'));
		assert.ok(html.includes("6 solo (60%)"));
		assert.ok(html.includes("3 guided (30%)"));
		assert.ok(html.includes("1 hints (10%)"));
		const pieCirc = 2 * Math.PI * 56;
		assert.ok(html.includes(`stroke-dasharray="${0.6 * pieCirc} ${pieCirc}"`), "renders 60% solo pie arc");
		assert.ok(html.includes(`stroke-dasharray="${0.3 * pieCirc} ${pieCirc}"`), "renders 30% guided pie arc");
		assert.ok(html.includes(`stroke-dasharray="${0.1 * pieCirc} ${pieCirc}"`), "renders 10% hints pie arc");
		assert.ok(html.includes("-50%") && html.includes("+50%"), "scale expands beyond ±30% for +45% bias");
		assert.ok(html.includes("Stated") && html.includes("Actual"), "shows Stated vs Actual columns");
		assert.ok(html.includes("95%") && html.includes("50%"), "shows stated confidence and actual accuracy");
		assert.ok(html.includes("8 rated checks"), "shows overall sample count");
		assert.ok(html.includes("Expected calibration error: 22%"), "preserves ECE in tooltip");
		assert.ok(html.includes("+1 more recorded"), "indicates hidden blind spots beyond top 4");
	});
});
