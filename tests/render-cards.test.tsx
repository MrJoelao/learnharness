/**
 * Render smoke tests — the lesson from the v2 bugs: protocol tests don't see
 * rendering. These render the interaction cards to static HTML and assert on
 * the output. No DOM needed (react-dom/server).
 *
 * tsx note: tsx ignores tsconfig's `jsx` field and uses the CLASSIC JSX
 * transform (React.createElement), so `React` must be a resolvable global.
 * The shim below provides it; Vite/Next use the automatic runtime and don't
 * care.
 */

import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { QuestionDock } from "../components/question-dock.tsx";
import { ProbeDoneCard } from "../components/artifacts/probe-done-card.tsx";
import { DispatchCard } from "../components/artifacts/dispatch-card.tsx";
import { JobsContext } from "../components/jobs-context.ts";
import { ChatActionsContext } from "../components/chat.tsx";
import type { JobRecord } from "../src/core/contracts.ts";
import { AnsweredCard } from "../components/answered-card.tsx";
import {
	buildAnswer,
	dismissedAnswer,
	normalizeOptions,
	questionDisplayOptions,
	resolveCorrect,
	questionNeedsReveal,
	type QuestionData,
} from "../src/core/question-core.ts";

const quizInput = {
	question: "Which planet is closest to the sun?",
	options: [{ label: "Venus" }, { label: "Mercury" }, { label: "Mars" }],
	correctAnswer: "Mercury",
	explanation: "Mercury is the innermost planet.",
};

function quizQD(): QuestionData {
	const options = normalizeOptions(quizInput.options);
	return {
		id: "q1",
		kind: "quiz",
		question: quizInput.question,
		mode: "single-select",
		options,
		correctIndices: resolveCorrect(quizInput.correctAnswer, options).indices,
		explanation: quizInput.explanation,
		createdAt: new Date().toISOString(),
	};
}

function askQD(): QuestionData {
	const options = normalizeOptions([{ label: "Very" }, { label: "Somewhat" }]);
	return {
		id: "a1",
		kind: "ask",
		question: "How confident are you?",
		mode: "single-select",
		options,
		createdAt: new Date().toISOString(),
	};
}

function renderDock(props: {
	toolName: "quiz" | "probe" | "ask_user_question" | "explain" | "recall";
	toolCallId: string;
	input: never;
	onSubmit?: () => void;
}) {
	// expanded=true renders the full form (the collapsed bar is covered by the
	// QuestionDockBar test below). No scroll context needed — the DockOverlay
	// in the chat view owns that.
	return renderToStaticMarkup(
		<QuestionDock {...props} expanded={true} onExpand={() => {}} onSubmit={props.onSubmit ?? (() => {})} />,
	);
}

describe("question submission draft restoration", () => {
	const draft = {
		selection: { selected: new Set([0]), otherSelected: true, dontKnow: false },
		thinking: "preserved reasoning",
		other: "preserved custom answer",
		text: "preserved free-text answer",
		confidenceIndex: 4,
	};

	it("restores a quiz selection, thinking, and confidence when its form remounts", () => {
		const html = renderToStaticMarkup(<QuestionDock toolName="quiz" toolCallId="q1" input={quizInput} expanded onExpand={() => {}} onSubmit={() => {}} initialDraft={draft} />);
		assert.match(html, /role="radio" aria-checked="true" data-kbdrow="0"/);
		assert.ok(html.includes("preserved reasoning"));
		assert.ok(html.includes("90%"));
	});

	it("restores an ask's custom answer and a free-text answer", () => {
		const custom = renderToStaticMarkup(<QuestionDock toolName="ask_user_question" toolCallId="ask1" input={{ question: "Fixture?", options: [{ label: "Listed answer" }, { label: "Another answer" }], multiSelect: true }} expanded onExpand={() => {}} onSubmit={() => {}} initialDraft={draft} />);
		assert.match(custom, /role="textbox"[^>]*aria-multiline="false"[^>]*>preserved custom answer<\/div>/);
		assert.match(custom, /aria-checked="true" data-testid="other-option"/);
		const text = renderToStaticMarkup(<QuestionDock toolName="ask_user_question" toolCallId="ask2" input={{ question: "Fixture?" }} expanded onExpand={() => {}} onSubmit={() => {}} initialDraft={draft} />);
		assert.ok(text.includes("preserved free-text answer"));
	});
});

