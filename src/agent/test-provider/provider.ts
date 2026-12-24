import { readFileSync } from "node:fs";
import {
	createFauxCore,
	createProvider,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type Api,
	type AssistantMessage,
	type TranscriptContext,
	type Model,
	type Provider,
	type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { parseScript, type TestScript, type TestStep } from "./schema.ts";
import { hashKey, longText } from "./text.ts";

/** Disabled by default: the provider exists only in a process launched with
 *  LH_ENABLE_TEST_PROVIDER=1. The launcher also sets LH_TEST_PROVIDER_SCRIPT. */
export const TEST_PROVIDER_ID = "lh-test";
export const TEST_MODEL_ID = "scripted";
export const ENABLE_ENV = "LH_ENABLE_TEST_PROVIDER";
export const SCRIPT_ENV = "LH_TEST_PROVIDER_SCRIPT";
export const EXHAUSTED_TEXT = "[lh-test] script exhausted";

export const testProviderEnabled = (): boolean => process.env.NODE_ENV !== "production" && process.env[ENABLE_ENV] === "1";

const cores = new Map<string, ReturnType<typeof createFauxCore>>();
function coreFor(tokensPerSecond?: number, chunkSize?: number) {
	const key = `${tokensPerSecond ?? ""}:${chunkSize ?? ""}`;
	let core = cores.get(key);
	if (!core) {
		core = createFauxCore({
			api: TEST_PROVIDER_ID,
			provider: TEST_PROVIDER_ID,
			models: [{ id: TEST_MODEL_ID, name: "LH scripted test model", input: ["text", "image"] }],
			...(tokensPerSecond ? { tokensPerSecond } : {}),
			...(chunkSize ? { tokenSize: { min: chunkSize, max: chunkSize } } : {}),
		});
		cores.set(key, core);
	}
	return core;
}

// ─── script progress, per conversation ───────────────────────────────────────

const progress = new Map<string, Set<number>>();

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((block) => (block && typeof block === "object" && (block as { type?: string }).type === "text" ? (block as { text: string }).text : "")).join("\n");
}

const userTexts = (context: TranscriptContext): string[] => context.messages.filter((m) => m.role === "user").map((m) => textOf(m.content));

/** Conversation key: the stream's sessionId (the chat id), else a hash of the
 *  first user message. Namespaced by script path so a new script starts fresh. */
function progressKey(path: string, context: TranscriptContext, options?: SimpleStreamOptions): string {
	return `${path}\0${options?.sessionId ?? hashKey(userTexts(context)[0] ?? "")}`;
}

/** A matching `when` step first, else the first unused step without `when`. */
function pick(script: TestScript, used: Set<number>, lastUser: string): number | undefined {
	const unused = script.steps.map((_, i) => i).filter((i) => !used.has(i));
	return unused.find((i) => script.steps[i]!.when && lastUser.includes(script.steps[i]!.when!.userIncludes))
		?? unused.find((i) => !script.steps[i]!.when);
}

function loadScript(): { script: TestScript; path: string } {
	const path = process.env[SCRIPT_ENV];
	if (!path) throw new Error(`${SCRIPT_ENV} is not set`);
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(path, "utf8"));
	} catch (err) {
		throw new Error(`Cannot read test-provider script ${path}: ${(err as Error).message}`);
	}
	return { script: parseScript(raw, path), path };
}

// ─── step → response ─────────────────────────────────────────────────────────

function responseFor(step: TestStep | undefined, index: number): AssistantMessage {
	if (!step) return fauxAssistantMessage(EXHAUSTED_TEXT);
	switch (step.kind) {
		case "text":
			return fauxAssistantMessage(step.content.repeat(step.repeat ?? 1));
		case "longText":
			return fauxAssistantMessage(longText(step.paragraphs, step.seed, step.codeBlocks));
		case "error":
			return fauxAssistantMessage([], { stopReason: "error", errorMessage: step.code ? `${step.code}: ${step.message}` : step.message });
		case "timeout":
			return fauxAssistantMessage([], { stopReason: "error", errorMessage: "timeout: the scripted test provider timed out" });
		case "toolCall":
			return fauxAssistantMessage(
				[...(step.text ? [fauxText(step.text)] : []), fauxToolCall(step.name, step.arguments as never, { id: step.id ?? `lh-test-call-${index}` })],
				{ stopReason: "toolUse" },
			);
		default: {
			const unreachable: never = step;
			return unreachable;
		}
	}
}

function aborted(model: Model<Api>): AssistantMessage {
	return { ...fauxAssistantMessage([], { stopReason: "aborted", errorMessage: "Request was aborted" }), api: model.api, provider: model.provider, model: model.id };
}

/** Resolves true after `ms`, false as soon as the signal aborts. `ms` of
 *  undefined waits for the abort alone. */
function wait(ms: number | undefined, signal: AbortSignal | undefined): Promise<boolean> {
	if (signal?.aborted) return Promise.resolve(false);
	return new Promise((resolve) => {
		const timer = ms === undefined ? undefined : setTimeout(() => done(true), ms);
		const onAbort = () => done(false);
		const done = (ok: boolean) => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			resolve(ok);
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

function streamScripted(model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) {
	const out = createAssistantMessageEventStream();
	const fail = (err: unknown) => {
		const message: AssistantMessage = { ...fauxAssistantMessage([], { stopReason: "error", errorMessage: (err as Error).message }), api: model.api, provider: model.provider, model: model.id };
		out.push({ type: "error", reason: "error", error: message });
		out.end(message);
	};
	const abort = () => {
		const message = aborted(model);
		out.push({ type: "error", reason: "aborted", error: message });
		out.end(message);
	};
	void (async () => {
		const { script, path } = loadScript();
		const key = progressKey(path, context, options);
		const used = progress.get(key) ?? new Set<number>();
		progress.set(key, used);
		const lastUser = userTexts(context).at(-1) ?? "";
		const index = pick(script, used, lastUser);
		if (index !== undefined) used.add(index);
		const step = index === undefined ? undefined : script.steps[index];

		if (step?.delayMs && !(await wait(step.delayMs, options?.signal))) return abort();
		if (step?.kind === "timeout" && !(await wait(step.afterMs, options?.signal))) return abort();
		if (options?.signal?.aborted) return abort();

		const core = coreFor(step?.pacing?.tokensPerSecond, step?.pacing?.chunkSize);
		core.setResponses([responseFor(step, index ?? -1)]);
		// stream() takes the queued response synchronously, so concurrent turns cannot swap steps.
		const inner = core.stream(model, context, options);
		for await (const event of inner) out.push(event);
		out.end(await inner.result());
	})().catch(fail);
	return out;
}

export function createTestProvider(): Provider {
	const core = coreFor();
	return createProvider({
		id: TEST_PROVIDER_ID,
		name: "LearnHarness test provider",
		auth: { apiKey: { name: "Test provider", resolve: async () => ({ auth: {}, source: "test provider" }) } },
		models: core.models,
		api: { stream: streamScripted, streamSimple: streamScripted },
	});
}
