import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { useScopeEligibility } from "../components/assessment-shared.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { ColdAssessmentView } from "../components/cold-assessment-view.tsx";
import { TeachBackView } from "../components/teach-back-view.tsx";
import type { ClientColdAssessment, ClientTeachBack } from "../src/core/index.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { React, window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
dom.window.requestAnimationFrame = (callback) => setTimeout(callback, 0) as unknown as number;

const assessment: ClientColdAssessment = {
 id: "a", title: "Assessment", status: "in_progress", scope: { kind: "course", courseId: "c", label: "Course", nodeCount: 1 },
 questionCount: 1, createdAt: "2026-01-01", startedAt: "2026-01-01", submittedAt: null, elapsedSeconds: 0,
 questions: [{ id: "q", index: 0, kind: "open", prompt: "Question" }],
 responses: { q: { questionId: "q", answerText: "", thinking: "Saved thinking", confidence: null, dontKnow: false, updatedAt: "2026-01-01" } }, report: null,
};
const ready: ClientTeachBack = {
 id: "t", title: "Teach back", status: "ready_to_evaluate", scope: { kind: "lesson", chatId: "l", label: "Lesson" },
 prompt: "Explain", maxProbingTurns: 4, probingTurnCount: 0, createdAt: "2026-01-01", startedAt: "2026-01-01", completedAt: null,
 elapsedSeconds: 0, monologue: "Explanation", probingTurns: [], selfConfidence: null, report: null,
};

test("thinking with saved text can close and reopen in the standalone pane", async () => {
 const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
 try {
  await act(async () => root.render(<ColdAssessmentView initialAssessment={assessment} />));
  const exam = host.querySelector<HTMLElement>('[data-testid="cold-assessment-exam"]')!;
  assert.equal(exam.classList.contains("fixed"), false);
  const toggle = [...host.querySelectorAll("button")].find(button => button.textContent?.includes("Your thinking"))!;
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  await act(async () => toggle.click());
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(host.querySelector('[data-testid="cold-thinking-input"]'), null);
  await act(async () => toggle.click());
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.ok(host.querySelector('[data-testid="cold-thinking-input"]'));
 } finally { await act(async () => root.unmount()); host.remove(); }
});

test("evaluation failure is visible on the rating screen", async () => {
 const originalFetch = globalThis.fetch;
 globalThis.fetch = async (input) => String(input).includes("/evaluate") ? Response.json({ error: "Evaluation failed" }, { status: 500 }) : Response.json({ settings: { version: 1 } });
 const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
 try {
  await act(async () => root.render(<TeachBackView initialTeachBack={ready} />));
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="skip-rating-evaluate-btn"]')!.click());
  assert.equal(host.querySelector('[role="alert"]')?.textContent, "Evaluation failed");
  assert.ok(host.querySelector('[data-testid="skip-rating-evaluate-btn"]'));
 } finally { await act(async () => root.unmount()); host.remove(); globalThis.fetch = originalFetch; }
});

test("eligibility exposes only successful data for the current URL", async () => {
	const originalFetch = globalThis.fetch;
	const requests = new Map<string, (response: Response) => void>();
	globalThis.fetch = (input) => new Promise((resolve) => requests.set(String(input), resolve));
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const renders: Array<{ url: string | null; eligible: boolean; recent: string[] }> = [];
	let reconnect: () => void = () => {};
	const connect = (): NotifySource => ({
		close() {},
		onOpen(callback) { reconnect = callback; },
		onEvent() {},
	});

	function Eligibility({ url }: { url: string | null }) {
		const state = useScopeEligibility<{ eligible: boolean }, string>({
			url,
			fallbackLabel: "Scope",
			errorMessage: "Eligibility unavailable",
			changeEvent: "assessments-changed",
		});
		useLayoutEffect(() => {
			renders.push({ url, eligible: state.eligibility?.eligible ?? false, recent: state.recent });
		});
		return <output>{state.error ?? state.scopeLabel}</output>;
	}

	const render = (url: string | null) => act(async () => root.render(
		<ServerEventsProvider connect={connect}><Eligibility url={url} /></ServerEventsProvider>,
	));
	const succeed = (url: string) => act(async () => requests.get(url)?.(Response.json({
		scopeLabel: url, eligibility: { eligible: true }, recent: ["Previous attempt"],
	})));
	const fail = (url: string) => act(async () => requests.get(url)?.(new Response(null, { status: 500 })));

	try {
		await render("/first");
		await succeed("/first");
		assert.deepEqual(renders.at(-1), { url: "/first", eligible: true, recent: ["Previous attempt"] });

		await render("/second");
		await fail("/second");
		assert.ok(renders.filter(({ url }) => url === "/second").every(({ eligible, recent }) => !eligible && recent.length === 0));
		assert.equal(host.textContent, "Eligibility unavailable");

		await render("/first");
		await succeed("/first");
		await act(async () => reconnect());
		await fail("/first");
		assert.deepEqual(renders.at(-1), { url: "/first", eligible: false, recent: [] });

		await act(async () => reconnect());
		await succeed("/first");
		await render(null);
		assert.deepEqual(renders.at(-1), { url: null, eligible: false, recent: [] });
		assert.equal(host.textContent, "Scope");
		const beforeReturning = renders.length;
		await render("/first");
		assert.deepEqual(renders[beforeReturning], { url: "/first", eligible: false, recent: [] });
	} finally {
		await act(async () => root.unmount());
		host.remove();
		globalThis.fetch = originalFetch;
	}
});