describe("DispatchCard — the BYOK refusal tone (owner, 2026-09-22)", () => {
	const job = (over: Partial<JobRecord>): JobRecord => ({
		id: "j1",
		kind: "research",
		chatId: "c1",
		toolCallId: "t1",
		status: "error",
		activity: "",
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		...over,
	});
	const inJobs = (jobs: JobRecord[]) => (
		<JobsContext.Provider value={jobs}>
			<ChatActionsContext.Provider
				value={{ chatId: "c1", syncFromServer: async () => {}, sendText: () => {}, openSetup: () => {} }}
			>
				<DispatchCard toolCallId="t1" kind="research" />
			</ChatActionsContext.Provider>
		</JobsContext.Provider>
	);

	it("a models-refused job is INFO: quiet card, 'needs model setup', deep-link to the dialog", () => {
		const html = renderToStaticMarkup(
			inJobs([job({ error: "No model configured — set up your models first (missing: cheap)" })]),
		);
		assert.ok(html.includes('data-testid="dispatch-refused"'));
		assert.ok(html.includes("needs model setup"));
		assert.ok(html.includes('data-testid="dispatch-setup-link"'));
		assert.ok(html.includes("Set up models"));
		assert.ok(!html.includes("failed"));
		assert.ok(!html.includes("text-error"));
	});

	it("a key-refused job is INFO: 'needs a provider key', 'Add a key' (zero-keys wave, 66dbea9)", () => {
		const html = renderToStaticMarkup(
			inJobs([job({ error: "No OpenRouter key is set — add one in Settings → Providers" })]),
		);
		assert.ok(html.includes('data-testid="dispatch-refused"'));
		assert.ok(html.includes("needs a provider key"));
		assert.ok(html.includes("Add a key"));
		assert.ok(html.includes('data-testid="dispatch-setup-link"'));
		assert.ok(!html.includes("failed"));
	});

	it("a real failure keeps the honest red failure", () => {
		const html = renderToStaticMarkup(inJobs([job({ error: "FAILED: headless crashed" })]));
		assert.ok(html.includes('data-testid="dispatch-settled"'));
		assert.ok(html.includes("failed"));
		assert.ok(html.includes("text-error"));
		assert.ok(!html.includes("dispatch-refused"));
	});

});

