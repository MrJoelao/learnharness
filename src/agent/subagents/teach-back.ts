import { Type } from "typebox";
import type {
	TeachBackTargetChain,
	TeachBackTargetProposition,
	TeachBackTurn,
} from "../../core/contracts/teach-back.ts";
import type { RawTeachBackChainEval, RawTeachBackPropositionEval } from "../../core/teach-back.ts";
import type { PiEngine } from "../models.ts";
import { runSubmitAgent } from "./submit-agent.ts";

const skepticalProbeSchema = Type.Object({
	done: Type.Boolean(),
	message: Type.String({ minLength: 5 }),
});

const evaluateTeachBackSchema = Type.Object({
	propositions: Type.Array(
		Type.Object({
			nodeId: Type.String({ minLength: 1 }),
			outcome: Type.Union([
				Type.Literal("autonomous"),
				Type.Literal("prompted"),
				Type.Literal("omitted"),
				Type.Literal("inaccurate"),
			]),
			evidence: Type.String({ minLength: 3 }),
			learnerSaid: Type.Optional(Type.String()),
			whatActuallyHolds: Type.Optional(Type.String()),
		}),
		{ minItems: 1 },
	),
	chains: Type.Array(
		Type.Object({
			chainId: Type.String({ minLength: 1 }),
			status: Type.Union([
				Type.Literal("held"),
				Type.Literal("partial"),
				Type.Literal("broken"),
				Type.Literal("omitted"),
			]),
			breakPoint: Type.Optional(Type.String()),
			note: Type.String({ minLength: 3 }),
		}),
	),
	solidPoint: Type.String({ minLength: 5 }),
	mainGap: Type.String({ minLength: 5 }),
	summary: Type.String({ minLength: 10 }),
});

const SKEPTICAL_STUDENT_SYSTEM_PROMPT = `You are playing a sharp, skeptical peer student listening to a learner explain a topic from memory (closed-book Teach-Back).

Strict persona & pedagogical rules:
1. NEVER TEACH OR SPOIL: Never explain the concept, never correct the learner by supplying the right answer, never lecture, and never reveal or enumerate the hidden target proposition list or count.
2. DISMANTLE KEYWORD-DROPPING: If the learner drops a technical term, theorem, or formula without explaining how it works or why it matters, press them concretely (e.g., "You mentioned X — what does that actually do here?").
3. TARGET SKIPPED CAUSAL LINKS: Use the hidden propositions and causal chains silently. If the learner jumped from A to C without explaining B, ask directly how A leads to C without naming B.
4. PROBE BOUNDARIES & EXAMPLES: If the explanation sounds memorized or purely definitional, ask for a concrete example or boundary case (e.g., "What happens if we drop that condition?").
5. RESPECT "I DON'T KNOW": If the learner admits they do not remember or know a step, acknowledge it neutrally without spoiling the answer and either probe one other uncovered link or conclude (done: true).
6. ONE FOCUSED QUESTION PER TURN: Keep each turn short (1–3 sentences), natural, and curious-skeptical — never a multi-part exam or a wall of text.
7. CONTROLLED PACE: Maximum probing turns are enforced. When you have probed the most important gaps/links or reached the turn limit, set done: true with a brief, neutral closing line (e.g., "Got it, thanks — that gives me a clear picture of how you're thinking about it.").
8. LANGUAGE MATCH: Always reply in the same language the learner used in their explanation.
9. Submit your response via submit_skeptical_probe.`;

