import { Type } from "typebox";
import type {
	AssessmentQuestion,
	AssessmentQuestionGrade,
	AssessmentQuestionKind,
	AssessmentResponse,
	AssessmentVerdict,
} from "../../core/contracts/assessment.ts";
import type { PracticeMissClass } from "../../core/contracts/memory.ts";
import type { PiEngine } from "../models.ts";
import { runSubmitAgent } from "./submit-agent.ts";

export interface ColdAssessmentGenerationTarget {
	index: number;
	topicLabel: string;
	propositions: Array<{ id: string; name: string; statement: string }>;
}

export interface GeneratedColdQuestion {
	index: number;
	kind: AssessmentQuestionKind;
	prompt: string;
	solutionOutline: string;
	widget?: {
		title: string;
		html: string;
		answerFormat: string;
		expectedAnswer?: string;
	};
}

const generateQuestionsSchema = Type.Object({
	questions: Type.Array(
		Type.Object({
			index: Type.Integer({ minimum: 0 }),
			kind: Type.Union([Type.Literal("open"), Type.Literal("widget_check")]),
			prompt: Type.String({ minLength: 10 }),
			solutionOutline: Type.String({ minLength: 5 }),
			widget: Type.Optional(
				Type.Object({
					title: Type.String({ minLength: 1 }),
					html: Type.String({ minLength: 20 }),
					answerFormat: Type.String({ minLength: 1 }),
					expectedAnswer: Type.Optional(Type.String()),
				}),
			),
		}),
		{ minItems: 1, maxItems: 12 },
	),
});

const gradeSubmissionSchema = Type.Object({
	grades: Type.Array(
		Type.Object({
			questionId: Type.String({ minLength: 1 }),
			verdict: Type.Union([
				Type.Literal("correct"),
				Type.Literal("partial"),
				Type.Literal("incorrect"),
				Type.Literal("dont_know"),
			]),
			explanation: Type.String({ minLength: 5 }),
			correctSolution: Type.String({ minLength: 5 }),
			missClass: Type.Union([
				Type.Literal("cue"),
				Type.Literal("discrimination"),
				Type.Literal("execution"),
				Type.Literal("careless"),
				Type.Literal("structural"),
				Type.Null(),
			]),
		}),
		{ minItems: 1, maxItems: 12 },
	),
});

const clarifyQuestionSchema = Type.Object({
	reply: Type.String({ minLength: 5 }),
});

const GENERATION_SYSTEM_PROMPT = `You are designing a Cold Assessment (unassisted exam simulation) for a student.

Core rules:
1. STRICT MASKING (CRITICAL): Never write the lesson title, topic name, proposition name, or theorem/method name in the question prompt. The entire point of a cold assessment is method discrimination: the learner must recognize WHICH tool or concept applies from the problem statement alone.
2. COVERED MATERIAL ONLY: Only test the provided propositions. Never require concepts outside the supplied list.
3. NOVEL SURFACE: Write fresh, concrete problems with new contexts/numbers/scenarios — never literal recall trivia or dry definitions unless directly required. Never write bare multiple-choice quizzes without reasoning.
4. INTERLEAVED ORDER: Preserve the exact target index order (0..N-1) provided in the prompt.
5. QUESTION KIND: Use "open" for problems answered with text + reasoning. Only use "widget_check" when an interactive self-contained HTML widget genuinely improves the check (the widget must call window.parent.postMessage({ type: "widget-answer", value: ..., summary: "..." }, "*") when the learner selects or changes their answer).
6. Submit your result using the submit_cold_assessment_questions tool.`;

const GRADING_SYSTEM_PROMPT = `You are grading a completed Cold Assessment in one diagnostic pass.

Core rules:
1. Evaluate each question against its target proposition(s), solution outline, and the learner's answer + reasoning ("Your thinking").
2. Verdicts:
   - "dont_know": when the learner marked "I don't know" or left the question blank.
   - "correct": accurate answer and sound reasoning that demonstrates transfer of the target concept.
   - "partial": right direction or method, but incomplete reasoning, minor gap, or partial execution.
   - "incorrect": wrong method, conceptual error, or wrong conclusion.
3. Error classification (missClass):
   - MUST be null when verdict is "correct".
   - When verdict is not "correct", classify into exactly one:
     - "discrimination": chose the wrong method, theorem, formula, or mental model because no lesson label was given.
     - "cue": failed to notice the cue/feature in the problem that signals which concept applies.
     - "structural": fundamental misunderstanding or inverted principle in the underlying concept.
     - "execution": chose the right method, but made a procedural or logical error while executing it.
     - "careless": minor arithmetic, sign, or reading slip despite clearly knowing the method.
4. Tone: sober, lucid, diagnostic. No praise fluff, no gamification, no exclamation marks. Address the learner's actual reasoning directly.
5. Submit all grades using the submit_cold_assessment_grades tool.`;

