import { z } from "zod";

/** Deterministic pacing for progressive streaming. `chunkSize` is in pi-ai
 *  faux tokens (4 characters each); `tokensPerSecond` unset streams as fast
 *  as the event loop allows (one microtask per chunk). */
const pacing = z.strictObject({
	tokensPerSecond: z.number().positive().optional(),
	chunkSize: z.number().int().positive().optional(),
});

const common = {
	/** Matches when the LAST user message contains this text. A matching step
	 *  is taken ahead of the ordered steps; an unmatched one is skipped. */
	when: z.strictObject({ userIncludes: z.string().min(1) }).optional(),
	/** Wait this long before the first token. Honors abort. */
	delayMs: z.number().int().nonnegative().optional(),
	pacing: pacing.optional(),
};

export const StepSchema = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("text"), content: z.string(), repeat: z.number().int().positive().optional(), ...common }),
	z.strictObject({
		kind: z.literal("longText"),
		paragraphs: z.number().int().positive().max(500),
		/** Same seed, same text: no randomness anywhere. */
		seed: z.string().optional(),
		/** Fenced code blocks interleaved after the first paragraphs. */
		codeBlocks: z.number().int().nonnegative().max(50).optional(),
		...common,
	}),
	z.strictObject({ kind: z.literal("error"), message: z.string(), code: z.string().optional(), ...common }),
	z.strictObject({
		kind: z.literal("timeout"),
		/** Omitted: never respond until aborted. Set: fail with a timeout error after this long. */
		afterMs: z.number().int().positive().optional(),
		...common,
	}),
	z.strictObject({
		kind: z.literal("toolCall"),
		name: z.string().min(1),
		arguments: z.record(z.string(), z.unknown()),
		id: z.string().min(1).optional(),
		/** Optional prose streamed before the call. */
		text: z.string().optional(),
		...common,
	}),
]);

export const ScriptSchema = z.strictObject({ steps: z.array(StepSchema).min(1) });

export type TestStep = z.infer<typeof StepSchema>;
export type TestScript = z.infer<typeof ScriptSchema>;

export function parseScript(raw: unknown, source: string): TestScript {
	const parsed = ScriptSchema.safeParse(raw);
	if (parsed.success) return parsed.data;
	const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
	throw new Error(`Invalid test-provider script ${source}: ${issues.join("; ")}`);
}