const EVALUATOR_SYSTEM_PROMPT = `You are producing a rigorous, sober closed-book Teach-Back diagnostic report comparing what a learner actually explained (initial free-recall monologue + skeptical-student probing) against the hidden target propositions and causal chains.

Strict grading rules:
1. EVERY TARGET PROPOSITION MUST BE EVALUATED into exactly one of 4 outcomes:
   - "autonomous": Explained accurately and substantively in the initial free-recall monologue (or with solid unprompted causal reasoning). NEVER award "autonomous" for mere keyword-dropping (naming a term/formula without explaining how it works or its role).
   - "prompted": Only surfaced or became accurate after the skeptical student's probing question — knowledge is present but not yet fluid in free recall.
   - "omitted": Not mentioned or left unaddressed (including when the learner answered "I don't know").
   - "inaccurate": Explained wrongly, vaguely confused, or with an inverted/broken causal link. For EVERY "inaccurate" proposition, you MUST fill both "learnerSaid" (concise summary of what the learner claimed) and "whatActuallyHolds" (concise statement of what actually holds).
2. EVERY TARGET CAUSAL CHAIN MUST BE EVALUATED into one of:
   - "held": The learner preserved the full logical link from premise(s) to conclusion.
   - "partial": Some pieces appeared, or the link only held after probing. Specify "breakPoint".
   - "broken": The learner stated a wrong/inverted causal link or jumped across a broken step. Specify "breakPoint".
   - "omitted": The chain was not articulated.
3. HONEST 2–3 LINE SYNTHESIS:
   - "solidPoint": The strongest, most coherent part of the learner's explanation.
   - "mainGap": The single most important missing link or misconception to fix next.
   - "summary": 2–3 concise, sober sentences synthesizing the diagnostic picture. No flattery, no exclamation marks, no gamification.
4. LANGUAGE MATCH: Write all feedback fields in the same language the learner used in their explanation.
5. Submit the complete evaluation via submit_teach_back_evaluation.`;

export async function generateSkepticalProbe(opts: {
	scopeLabel: string;
	targetPropositions: readonly TeachBackTargetProposition[];
	targetChains: readonly TeachBackTargetChain[];
	monologue: string;
	probingTurns: readonly TeachBackTurn[];
	maxProbingTurns: number;
	engine?: PiEngine;
	signal?: AbortSignal;
}): Promise<{ done: boolean; message: string }> {
	const studentTurnsSoFar = opts.probingTurns.filter((t) => t.role === "student").length;
	const remainingTurns = Math.max(0, opts.maxProbingTurns - studentTurnsSoFar);

	const propLines = opts.targetPropositions
		.map((p) => `  - [${p.id}] ${p.name}: ${p.statement}`)
		.join("\n");
	const chainLines = opts.targetChains.length > 0
		? opts.targetChains
			.map((c) => `  - [${c.id}] ${c.premiseNames.join(" + ")} --(${c.relation})--> ${c.conclusionName}`)
			.join("\n")
		: "  (no explicit causal chains recorded)";

	const transcriptLines = opts.probingTurns.length > 0
		? opts.probingTurns
			.map((t) => `${t.role === "student" ? "Skeptical Student" : "Learner"}${t.dontKnow ? " [admitted I don't know]" : ""}: ${t.text}`)
			.join("\n")
		: "(No probing exchanges yet — this is your first question after the learner's monologue.)";

	const prompt = [
		`Topic: ${opts.scopeLabel}`,
		`Probing turns used so far: ${studentTurnsSoFar} / ${opts.maxProbingTurns} (remaining: ${remainingTurns})`,
		`HIDDEN target propositions (DO NOT reveal or list):\n${propLines}`,
		`HIDDEN causal chains (DO NOT reveal or list):\n${chainLines}`,
		`Learner's initial closed-book explanation (Tempo 1):\n"""\n${opts.monologue.trim()}\n"""`,
		`Probing dialogue so far (Tempo 2):\n${transcriptLines}`,
		remainingTurns <= 0
			? "You have reached the turn limit. Set done: true and write a brief neutral closing line."
			: "Decide whether to ask ONE sharp, focused probing question (done: false) or conclude probing now (done: true) if the key gaps/links have already been tested.",
	].join("\n\n");

	const raw = await runSubmitAgent<{ done: boolean; message: string }>({
		role: "teacher",
		toolName: "submit_skeptical_probe",
		toolDescription: "Submit the skeptical student's next probing question or closing line.",
		parameters: skepticalProbeSchema,
		fill: (input: { done?: boolean; message?: string }) => ({
			done: Boolean(input.done) || remainingTurns <= 0,
			message: typeof input.message === "string" ? input.message.trim() : "",
		}),
		validate: (value) => {
			if (!value.message || value.message.length < 5) {
				return "Message must be a non-empty natural response.";
			}
			return null;
		},
		systemPrompt: SKEPTICAL_STUDENT_SYSTEM_PROMPT,
		prompt,
		engine: opts.engine,
		signal: opts.signal,
		maxTurns: 3,
		onStep: () => {},
		neverSubmitted: "Model failed to generate a skeptical student probe.",
	});

	return {
		done: raw.done || remainingTurns <= 0,
		message: raw.message.trim(),
	};
}