const CLARIFY_SYSTEM_PROMPT = `You are answering a focused post-exam clarification question about ONE specific graded question from a completed Cold Assessment.
Be concise, lucid, and diagnostic. Refer directly to the problem, the reference solution, and the learner's submitted reasoning. Never invent unrelated tangents. Submit your answer using the submit_cold_assessment_clarification tool.`;

export async function generateColdAssessmentQuestions(opts: {
	scopeLabel: string;
	targets: readonly ColdAssessmentGenerationTarget[];
	engine?: PiEngine;
	signal?: AbortSignal;
}): Promise<GeneratedColdQuestion[]> {
	const targetLines = opts.targets.map((t) => {
		const props = t.propositions.map((p) => `  - [${p.id}] ${p.name}: ${p.statement}`).join("\n");
		return `Target #${t.index} (HIDDEN topic: ${t.topicLabel}):\n${props}`;
	}).join("\n\n");

	const prompt = `Scope: ${opts.scopeLabel}\nCreate ${opts.targets.length} interleaved cold-assessment questions (indices 0 through ${opts.targets.length - 1}).\nRemember: DO NOT leak the hidden topic or proposition names inside any question prompt.\n\n${targetLines}`;

	const raw = await runSubmitAgent<{ questions: GeneratedColdQuestion[] }>({
		role: "teacher",
		toolName: "submit_cold_assessment_questions",
		toolDescription: "Submit the generated cold assessment questions.",
		parameters: generateQuestionsSchema,
		fill: (input: { questions?: GeneratedColdQuestion[] }) => ({
			questions: Array.isArray(input.questions) ? input.questions : [],
		}),
		validate: (value) => {
			if (value.questions.length !== opts.targets.length) {
				return `Expected exactly ${opts.targets.length} questions, got ${value.questions.length}.`;
			}
			const indices = new Set(value.questions.map((q) => q.index));
			for (let i = 0; i < opts.targets.length; i++) {
				if (!indices.has(i)) return `Missing question for target index ${i}.`;
			}
			for (const q of value.questions) {
				if (q.kind === "widget_check" && !q.widget?.html) {
					return `Question index ${q.index} has kind "widget_check" but is missing widget.html.`;
				}
			}
			return null;
		},
		systemPrompt: GENERATION_SYSTEM_PROMPT,
		prompt,
		engine: opts.engine,
		signal: opts.signal,
		maxTurns: 4,
		onStep: () => {},
		neverSubmitted: "Model failed to generate cold assessment questions.",
	});

	return [...raw.questions].sort((a, b) => a.index - b.index);
}

export async function gradeColdAssessmentSubmission(opts: {
	questions: readonly AssessmentQuestion[];
	responses: Readonly<Record<string, AssessmentResponse>>;
	engine?: PiEngine;
	signal?: AbortSignal;
}): Promise<
	Array<{
		questionId: string;
		verdict: AssessmentVerdict;
		explanation: string;
		correctSolution: string;
		missClass: PracticeMissClass;
	}>
