import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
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