describe("render smoke tests", () => {

	it("QuizCard never leaks the explanation or the correct answer before submit", () => {
		const html = renderDock({ toolName: "quiz", toolCallId: "q1", input: quizInput as never });
		assert.ok(!html.includes("innermost"), "explanation must not render pre-answer");
	});



	it("a malformed question input renders the quiet fallback, never a crash", () => {
		// The seam rule (tool-parts.ts): the dock PARSES the model-authored
		// input instead of casting it — the live crash shape (options as a
		// JSON string) must render the fallback, not die on .map.
		const html = renderDock({
			toolName: "quiz",
			toolCallId: "bad",
			input: { question: "q?", options: JSON.stringify([{ label: "a" }, { label: "b" }]) } as never,
		});
		assert.ok(html.includes('data-testid="malformed-question"'));
		assert.match(html, /malformed/);
	});



	it("AnsweredCard grades quiz answers (✓/✗ + explanation)", () => {
		const answer = buildAnswer(quizQD(), { values: ["Venus"] });
		const html = renderToStaticMarkup(<AnsweredCard answer={answer} />);
		assert.match(html, /incorrect/);
		// Tucked for ALL questions (owner, 2026-10-07): the explanation sits
		// behind the Why toggle — never center stage.
		assert.ok(html.includes("tucked-explanation"), "the Why toggle mounts");
		assert.ok(!html.includes("innermost"), "explanation hidden until opened");
		// Glyph-shaped SVG marks (owner preference) — pinned via data-mark.
		assert.ok(html.includes('data-mark="check"') && html.includes('data-mark="x"'));
	});


	it("AnsweredCard hides the rail where no confidence exists (IDK, older records)", () => {
		const idk = buildAnswer(quizQD(), { values: [], dontKnow: true });
		const idkHtml = renderToStaticMarkup(<AnsweredCard answer={idk} />);
		assert.ok(!idkHtml.includes("answered-confidence"), "IDK sent no confidence");

		const ask = buildAnswer(askQD(), { other: "Shaky" });
		const askHtml = renderToStaticMarkup(<AnsweredCard answer={ask} />);
		assert.ok(!askHtml.includes("answered-confidence"), "ask never had one");
	});



	it("AnsweredCard does NOT grade ask answers", () => {
		const qd: QuestionData = {
			id: "a1",
			kind: "ask",
			question: "How confident are you?",
			mode: "single-select",
			options: normalizeOptions([{ label: "Very" }, { label: "Somewhat" }]),
			createdAt: new Date().toISOString(),
		};
		const answer = buildAnswer(qd, { values: ["Somewhat"] });
		const html = renderToStaticMarkup(<AnsweredCard answer={answer} />);
		assert.ok(!html.includes("incorrect") && !html.includes('data-mark="x"'), "ask answers never get quiz grading UI");
		assert.match(html, /Somewhat/);
	});

	it("renders a dismissed quiz as a collapsed question without answer UI", () => {
		const input = { ...quizInput, question: "Which planet is **closest**?", details: "Compare $x^2$." };
		const toolCallId = "q1";
		const answer = { ...dismissedAnswer("quiz", input.question), readingThinking: "A saved deliberation" };
		const html = renderToStaticMarkup(<AnsweredCard answer={answer} input={input} toolName="probe" toolCallId={toolCallId} />);
		const { document } = parseHTML(html);
		const card = document.querySelector('details[data-testid="dismissed-question-card"]')!;
		assert.ok(card);
		assert.equal(card.hasAttribute("open"), false);
		assert.equal(card.querySelector("summary")?.textContent, "ProbeDismissed");
		assert.equal(card.querySelector("strong")?.textContent, "closest");
		assert.ok(card.querySelector(".katex"), "preserves the prompt's Markdown details");
		const labels = [...card.querySelectorAll("[data-answered-option-label]")].map(node => node.textContent);
		assert.deepEqual(labels, questionDisplayOptions(input.options, "quiz", false, toolCallId).options.map(option => option.label));
		assert.ok(card.querySelector('[data-testid="tucked-explanation"] button'));
		assert.doesNotMatch(html, /A saved deliberation|answered-confidence|data-mark=|aria-checked|border-primary|didn.t know|Mercury is the innermost/);
	});

	it("labels a don't-know answer with a muted badge, and a dismissal with only the neutral Dismissed one", () => {
		const badges = (answer: Parameters<typeof AnsweredCard>[0]["answer"]) => {
			const { document } = parseHTML(renderToStaticMarkup(<AnsweredCard answer={answer} />));
			return [...document.querySelectorAll<HTMLElement>('[data-slot="status-badge"]')]
				.map(badge => [badge.textContent, badge.style.color, !!badge.closest("summary")]);
		};
		const question: QuestionData = {
			id: "badge-question", kind: "quiz", question: "Which answer?", mode: "single-select",
			options: [{ label: "A", value: "a" }, { label: "B", value: "b" }], correctIndices: [1], createdAt: "2026-11-06T00:00:00.000Z",
		};
		const unsure = buildAnswer(question, { dontKnow: true });
		assert.deepEqual(badges(unsure), [["Didn't know", "var(--muted-foreground)", false]]);
		assert.deepEqual(badges({ ...unsure, dismissed: true }), [["Dismissed", "var(--muted-foreground)", true]]);
	});

	it("falls back to the saved prompt for a legacy dismissal with unreadable input", () => {
		const html = renderToStaticMarkup(<AnsweredCard answer={dismissedAnswer("explain", "A saved **recall** prompt")} input={{ correctAnswer: "not a posed question" }} toolName="recall" />);
		assert.equal(parseHTML(html).document.querySelector("strong")?.textContent, "recall");
		assert.doesNotMatch(html, /not a posed question|tucked-answer/);
	});

	it("does not offer the committed Answer for a dismissed recall", () => {
		const html = renderToStaticMarkup(<AnsweredCard answer={dismissedAnswer("explain", "A saved recall prompt")}
			input={{ question: "Why?", correctAnswer: "Private reference." }} toolName="recall" />);
		assert.doesNotMatch(html, /Private reference|tucked-answer/);
	});

	for (const kind of ["ask", "explain"] as const) it(`puts an option-less ${kind} response on the learner rail without quotes`, () => {
		const text = "First line\n  second line";
		const answer = { ...dismissedAnswer(kind, "Why?"), dismissed: false, text, ...(kind === "explain" ? { committed: "The reference answer." } : {}) };
		const { document } = parseHTML(renderToStaticMarkup(<AnsweredCard answer={answer} />));
		const rail = document.querySelector('[data-testid="your-answer"]')!;
		assert.ok(rail.classList.contains("border-l-[calc(3ch-14px)]"));
		assert.equal(rail.querySelector(".whitespace-pre-wrap")?.textContent, text);
		assert.equal(rail.textContent, `Your answer${text}`);
		assert.equal(rail.querySelector("button"), null);
		assert.equal(document.querySelector('[data-testid="your-thinking"]'), null);
		assert.equal(!!document.querySelector('[data-testid="tucked-answer"]'), kind === "explain");
	});

	it("keeps image-only free-form answers on the answer rail", () => {
		const answer = { ...dismissedAnswer("ask", "Draw it."), dismissed: false, images: { answer: [{ type: "image" as const, mimeType: "image/png", data: "Zml4dHVyZQ==" }] } };
		const { document } = parseHTML(renderToStaticMarkup(<AnsweredCard answer={answer} />));
		const images = [...document.querySelectorAll("img")];
		assert.equal(images.length, 1);
		assert.equal(images[0]?.closest('[data-testid="your-answer"]')?.textContent, "Your answer");
		assert.equal(images[0]?.getAttribute("src"), "data:image/png;base64,Zml4dHVyZQ==");
	});
});