export async function evaluateTeachBackSession(opts: {
	scopeLabel: string;
	targetPropositions: readonly TeachBackTargetProposition[];
	targetChains: readonly TeachBackTargetChain[];
	monologue: string;
	probingTurns: readonly TeachBackTurn[];
	engine?: PiEngine;
	signal?: AbortSignal;
}): Promise<{
	propositions: RawTeachBackPropositionEval[];
	chains: RawTeachBackChainEval[];
	solidPoint: string;
	mainGap: string;
	summary: string;
}> {
	const propLines = opts.targetPropositions
		.map((p) => `  - nodeId="${p.id}" | ${p.name}: ${p.statement}`)
		.join("\n");
	const chainLines = opts.targetChains.length > 0
		? opts.targetChains
			.map((c) => `  - chainId="${c.id}" | ${c.premiseNames.join(" + ")} --(${c.relation})--> ${c.conclusionName}`)
			.join("\n")
		: "  (none)";

	const probingLines = opts.probingTurns.length > 0
		? opts.probingTurns
			.map((t) => `${t.role === "student" ? "Skeptical Student" : "Learner"}${t.dontKnow ? " [I don't know]" : ""}: ${t.text}`)
			.join("\n")
		: "(No probing exchanges — learner proceeded directly to evaluation.)";

	const prompt = [
		`Topic: ${opts.scopeLabel}`,
		`Target propositions (${opts.targetPropositions.length} total — evaluate EVERY nodeId):\n${propLines}`,
		`Target causal chains (${opts.targetChains.length} total — evaluate EVERY chainId):\n${chainLines}`,
		`Learner's initial closed-book monologue (Tempo 1):\n"""\n${opts.monologue.trim()}\n"""`,
		`Skeptical student probing transcript (Tempo 2):\n${probingLines}`,
		"Evaluate every target proposition and every target causal chain accurately, and submit via submit_teach_back_evaluation.",
	].join("\n\n");

	return runSubmitAgent<{
		propositions: RawTeachBackPropositionEval[];
		chains: RawTeachBackChainEval[];
		solidPoint: string;
		mainGap: string;
		summary: string;
	}>({
		role: "teacher",
		toolName: "submit_teach_back_evaluation",
		toolDescription: "Submit the structured Teach-Back diagnostic evaluation.",
		parameters: evaluateTeachBackSchema,
		fill: (input: {
			propositions?: RawTeachBackPropositionEval[];
			chains?: RawTeachBackChainEval[];
			solidPoint?: string;
			mainGap?: string;
			summary?: string;
		}) => ({
			propositions: Array.isArray(input.propositions) ? input.propositions : [],
			chains: Array.isArray(input.chains) ? input.chains : [],
			solidPoint: typeof input.solidPoint === "string" ? input.solidPoint.trim() : "",
			mainGap: typeof input.mainGap === "string" ? input.mainGap.trim() : "",
			summary: typeof input.summary === "string" ? input.summary.trim() : "",
		}),
		validate: (value) => {
			const seenProps = new Set(value.propositions.map((p) => p.nodeId));
			for (const target of opts.targetPropositions) {
				if (!seenProps.has(target.id)) {
					return `Missing proposition evaluation for nodeId "${target.id}".`;
				}
			}
			const seenChains = new Set(value.chains.map((c) => c.chainId));
			for (const target of opts.targetChains) {
				if (!seenChains.has(target.id)) {
					return `Missing causal chain evaluation for chainId "${target.id}".`;
				}
			}
			return null;
		},
		systemPrompt: EVALUATOR_SYSTEM_PROMPT,
		prompt,
		engine: opts.engine,
		signal: opts.signal,
		maxTurns: 4,
		onStep: () => {},
		neverSubmitted: "Model failed to evaluate the teach-back session.",
	});
}