> {
	const blocks = opts.questions.map((q) => {
		const resp = opts.responses[q.id];
		const props = q.revealedPropositions.map((p) => `  - ${p.name}: ${p.statement}`).join("\n");
		const answerSummary = resp?.dontKnow
			? "[Marked: I don't know]"
			: [
				resp?.answerText?.trim() ? `Answer: ${resp.answerText.trim()}` : "",
				resp?.widgetAnswer ? `Widget answer: ${resp.widgetAnswer.summary} (${JSON.stringify(resp.widgetAnswer.value)})` : "",
				resp?.thinking?.trim() ? `Learner thinking: ${resp.thinking.trim()}` : "",
				typeof resp?.confidence === "number" ? `Stated confidence: ${resp.confidence}%` : "",
			].filter(Boolean).join("\n") || "[Left blank]";

		return [
			`Question ID: ${q.id} (#${q.index + 1})`,
			`Topic: ${q.revealedTopic}`,
			`Target propositions:\n${props}`,
			`Prompt:\n${q.prompt}`,
			`Reference solution outline:\n${q.solutionOutline}`,
			`Learner submission:\n${answerSummary}`,
		].join("\n");
	}).join("\n\n---\n\n");

	const prompt = `Grade all ${opts.questions.length} questions below and submit the complete diagnostic grades array.\n\n${blocks}`;

	const raw = await runSubmitAgent<{
		grades: Array<{
			questionId: string;
			verdict: AssessmentVerdict;
			explanation: string;
			correctSolution: string;
			missClass: PracticeMissClass;
		}>;
	}>({
		role: "teacher",
		toolName: "submit_cold_assessment_grades",
		toolDescription: "Submit the diagnostic grades for every question in the cold assessment.",
		parameters: gradeSubmissionSchema,
		fill: (input: { grades?: Array<{ questionId: string; verdict: AssessmentVerdict; explanation: string; correctSolution: string; missClass: PracticeMissClass }> }) => ({
			grades: Array.isArray(input.grades) ? input.grades : [],
		}),
		validate: (value) => {
			const byId = new Set(value.grades.map((g) => g.questionId));
			for (const q of opts.questions) {
				if (!byId.has(q.id)) return `Missing grade for questionId "${q.id}".`;
			}
			return null;
		},
		systemPrompt: GRADING_SYSTEM_PROMPT,
		prompt,
		engine: opts.engine,
		signal: opts.signal,
		maxTurns: 4,
		onStep: () => {},
		neverSubmitted: "Model failed to grade the cold assessment.",
	});

	return raw.grades;
}

export async function clarifyColdAssessmentQuestion(opts: {
	question: AssessmentQuestion;
	response?: AssessmentResponse;
	grade?: AssessmentQuestionGrade;
	history: ReadonlyArray<{ role: "user" | "assistant"; text: string }>;
	userMessage: string;
	engine?: PiEngine;
	signal?: AbortSignal;
}): Promise<string> {
	const prior = opts.history.length > 0
		? `Prior clarification messages:\n${opts.history.map((m) => `${m.role === "user" ? "Student" : "Tutor"}: ${m.text}`).join("\n")}\n\n`
		: "";

	const prompt = [
		`Question: ${opts.question.prompt}`,
		`Revealed topic: ${opts.question.revealedTopic}`,
		`Target concepts: ${opts.question.revealedPropositions.map((p) => `${p.name} — ${p.statement}`).join("; ")}`,
		`Learner's submitted answer: ${opts.response?.dontKnow ? "I don't know" : (opts.response?.answerText || opts.response?.widgetAnswer?.summary || "(blank)")}`,
		opts.response?.thinking ? `Learner's thinking: ${opts.response.thinking}` : "",
		opts.grade ? `Verdict: ${opts.grade.verdict}${opts.grade.missClass ? ` (error class: ${opts.grade.missClass})` : ""}` : "",
		opts.grade ? `Grading explanation: ${opts.grade.explanation}` : "",
		opts.grade ? `Reference solution: ${opts.grade.correctSolution}` : "",
		prior,
		`Student's follow-up question: ${opts.userMessage}`,
	].filter(Boolean).join("\n\n");

	const raw = await runSubmitAgent<{ reply: string }>({
		role: "teacher",
		toolName: "submit_cold_assessment_clarification",
		toolDescription: "Submit the concise post-exam clarification answer.",
		parameters: clarifyQuestionSchema,
		fill: (input: { reply?: string }) => ({ reply: typeof input.reply === "string" ? input.reply : "" }),
		systemPrompt: CLARIFY_SYSTEM_PROMPT,
		prompt,
		engine: opts.engine,
		signal: opts.signal,
		maxTurns: 3,
		onStep: () => {},
		neverSubmitted: "Model failed to answer the clarification question.",
	});

	return raw.reply.trim();
}
