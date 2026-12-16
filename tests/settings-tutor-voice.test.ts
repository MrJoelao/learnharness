/**
 * Tutor voice: boundary schema, per-value prompt sentences, the saved file,
 * the /api/tutor-voice routes, and the compose order (voice before Personal
 * instructions). Owns its LH_DATA_DIR temp dir; config-loading imports are
 * dynamic so the seam is set first.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-tutor-voice-"));
process.env.LH_DATA_DIR = TMP_DATA;
after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

const { PROMPTS_OVERRIDE_DIR } = await import("../config.ts");
const core = await import("../src/core/tutor-voice.ts");
const { readTutorVoice, tutorVoicePath } = await import("../src/agent/prompt-segments.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { composeSideChatInstructions } = await import("../src/agent/side-chat.ts");
const { GET, PUT } = await import("../app/api/tutor-voice/route.ts");
const { POST: preview } = await import("../app/api/tutor-voice/preview/route.ts");

const { DEFAULT_TUTOR_VOICE, TUTOR_VOICE_OPTIONS, TUTOR_VOICE_DIMENSIONS, parseTutorVoice, tutorVoicePrompt } = core;
const PERSONAL = path.join(PROMPTS_OVERRIDE_DIR, "personal.md");

function fauxEngine(): PiEngine {
	const faux = createFauxCore({});
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}
const json = (method: string, body: unknown) =>
	new Request("http://test/api/tutor-voice", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const clear = () => { fs.rmSync(tutorVoicePath(), { force: true }); fs.rmSync(PERSONAL, { force: true }); };

describe("tutor voice schema", () => {
	it("accepts the default and every single-value variation", () => {
		assert.deepEqual(parseTutorVoice(DEFAULT_TUTOR_VOICE), DEFAULT_TUTOR_VOICE);
		for (const dimension of TUTOR_VOICE_DIMENSIONS) {
			for (const value of TUTOR_VOICE_OPTIONS[dimension]) {
				const voice = { ...DEFAULT_TUTOR_VOICE, [dimension]: value };
				assert.deepEqual(parseTutorVoice(voice), voice, `${dimension}=${value}`);
			}
		}
	});

	it("rejects free text, unknown or missing keys, and non-objects", () => {
		const bad: unknown[] = [
			null, "warm", 3, [], {},
			{ ...DEFAULT_TUTOR_VOICE, tone: "be sarcastic" },
			{ ...DEFAULT_TUTOR_VOICE, tone: 1 },
			{ ...DEFAULT_TUTOR_VOICE, extra: "x" },
			{ tone: "warm", formality: "tu", length: "concise", examples: "few" },
		];
		for (const value of bad) assert.equal(parseTutorVoice(value), null, JSON.stringify(value));
	});
});

describe("tutor voice prompt", () => {
	it("gives every value its own fixed sentence", () => {
		for (const dimension of TUTOR_VOICE_DIMENSIONS) {
			const lines = new Set<string>();
			for (const value of TUTOR_VOICE_OPTIONS[dimension]) {
				const text = tutorVoicePrompt({ ...DEFAULT_TUTOR_VOICE, [dimension]: value });
				const own = text.split("\n").filter((line) => !tutorVoicePrompt({ ...DEFAULT_TUTOR_VOICE, [dimension]: TUTOR_VOICE_OPTIONS[dimension].find((v) => v !== value) }).split("\n").includes(line));
				assert.equal(own.length, 1, `${dimension}=${value} changes exactly one line`);
				lines.add(own[0]!);
			}
			assert.equal(lines.size, TUTOR_VOICE_OPTIONS[dimension].length, `${dimension} sentences are distinct`);
		}
	});

	it("is deterministic and has one line per dimension", () => {
		const text = tutorVoicePrompt(DEFAULT_TUTOR_VOICE);
		assert.equal(text, tutorVoicePrompt(DEFAULT_TUTOR_VOICE));
		assert.equal(text.split("\n").filter((line) => line.startsWith("- ")).length, TUTOR_VOICE_DIMENSIONS.length);
	});
});

describe("tutor voice file and routes", () => {
	it("GET is the default and unconfigured until saved; a corrupt file falls back to it", async () => {
		clear();
		assert.equal(readTutorVoice(), null);
		assert.deepEqual(await (await GET()).json(), { voice: DEFAULT_TUTOR_VOICE, configured: false });
		fs.mkdirSync(PROMPTS_OVERRIDE_DIR, { recursive: true });
		for (const corrupt of ["{not json", JSON.stringify({ ...DEFAULT_TUTOR_VOICE, tone: "rude" })]) {
			fs.writeFileSync(tutorVoicePath(), corrupt);
			assert.equal(readTutorVoice(), null);
			assert.deepEqual(await (await GET()).json(), { voice: DEFAULT_TUTOR_VOICE, configured: false });
		}
	});

	it("PUT saves a valid voice and GET returns it", async () => {
		clear();
		const voice = { tone: "warm", formality: "lei", length: "concise", examples: "many", humor: "light" };
		const res = await PUT(json("PUT", voice));
		assert.equal(res.status, 200);
		assert.deepEqual(readTutorVoice(), voice);
		assert.deepEqual(await (await GET()).json(), { voice, configured: true });
	});

	it("PUT and preview reject values outside the unions without touching the file", async () => {
		clear();
		for (const body of [{ ...DEFAULT_TUTOR_VOICE, tone: "free text" }, { ...DEFAULT_TUTOR_VOICE, extra: 1 }, {}, "x"]) {
			assert.equal((await PUT(json("PUT", body))).status, 400);
			assert.equal((await preview(json("POST", body))).status, 400);
		}
		assert.equal(fs.existsSync(tutorVoicePath()), false);
	});

	it("preview refuses honestly when no strong model is configured", async () => {
		const res = await preview(json("POST", DEFAULT_TUTOR_VOICE));
		assert.equal(res.status, 503);
		assert.match(String((await res.json() as { error: string }).error), /strong/);
	});
});

describe("tutor voice preview dispatch", () => {
	const sse = (text: string) => new Response(
		`data: ${JSON.stringify({ id: "fake", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } })}\n\ndata: [DONE]\n\n`,
		{ headers: { "content-type": "text/event-stream" } },
	);

	it("sends the voice as instructions and one user request, with an OpenCode session id, and returns the text", async () => {
		const { writeSettings, readSettings } = await import("../src/store/settings.ts");
		const previousSettings = readSettings();
		const previousFetch = globalThis.fetch;
		const previousKey = process.env.OPENCODE_API_KEY;
		const seen: { headers: Headers; body: Record<string, unknown> }[] = [];
		process.env.OPENCODE_API_KEY = "test-key";
		writeSettings({ version: 1, models: { strong: { model: { provider: "opencode-go", id: "beam-contributor" } } } });
		globalThis.fetch = async (_url, init) => { seen.push({ headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) }); return sse("Hello learner."); };
		try {
			const voice = { ...DEFAULT_TUTOR_VOICE, tone: "warm" as const, formality: "lei" as const };
			const res = await preview(json("POST", voice));
			assert.equal(res.status, 200);
			assert.deepEqual(await res.json(), { text: "Hello learner." });
			assert.equal(seen.length, 1);
			const messages = JSON.stringify(seen[0]!.body.messages);
			assert.ok(messages.includes(tutorVoicePrompt(voice).split("\n")[1]!.slice(2, 30)), "voice sentences reach the model");
			assert.match(seen[0]!.headers.get("x-opencode-session") ?? "", /^[0-9a-f-]{36}$/);
			await preview(json("POST", voice));
			assert.notEqual(seen[1]!.headers.get("x-opencode-session"), seen[0]!.headers.get("x-opencode-session"), "fresh session per preview");
		} finally {
			globalThis.fetch = previousFetch;
			if (previousKey === undefined) delete process.env.OPENCODE_API_KEY; else process.env.OPENCODE_API_KEY = previousKey;
			writeSettings(previousSettings ?? { version: 1 });
		}
	});
});

describe("tutor voice preview on Antigravity", () => {
	it("refreshes the catalog and refuses with the Antigravity message, not an API-key one, when it is unavailable", async () => {
		const { writeSettings, readSettings } = await import("../src/store/settings.ts");
		const previousSettings = readSettings();
		const previousPath = process.env.PATH;
		process.env.PATH = "";
		writeSettings({ version: 1, models: { strong: { model: { provider: "antigravity", id: "fixture-model" } } } });
		try {
			const res = await preview(json("POST", DEFAULT_TUTOR_VOICE));
			assert.equal(res.status, 503);
			const error = String((await res.json() as { error: string }).error);
			assert.match(error, /Antigravity/);
			assert.doesNotMatch(error, /API key/);
		} finally {
			if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
			writeSettings(previousSettings ?? { version: 1 });
		}
	});
});

describe("tutor voice composition", () => {
	it("sits before Personal instructions, which keep the last word; absent without a saved voice", () => {
		clear();
		const engine = fauxEngine();
		const plugin = () => ({ instructions: ["PLUGIN INSTRUCTION"], tools: [] });
		const build = () => createTeacherAgent(undefined, { engine, chatId: "voice-chat", pluginContributions: plugin }).state.systemPrompt;
		assert.ok(!build().includes("Tutor voice"), "no saved voice, no segment");
		fs.mkdirSync(PROMPTS_OVERRIDE_DIR, { recursive: true });
		fs.writeFileSync(PERSONAL, "Call me Sam.");
		fs.writeFileSync(tutorVoicePath(), JSON.stringify(DEFAULT_TUTOR_VOICE));
		try {
			const prompt = build();
			const segment = tutorVoicePrompt(DEFAULT_TUTOR_VOICE);
			assert.ok(prompt.endsWith(`PLUGIN INSTRUCTION\n\n---\n\n${segment}\n\n---\n\nCall me Sam.`));
		} finally {
			clear();
		}
	});
});

describe("tutor voice in the side chat", () => {
	it("sits before Personal instructions, which keep the last word; absent without a saved voice", () => {
		clear();
		assert.ok(!composeSideChatInstructions().includes("Tutor voice"), "no saved voice, no segment");
		fs.mkdirSync(PROMPTS_OVERRIDE_DIR, { recursive: true });
		fs.writeFileSync(PERSONAL, "Call me Sam.");
		fs.writeFileSync(tutorVoicePath(), JSON.stringify(DEFAULT_TUTOR_VOICE));
		try {
			const prompt = composeSideChatInstructions();
			const segment = tutorVoicePrompt(DEFAULT_TUTOR_VOICE);
			assert.ok(prompt.endsWith(`${segment}\n\n---\n\nCall me Sam.`));
			assert.ok(prompt.indexOf(segment) > prompt.indexOf("## Side-answer brevity"), "after the side style");
		} finally {
			clear();
		}
	});
});