describe("math rendering (streamdown + KaTeX)", () => {

	it("renders display math ($$ fenced on own lines — the transform's target form)", () => {
		const html = renderToStaticMarkup(<MessageResponse>{"$$\n\\int_0^1 x^2\\,dx = \\tfrac{1}{3}\n$$"}</MessageResponse>);
		assert.ok(html.includes("katex-display"), "fenced display math should render as display KaTeX");
	});

	it("quiz cards render math in question, options, and explanation", () => {
		const mathQuiz = {
			question: "What is $\\frac{dy}{dx}$ of $y = x^2$?",
			options: [{ label: "$2x$" }, { label: "$x^2$" }, { label: "$x$" }],
			correctAnswer: "$2x$",
			explanation: "The power rule gives $\\frac{dy}{dx} = 2x$.",
		};
		const pendingHtml = renderDock({ toolName: "quiz", toolCallId: "m1", input: mathQuiz as never });
		assert.ok(pendingHtml.includes("katex"), "pending dock: question/options math renders");

		const options = normalizeOptions(mathQuiz.options);
		const qd: QuestionData = {
			id: "m1",
			kind: "quiz",
			question: mathQuiz.question,
			mode: "single-select",
			options,
			correctIndices: resolveCorrect(mathQuiz.correctAnswer, options).indices,
			explanation: mathQuiz.explanation,
			createdAt: new Date().toISOString(),
		};
		const answeredHtml = renderToStaticMarkup(
			<AnsweredCard answer={buildAnswer(qd, { values: ["$2x$"] })} />,
		);
		assert.ok(answeredHtml.includes("katex"), "answered card: option/explanation math renders");
	});
});

