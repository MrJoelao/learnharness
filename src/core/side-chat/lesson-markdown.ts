import type { ToolResultMessage } from "@earendil-works/pi-ai";
import { answeredOptionLetters } from "../answer-presentation.ts";
import { widgetValueText } from "../widget-answer.ts";
import { displayedOptionLetter, questionDisplayOptions, type QuestionAnswerData } from "../question-core.ts";
import { toolQuestionKind } from "../pending.ts";
import { parseQuestionInput } from "../tool-parts.ts";
import { readPluginQuestionAnswer, readPluginQuestionCancellation } from "../plugin-questions.ts";
import type { SidePluginQuestion } from "./segments.ts";

const QUIZ_HEADINGS: ReadonlyMap<string, string> = new Map([
	["probe", "Probe"],
	["recall", "Recall question"],
	["explain", "Explain question"],
	["ask_user_question", "Question to the learner"],
	["widget_check", "Widget question"],
]);

function quizHeading(answer: QuestionAnswerData, tool: string): string {
	return QUIZ_HEADINGS.get(tool) ?? (answer.questionType === "predict" ? "Prediction question" : "Check question");
}

function trimmedText(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

function answeredOptionsMarkdown(answer: QuestionAnswerData, input: Record<string, unknown> | undefined, isQuiz: boolean): string[] {
	if (!answer.options || answer.options.length === 0) return [];
	const chosen = new Set((answer.answers ?? []).map((a) => a.index));
	const correct = new Set(answer.correctIndices ?? []);
	const letters = answeredOptionLetters(answer, input);
	return [
		answer.options
			.map((o) => {
				const marks = [isQuiz && correct.has(o.index) ? "correct" : "", chosen.has(o.index) ? "chosen by the learner" : ""].filter(Boolean);
				const letter = letters.get(o.index);
				return `- ${letter ? `${letter}. ` : ""}${o.label}${marks.length > 0 ? ` *(${marks.join(", ")})*` : ""}`;
			})
			.join("\n"),
	];
}

function learnerResponseLines(answer: QuestionAnswerData): string[] {
	const lines: string[] = [];
	if (answer.other) lines.push(`The learner wrote their own option: "${answer.other}"`);
	if (answer.text) lines.push(`The learner answered: "${answer.text}"`);
	if (answer.widget) lines.push(`The learner submitted: "${answer.widget.summary.trim() || "(no summary)"}" (value: ${widgetValueText(answer.widget.value)})`);
	if (answer.dontKnow) lines.push("The learner answered \"I don't know\".");
	return lines;
}

function verdictLines(answer: QuestionAnswerData, isQuiz: boolean): string[] {
	const graded = (isQuiz || answer.kind === "widget") && !answer.dontKnow && typeof answer.correct === "boolean";
	const lines = graded ? [`Verdict: ${answer.correct ? "correct" : "incorrect"}.`] : [];
	if (typeof answer.confidence === "number") lines.push(`The learner's stated confidence: ${answer.confidence}%.`);
	const thinking = trimmedText(answer.thinking ?? answer.note);
	if (thinking) lines.push(`*The learner's notes:* ${thinking}`);
	return lines;
}

function revealedLines(answer: QuestionAnswerData): string[] {
	const lines: string[] = [];
	if (answer.explanation) lines.push(`**Explanation shown to the learner:** ${answer.explanation}`);
	if (answer.committed) lines.push(`**The teacher's committed answer, shown to the learner:** ${answer.committed}`);
	return lines;
}

/** An ANSWERED question in full: options with the key, the learner's
 *  answer, the verdict and the explanation/committed answer. */
export function answeredQuestionMarkdown(result: ToolResultMessage, input: Record<string, unknown> | undefined): string | null {
	const answer = result.details as QuestionAnswerData | undefined;
	if (!answer || typeof answer !== "object" || typeof answer.questionText !== "string") return null;
	const lines: string[] = [`### ${quizHeading(answer, result.toolName)} (answered)`];
	const readingThinking = trimmedText(answer.readingThinking);
	if (readingThinking) lines.push(`*The learner's notes while reading, before this question:* ${readingThinking}`);
	lines.push(`**Q:** ${answer.questionText}`);
	const details = trimmedText(input?.details);
	if (details) lines.push(details);
	if (answer.dismissed) return [...lines, "The learner skipped this question."].join("\n\n");
	const isQuiz = answer.kind === "quiz";
	lines.push(...answeredOptionsMarkdown(answer, input, isQuiz), ...learnerResponseLines(answer), ...verdictLines(answer, isQuiz), ...revealedLines(answer));
	return lines.join("\n\n");
}

const OPEN_HEADING = "### OPEN question — the learner has not answered it yet (its answer key is hidden from you)";
const BLOCKED_HEADING = "### UNAVAILABLE question — native continuation is unavailable (its answer key is hidden from you)";

function openOptionsMarkdown(tool: string, input: unknown, toolCallId: string): string | null {
	// Saved calls can contain encoded fields (e.g. multiSelect: "true").
	// Interpret the options and selection mode exactly as the dock does.
	const parsed = parseQuestionInput(tool, input);
	if (!parsed || !("options" in parsed)) return null;
	const { options, optionOrder } = questionDisplayOptions(parsed.options, toolQuestionKind(tool), parsed.multiSelect === true, toolCallId);
	if (options.length === 0) return null;
	return options.map((o, index) => {
		const letter = displayedOptionLetter(optionOrder, index + 1);
		return letter ? `- ${letter}. ${o.label}` : `${index + 1}. ${o.label}`;
	}).join("\n");
}

/** An OPEN question: the learner-visible half only — never the key. */
export function openQuestionMarkdown(tool: string, input: unknown, toolCallId: string, blocked = false): string | null {
	if (!input || typeof input !== "object") return null;
	const args = input as Record<string, unknown>;
	const question = trimmedText(args.question);
	if (!question) return null;
	const lines = [blocked ? BLOCKED_HEADING : OPEN_HEADING, `**Q:** ${question}`];
	const details = trimmedText(args.details);
	if (details) lines.push(details);
	const options = tool !== "explain" && tool !== "recall" ? openOptionsMarkdown(tool, input, toolCallId) : null;
	if (options) lines.push(options);
	return lines.join("\n\n");
}

/** The plugin renderer's answer and grading are opaque, even after submission.
 * The helper gets only the host's common prompt and plain-text Thinking. */
export function sidePluginQuestionMarkdown(question: SidePluginQuestion): string | null {
	if (question.annotation.status !== "posed") return null;
	const snapshot = question.annotation.snapshot;
	if (!question.result) return openQuestionMarkdown("recall", { question: snapshot.input.question }, question.occurrence.toolCallId, question.blocked);
	const lines = ["### Question (answered)", `**Q:** ${snapshot.input.question}`];
	const details = question.result.role === "toolResult" ? question.result.details : undefined;
	if (readPluginQuestionCancellation(details, snapshot)) {
		lines.push("The learner skipped this question.");
	} else {
		const answer = readPluginQuestionAnswer(details, snapshot);
		const readingThinking = trimmedText(answer?.readingThinking);
		const thinking = trimmedText(answer?.thinking);
		if (readingThinking) lines.push(`*The learner's notes while reading, before this question:* ${readingThinking}`);
		if (thinking) lines.push(`*The learner's notes:* ${thinking}`);
	}
	return lines.join("\n\n");
}

/** The practice pose: statement only. Open ⇔ it is the active problem. */
export function problemMarkdown(args: { statement?: unknown } | undefined, open: boolean, blocked = false): string | null {
	const statement = trimmedText(args?.statement);
	if (!statement) return null;
	if (blocked) return `### UNAVAILABLE problem — native continuation is unavailable (its solution is hidden from you)\n\n${statement}`;
	return open
		? `### OPEN problem — the learner is working on it now (its solution is hidden from you)\n\n${statement}`
		: `### Problem\n\n${statement}`;
}

/** The learner's free-form notes on the active practice problem. */
export function practiceThinkingMarkdown(details: unknown): string | null {
	const { text, widgetAnswer: widget } = (details ?? {}) as { text?: unknown; widgetAnswer?: { value?: unknown; summary?: unknown } };
	const lines = [
		...(widget && typeof widget.summary === "string" ? [`The learner submitted through the problem's widget: ${widget.summary.trim() || "(no summary)"}`, `Widget value: ${JSON.stringify(widget.value)}`] : []),
		...(trimmedText(text) ? [trimmedText(text)] : []),
	];
	return lines.length ? `### Learner (notes on the problem)\n\n${lines.join("\n\n")}` : null;
}
