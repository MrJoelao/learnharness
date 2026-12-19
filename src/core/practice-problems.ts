/** The native common practice pose fields, shared unchanged by plugin poses. */
import { Type, type Static } from "typebox";
import { widgetInputSchema } from "./question-core.ts";
import { parseWidgetSpec, widgetCheckSpecText } from "./widgets.ts";

export const practiceProblemInputSchema = Type.Object({
	statement: Type.String({
		description:
			"REQUIRED — the problem as the learner sees it (markdown + LaTeX). Must be self-contained and " +
			"solvable from the session's material. NEVER announces the target proposition.",
	}),
	mode: Type.Union([Type.Literal("recall"), Type.Literal("discrimination"), Type.Literal("composition")], {
		description: "REQUIRED — the demand mode: recall, discrimination, or composition (bare words, no quotes).",
	}),
	target: Type.Optional(
		Type.Array(Type.String(), {
			minItems: 1,
			description:
				"The proposition id(s) this problem exercises, from the session context's [id] list — include when " +
				"the material is in the map; OMIT entirely when it is not (a topic session poses untagged problems). " +
				"Names are normalized to ids at the seam; an unknown proposition is rejected.",
		}),
	),
	modelSolution: Type.String({
		description: "REQUIRED — the full solution, moves in order, committed BEFORE the learner sees the problem. This IS the reveal — conclude shows it verbatim; never re-author it.",
	}),
});

/** The native `problem` call: the common fields plus an optional widget the learner answers by interacting with.
 *  Plugin poses keep the common schema (no widget). */
export const nativeProblemInputSchema = Type.Object({
	...practiceProblemInputSchema.properties,
	widget: Type.Optional(widgetInputSchema),
	answerFormat: Type.Optional(Type.String({
		description: "Required with widget: what value the widget reports as the learner's answer, in one short phrase, e.g. \"array of node ids in visit order\".",
	})),
});

export type NativeProblemInput = Static<typeof nativeProblemInputSchema>;

/** Shortest modelSolution that the verbatim-leak guard checks (shorter ones match by accident). */
const MIN_LEAK_CHECK_LENGTH = 8;

const normalizeSpace = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Every decoded string value of a parsed spec, at any depth. */
function specStrings(value: unknown): string[] {
	if (typeof value === "string") return [value];
	if (typeof value !== "object" || value === null) return [];
	return Object.values(value).flatMap(specStrings);
}

/** The widget authoring contract of a `problem` call, enforced at the call boundary. */
export function practiceProblemWidgetProblems(input: Pick<NativeProblemInput, "widget" | "answerFormat" | "modelSolution">): string[] {
	if (input.widget === undefined && input.answerFormat === undefined) return [];
	const problem = widgetContractProblem(input);
	return problem === undefined ? [] : [problem];
}

function widgetContractProblem(input: Pick<NativeProblemInput, "widget" | "answerFormat" | "modelSolution">): string | undefined {
	const { widget, answerFormat } = input;
	if (widget === undefined) return "answerFormat requires a widget; pass both or neither.";
	if (answerFormat === undefined || answerFormat.trim().length === 0) return "widget requires a non-empty answerFormat; pass both or neither.";
	const spec = parseWidgetSpec(widgetCheckSpecText({ widget, answerFormat }));
	if (!spec.ok) return spec.error;
	const solution = normalizeSpace(input.modelSolution);
	if (solution.length >= MIN_LEAK_CHECK_LENGTH && [...specStrings(spec.spec), JSON.stringify(spec.spec)].some((text) => normalizeSpace(text).includes(solution))) {
		return "the widget spec contains the modelSolution verbatim; the widget must not reveal or hint the solution.";
	}
	return undefined;
}