describe("teach-check reveal (W5 phase separation)", () => {

	it("renders math in the collapsed teach-check teaser", () => {
		const html = renderToStaticMarkup(
			<QuestionDock
				toolName="quiz"
				toolCallId="math-teaser"
				input={{
					...quizInput,
					question: String.raw`A gas occupies
\(4.0\,\text{L}\) at \(3.0\,\text{atm}\) and \(400\,\text{K}\). The temperature is
changed and the final volume must be calculated from the combined gas law.`,
				} as never}
				expanded={false}
				reveal
				onExpand={() => {}}
				onSubmit={() => {}}
			/>,
		);
		const bar = html.match(/<button[^>]*data-testid="teach-check-reveal"[\s\S]*?<\/button>/)?.[0];
		assert.ok(bar, "the collapsed check invitation is rendered");
		assert.ok(bar.includes('class="katex"'), "math in the teaser renders through KaTeX");
		assert.ok(!bar.includes("textL") && !bar.includes("textatm"), "LaTeX commands are not shown as plain text");
		assert.ok(bar.includes("whitespace-nowrap"), "the teaser prevents rendered text from wrapping");
		assert.ok(bar.includes("data-preview-line") && !bar.includes("text-ellipsis"), "the measured line uses one explicit continuation marker, not a second CSS ellipsis");
		assert.ok(!bar.includes("<br"), "source newlines are flattened rather than rendered as forced line breaks");
	});


});

