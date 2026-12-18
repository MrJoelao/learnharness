/**
 * The tutor's voice: the learner's chosen manner of speaking, as a closed set
 * of presets (no free text). One fixed English sentence per value composes the
 * prompt segment that sits before the learner's Personal instructions, which
 * keep the last word. Pure: parsing, defaults and prompt text only; the file
 * lives in the agent/store layers.
 */

export const TUTOR_VOICE_OPTIONS = {
	tone: ["neutral", "warm", "direct"],
	formality: ["tu", "lei"],
	length: ["concise", "balanced", "detailed"],
	examples: ["few", "analogies", "many"],
	humor: ["none", "light"],
} as const;

type VoiceOptions = typeof TUTOR_VOICE_OPTIONS;
export type TutorTone = VoiceOptions["tone"][number];
export type TutorFormality = VoiceOptions["formality"][number];
export type TutorLength = VoiceOptions["length"][number];
export type TutorExamples = VoiceOptions["examples"][number];
export type TutorHumor = VoiceOptions["humor"][number];

export interface TutorVoice {
	readonly tone: TutorTone;
	readonly formality: TutorFormality;
	readonly length: TutorLength;
	readonly examples: TutorExamples;
	readonly humor: TutorHumor;
}

export type TutorVoiceDimension = keyof TutorVoice;
const DIMENSION_LIST = ["tone", "formality", "length", "examples", "humor"] as const satisfies readonly TutorVoiceDimension[];
/** Resolves to `never` (a compile error at the export) when a dimension is missing from the list. */
type Exhaustive<T extends readonly TutorVoiceDimension[]> = [Exclude<TutorVoiceDimension, T[number]>] extends [never] ? T : never;
export const TUTOR_VOICE_DIMENSIONS: Exhaustive<typeof DIMENSION_LIST> = DIMENSION_LIST;

export const DEFAULT_TUTOR_VOICE: TutorVoice = {
	tone: "neutral",
	formality: "tu",
	length: "balanced",
	examples: "analogies",
	humor: "none",
};

/** One fixed sentence per value; Record keys make a missing value a type error. */
const SENTENCES: { readonly [D in TutorVoiceDimension]: Readonly<Record<TutorVoice[D], string>> } = {
	tone: {
		neutral: "Keep a neutral, even tone: calm and matter-of-fact.",
		warm: "Use a warm, encouraging tone: friendly and supportive.",
		direct: "Use a direct tone: get to the point without softening or filler.",
	},
	formality: {
		tu: "Address the learner informally (in languages with a formal/informal split, such as Italian, use the informal \"tu\").",
		lei: "Address the learner formally (in languages with a formal/informal split, such as Italian, use the formal \"Lei\").",
	},
	length: {
		concise: "Keep answers concise: the shortest explanation that is still complete.",
		balanced: "Keep answers balanced in length: enough detail to understand, no more.",
		detailed: "Give detailed answers: explain the reasoning step by step and cover edge cases.",
	},
	examples: {
		few: "Use few examples: only when an idea would otherwise stay unclear.",
		analogies: "Prefer analogies: explain new ideas by comparing them to something familiar.",
		many: "Use many concrete examples: show each idea with specific, worked cases.",
	},
	humor: {
		none: "Do not use humor.",
		light: "Light humor is welcome when it fits, never at the expense of clarity.",
	},
};

const oneOf = <T extends string>(allowed: readonly T[], value: unknown): T | undefined =>
	allowed.find((option) => option === value);

/** Boundary schema: every dimension present, every value inside its union, no
 *  other keys. Null when the value is not a valid voice. */
export function parseTutorVoice(value: unknown): TutorVoice | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
	if (Object.keys(value).length !== TUTOR_VOICE_DIMENSIONS.length) return null;
	const get = (key: string): unknown => Object.getOwnPropertyDescriptor(value, key)?.value;
	const tone = oneOf(TUTOR_VOICE_OPTIONS.tone, get("tone"));
	const formality = oneOf(TUTOR_VOICE_OPTIONS.formality, get("formality"));
	const length = oneOf(TUTOR_VOICE_OPTIONS.length, get("length"));
	const examples = oneOf(TUTOR_VOICE_OPTIONS.examples, get("examples"));
	const humor = oneOf(TUTOR_VOICE_OPTIONS.humor, get("humor"));
	if (!tone || !formality || !length || !examples || !humor) return null;
	return { tone, formality, length, examples, humor };
}

/** The prompt segment for a voice: a heading plus one sentence per dimension. */
export function tutorVoicePrompt(voice: TutorVoice): string {
	const lines = TUTOR_VOICE_DIMENSIONS.map((dimension) => {
		const sentences: Readonly<Record<string, string>> = SENTENCES[dimension];
		return `- ${sentences[voice[dimension]]}`;
	});
	return ["Tutor voice (the learner's chosen style of speaking):", ...lines].join("\n");
}