// ─── probe-done card (the malformed-assessment crash) ─────────────────────
// The live bug: the model stringified `assessment` (a rejected input), and
// the card's input-preview fallback trusted the shape — strands died. The
// preview now reads only pending inputs; an errored part renders the quiet
// retry note.
describe("probe-done card", () => {
	const validAssessment = {
		strands: [
			{ strand: "modal logic basics", assessment: "Floor: solid intuition; ceiling: notation." },
			{ strand: "indexical 'actual'", assessment: "Genuine floor — prior exposure likely." },
		],
		summary: "Bracketed: teach the symbols on the intuition he has.",
	};

	it("renders the strand-by-strand assessment — the CALL is its home (context diet 2026-10-09)", () => {
		const html = renderToStaticMarkup(
			<ProbeDoneCard
				part={{ state: "output-available", input: { assessment: validAssessment }, output: { ok: true } } as never}
			/>,
		);
		assert.ok(html.includes('data-testid="probe-done-card"'));
		assert.match(html, /modal logic basics/);
		assert.match(html, /indexical &#x27;actual&#x27;|indexical 'actual'/);
		assert.match(html, /Bracketed/);
		// An ok output alone (the pre-diet echo shape) renders the quiet
		// fallback, never strands: the assessment no longer rides the result.
		const echoless = renderToStaticMarkup(
			<ProbeDoneCard part={{ state: "output-available", output: { ok: true } } as never} />,
		);
		assert.match(echoless, /Writing the assessment…/);
		assert.ok(!echoless.includes("modal logic basics"), "no assessment echo in the result");
	});

	it("previews the assessment from a PENDING (validated) input", () => {
		const html = renderToStaticMarkup(
			<ProbeDoneCard part={{ state: "input-available", input: { assessment: validAssessment } } as never} />,
		);
		assert.match(html, /modal logic basics/);
	});

	it("renders math in the strand, assessment, and summary", () => {
		const html = renderToStaticMarkup(
			<ProbeDoneCard part={{ state: "output-available", input: { assessment: {
				strands: [{ strand: "Compare $x$", assessment: "Understands $y$" }],
				summary: "Review\n\n$$\nz=1\n$$",
			} }, output: { ok: true } }} />,
		);
		assert.equal((html.match(/class="katex"/g) ?? []).length, 3);
		assert.ok(html.includes("katex-display"), "display math in the summary renders as display math");
		assert.match(html, /Compare/);
		assert.match(html, /Understands/);
		assert.match(html, /Review/);
	});

	it("a REJECTED assessment (the stringified live shape) renders the retry note, never the garbage", () => {
		// The exact live crash: assessment arrived as a string, zod rejected
		// the call, the model retried — this dead part must not explode.
		const html = renderToStaticMarkup(
			<ProbeDoneCard
				part={{
					state: "output-error",
					errorText: "Validation failed",
					input: { assessment: "strands: [{\"strand\": ...stringified garbage" },
				} as never}
			/>,
		);
		assert.match(html, /malformed/);
		assert.match(html, /retried/);
		assert.ok(!html.includes("strands:"), "the rejected input never renders");
	});

	it("a mid-stream partial without strands renders the writing note, not a crash", () => {
		const html = renderToStaticMarkup(
			<ProbeDoneCard part={{ state: "input-streaming", input: { assessment: { summary: "…" } } } as never} />,
		);
		assert.match(html, /Writing the assessment/);
	});
});

// ─── the explain reveal (free-recall, owner 2026-09-27) ────────────────────

describe("AnsweredCard: the explain variant", () => {
	const explainQD = (): QuestionData => ({
		id: "e1",
		kind: "explain",
		question: "Explain why the null result matters.",
		mode: "text",
		options: [],
		committedAnswer: "It ruled out the luminiferous aether — a stationary aether predicts a fringe shift, and none was seen.",
		createdAt: new Date().toISOString(),
	});

	it("tucks the single committed Answer behind a collapsed disclosure, with no verdict chips", () => {
		const html = renderToStaticMarkup(<AnsweredCard answer={buildAnswer(explainQD(), { text: "Something about relativity?" })} />);
		assert.match(html, /Explain/, "labeled as the explain kind");
		assert.match(html, /aria-expanded="false"[^>]*>Answer</);
		assert.doesNotMatch(html, /The answer:|luminiferous aether|fringe shift|Why:/);
		assert.ok(!html.includes("incorrect") && !html.includes("correct</"), "no client grading");
		assert.ok(!html.includes('data-mark="x"') && !html.includes('data-mark="check"'));
	});

	it("does not offer a disclosure for absent or blank legacy commitments", () => {
		for (const committedAnswer of [undefined, " \n\t "]) {
			const qd = { ...explainQD(), committedAnswer };
			const html = renderToStaticMarkup(<AnsweredCard answer={buildAnswer(qd, { text: "Something about relativity?" })} />);
			assert.doesNotMatch(html, /tucked-answer/);
		}
	});

});

// ─── probe-phase naming (owner, 2026-10-09): the probe/recall rename —
//     both surfaces carry the tool's OWN name ────────────────────────────

// ─── the two roles in the UI (predict vs check, owner 2026-10-03) ─────────
// Predictions arrive OPEN before the teaching; checks arrive collapsed after
// it. The answered card tells them apart (eyebrow) and tucks a prediction's
// explanation (the teaching that follows IS the explanation) while a check's
// stays inline.
describe("predict vs check rendering", () => {


	it("a prediction answer SHOWS the verdict but TUCKS the explanation behind a toggle", () => {
		const qd: QuestionData = { ...quizQD(), questionType: "predict" };
		const answer = buildAnswer(qd, { values: ["Venus"] }); // wrong on purpose
		const html = renderToStaticMarkup(<AnsweredCard answer={answer} />);
		assert.ok(html.includes("Prediction"), "the eyebrow distinguishes the card");
		assert.ok(/incorrect|wrong|&times;|✗/i.test(html), "the verdict still shows (owner: predictions are graded)");
		assert.ok(!html.includes("Why:"), "the explanation is not center stage");
		assert.ok(html.includes("tucked-explanation"), "it sits behind the toggle");
	});

	it("a check answer tucks the explanation like every question (owner, 2026-10-07)", () => {
		const answer = buildAnswer(quizQD(), { values: ["Venus"] });
		const html = renderToStaticMarkup(<AnsweredCard answer={answer} />);
		assert.ok(html.includes("tucked-explanation"), "the prediction tuck is now universal");
		assert.ok(!html.includes("Why:"), "no inline explanation — behind the toggle");
	});

	it("the card shows only the in-card answer thinking, including legacy notes", () => {
		const withReading = buildAnswer(quizQD(), {
			values: ["Mercury"],
			thinking: "answering thought",
			readingThinking: "was unsure mid-paragraph",
		});
		const html = renderToStaticMarkup(<AnsweredCard answer={withReading} />);
		assert.doesNotMatch(html, /reading-thinking-block|was unsure mid-paragraph/, "the transcript owns the saved reading row");
		assert.ok(html.includes('data-testid="your-thinking-trigger"'), "the answer thinking stays inside the card");
		const legacy = { ...buildAnswer(quizQD(), { values: ["Mercury"] }), note: "a 2026-09 answer" };
		const legacyHtml = renderToStaticMarkup(<AnsweredCard answer={legacy} />);
		assert.ok(legacyHtml.includes("a 2026-09 answer") || legacyHtml.includes('data-testid="your-thinking-trigger"'), "records from before the rename still render");
	});
});

// ─── details + option descriptions render as markdown (owner, 2026-10-12) ──

describe("question context renders as markdown everywhere (owner, 2026-10-12)", () => {
	it("pending dock: ask option descriptions render LaTeX, not plain text", () => {
		const html = renderDock({
			toolName: "ask_user_question",
			toolCallId: "d1",
			input: {
				question: "Which tool?",
				options: [
					{ label: "Pencil", description: "Wood around $\\text{Pb}_x\\text{C}$ graphite — the classic $x^2$ choice." },
					{ label: "Pen" },
				],
			} as never,
		});
		// The description rides the same MessageResponse path as the label:
		// KaTeX spans render inside the option subtext.
		const katexCount = (html.match(/class="katex"/g) ?? []).length;
		assert.ok(katexCount >= 2, `option description math renders (got ${katexCount})`);
		assert.ok(!html.includes("$\\text"), "raw dollar delimiters do not leak as visible text");
	});

	it("settled ask card keeps the details line and option descriptions — retroactively from the persisted call", () => {
		const input = {
			question: "Which destination?",
			details: "Inline $a^2+b^2=c^2$ and display:\n$$\nE = mc^2\n$$",
			options: [
				{ label: "Classical", description: "Entropy $H(X)$ first." },
				{ label: "ML toolkit" },
			],
		};
		const qd: QuestionData = {
			id: "d2",
			kind: "ask",
			question: input.question,
			mode: "single-select",
			options: normalizeOptions(input.options),
			createdAt: new Date().toISOString(),
		};
		const answer = buildAnswer(qd, { values: ["Classical"] });
		const html = renderToStaticMarkup(<AnsweredCard answer={answer} input={input} />);
		const katexCount = (html.match(/class="katex"/g) ?? []).length;
		assert.ok(katexCount >= 3, `details (inline+display) + description math render (got ${katexCount})`);
		assert.match(html, /Entropy/, "the option description text is present");
		assert.ok(html.includes("katex-display"), "display math in the details line renders");
	});

	it("settled quiz card keeps the details line; quiz options stay description-less", () => {
		const input = {
			question: "Typical sets?",
			details: "Recall $2^{nH(X)}$ — the asymptotic equipartition bound.",
			options: [
				{ label: "$\\approx 2^{nH(X)}$", value: "a" },
				{ label: "$nH(X)$", value: "b" },
			],
			explanation: "AEP.",
			correctAnswer: "a",
		};
		const options = normalizeOptions(input.options);
		const qd: QuestionData = {
			id: "d3",
			kind: "quiz",
			question: input.question,
			mode: "single-select",
			options,
			correctIndices: resolveCorrect(input.correctAnswer, options).indices,
			explanation: input.explanation,
			createdAt: new Date().toISOString(),
		};
		const answer = buildAnswer(qd, { values: ["a"] });
		const html = renderToStaticMarkup(<AnsweredCard answer={answer} input={input} />);
		const katexCount = (html.match(/class="katex"/g) ?? []).length;
		assert.ok(katexCount >= 3, `details + option-label math renders (got ${katexCount})`);
		// Quiz options carry NO description field at all (owner ruling
		// 2026-09-26) — the desc map is ask-only and stays empty here.
		assert.ok(!html.includes("lh-prose block text-xs"), "no option-subtext slot on quiz rows");
	});

	it("legacy settled records (no input prop) render exactly as before", () => {
		const answer = buildAnswer(askQD(), { values: ["Very"] });
		const html = renderToStaticMarkup(<AnsweredCard answer={answer} />);
		assert.match(html, /Very/, "the card renders");
		assert.equal((html.match(/class="katex"/g) ?? []).length, 0, "no context slot appears from nothing");
		assert.ok(!html.includes("lh-prose block text-xs"), "no description slot without an ask input");
	});
});
