import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
	pcmToWav,
	checkAntigravityAvailable,
	transcribeAntigravityDictation,
	MAX_DICTATION_BYTES,
} from "../src/server/antigravity-dictation.ts";
import { SUBSCRIPTION_MAX_BYTES } from "../src/server/subscription-dictation.ts";

describe("Antigravity dictation audio formatting", () => {
	it("converts 24kHz 16-bit mono PCM into standard RIFF WAVE", () => {
		const samplePcm = Buffer.alloc(48_000);
		for (let i = 0; i < samplePcm.length; i += 2) {
			samplePcm.writeInt16LE(Math.round(Math.sin(i / 10) * 10_000), i);
		}
		const wav = pcmToWav(samplePcm, 24_000);
		assert.equal(wav.length, samplePcm.length + 44);
		assert.equal(wav.subarray(0, 4).toString(), "RIFF");
		assert.equal(wav.readUInt32LE(4), samplePcm.length + 36);
		assert.equal(wav.subarray(8, 16).toString(), "WAVEfmt ");
		assert.equal(wav.readUInt32LE(16), 16); // format chunk size
		assert.equal(wav.readUInt16LE(20), 1); // PCM
		assert.equal(wav.readUInt16LE(22), 1); // mono
		assert.equal(wav.readUInt32LE(24), 24_000); // sample rate
		assert.equal(wav.readUInt32LE(28), 48_000); // byte rate (24000 * 2)
		assert.equal(wav.readUInt16LE(32), 2); // block align
		assert.equal(wav.readUInt16LE(34), 16); // bits per sample
		assert.equal(wav.subarray(36, 40).toString(), "data");
		assert.equal(wav.readUInt32LE(40), samplePcm.length);
	});

	it("returns empty string immediately for short audio or silence without making network requests", async () => {
		const shortBuffer = Buffer.alloc(2400); // 50ms at 24kHz
		const result = await transcribeAntigravityDictation(shortBuffer, new AbortController().signal);
		assert.equal(result, "");

		const silenceBuffer = Buffer.alloc(48_000); // 1 second of silence
		const silenceResult = await transcribeAntigravityDictation(silenceBuffer, new AbortController().signal);
		assert.equal(silenceResult, "");
	});

	it("rejects invalid buffer length or excessive size", async () => {
		const oddBuffer = Buffer.alloc(4801);
		await assert.rejects(
			transcribeAntigravityDictation(oddBuffer, new AbortController().signal),
			/Invalid dictation audio/,
		);

		const hugeBuffer = Buffer.alloc(SUBSCRIPTION_MAX_BYTES + 2);
		await assert.rejects(
			transcribeAntigravityDictation(hugeBuffer, new AbortController().signal),
			/Invalid dictation audio/,
		);
	});
});

const testDir = mkdtempSync(path.join(tmpdir(), "lh-test-antigravity-suite-"));
const originalAuthFile = process.env.LH_AUTH_FILE;
const originalDataDir = process.env.LH_DATA_DIR;
process.env.LH_AUTH_FILE = path.join(testDir, "auth.json");
process.env.LH_DATA_DIR = testDir;

after(() => {
	if (originalAuthFile !== undefined) process.env.LH_AUTH_FILE = originalAuthFile;
	else delete process.env.LH_AUTH_FILE;
	if (originalDataDir !== undefined) process.env.LH_DATA_DIR = originalDataDir;
	else delete process.env.LH_DATA_DIR;
	rmSync(testDir, { recursive: true, force: true });
});

describe("Antigravity credentials and status check", () => {
	it("checkAntigravityAvailable returns false when credentials file is missing", async () => {
		const credFile = path.join(testDir, "google-antigravity-credentials.json");
		rmSync(credFile, { force: true });
		assert.equal(await checkAntigravityAvailable(), false);
	});

	it("checkAntigravityAvailable returns true when valid account with refresh exists", async () => {
		const credFile = path.join(testDir, "google-antigravity-credentials.json");
		writeFileSync(
			credFile,
			JSON.stringify({
				version: 1,
				allowBackgroundUse: true,
				activeAccountId: "acc-1",
				accounts: [
					{
						id: "acc-1",
						email: "user@example.com",
						access: "token-fixture",
						refresh: "refresh-fixture|project-fixture",
						expires: Date.now() + 3600_000,
					},
				],
			}),
		);
		assert.equal(await checkAntigravityAvailable(), true);
	});
});

const modelFailures = [
	{ name: "retries after a model disappears", response: () => new Response(null, { status: 404 }) },
	{ name: "retries after an HTTP audio rejection", twoOffers: true, response: () => Response.json({ error: { message: "This model does not support audio input." } }, { status: 400 }) },
	{ name: "retries after a streaming audio rejection", twoOffers: true, response: () => new Response('data: {"error":{"status":"INVALID_ARGUMENT","message":"Audio input is not supported by this model."}}\n\n') },
	{ name: "does not retry unrelated invalid arguments", error: /HTTP 400/, response: () => Response.json({ error: { message: "Invalid project." } }, { status: 400 }) },
	{ name: "preserves the error if discovery finds no replacement", error: /no longer offers/, sameCatalog: true, response: () => new Response(null, { status: 404 }) },
];

for (const scenario of modelFailures) it(`dictation ${scenario.name}`, async (t) => {
	writeFileSync(path.join(testDir, "google-antigravity-credentials.json"), JSON.stringify({
		accounts: [{ id: "account", access: "access-fixture", refresh: "refresh-fixture||project-fixture", expires: Date.now() + 3600_000 }],
	}));
	const pcm = Buffer.alloc(4800);
	for (let offset = 0; offset < pcm.length; offset += 2) pcm.writeInt16LE(1000, offset);
	const oldModel = "gemini-4-hydrogen-low";
	const newModel = "gemini-next-hydrogen";
	const requestedModels: string[] = [];
	let catalogReads = 0;
	t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
		const payload = JSON.parse(String(init.body));
		assert.equal(payload.project, "project-fixture");
		if (url.endsWith(":fetchAvailableModels")) {
			const model = ++catalogReads === 1 || scenario.sameCatalog || scenario.twoOffers ? oldModel : newModel;
			const otherOffers = scenario.twoOffers ? [newModel] : [];
			return Response.json({
				models: {
					"gemini-unlisted-flash": { supportsAudio: true },
					"gemini-disabled-flash": { supportsAudio: true, disabled: true },
					"gemini-non-audio-flash": { supportsAudio: false },
					[newModel]: { supportsImages: true },
					[model]: { supportsImages: true },
				},
				agentModelSorts: [{ groups: [{ modelIds: ["gemini-disabled-flash", "gemini-non-audio-flash", model, ...otherOffers] }] }],
			});
		}
		assert.ok(url.includes(":streamGenerateContent"));
		requestedModels.push(payload.model);
		assert.equal(payload.request.contents[0].parts[0].inlineData.mimeType, "audio/wav");
		if (payload.model === oldModel) return scenario.response();
		return new Response('data: {"response":{"candidates":[{"content":{"parts":[{"text":"Ciao."}]}}]}}\n\n');
	});
	const result = transcribeAntigravityDictation(pcm, new AbortController().signal);
	if (scenario.error) await assert.rejects(result, scenario.error);
	else assert.equal(await result, "Ciao.");
	assert.deepEqual(requestedModels, scenario.error ? [oldModel] : [oldModel, newModel]);
	assert.equal(catalogReads, !scenario.error || scenario.sameCatalog ? 2 : 1);
});

function tonePcm(bytes: number, amplitude = 1000): Buffer {
	const buf = Buffer.alloc(bytes);
	for (let offset = 0; offset < buf.length; offset += 2) {
		buf.writeInt16LE(offset % 4 === 0 ? amplitude : -amplitude, offset);
	}
	return buf;
}

function writeValidCreds() {
	writeFileSync(path.join(testDir, "google-antigravity-credentials.json"), JSON.stringify({
		accounts: [{ id: "account", access: "access-fixture", refresh: "refresh-fixture||project-fixture", expires: Date.now() + 3600_000 }],
	}));
}

describe("Antigravity multi-chunk dictation", () => {
	it("splits recordings longer than 2 minutes into valid WAV chunks, skips silence, and joins transcripts", async (t) => {
		writeValidCreds();
		// Two speech chunks plus a silent trailing chunk; place a quiet gap at the end of chunk 2
		// so the trailing silence stays completely silent.
		const pcm = Buffer.concat([
			tonePcm(MAX_DICTATION_BYTES),
			tonePcm(MAX_DICTATION_BYTES - 96_000),
			Buffer.alloc(96_000 + 48_000),
		]);
		let catalogReads = 0;
		const chunkByteLengths: number[] = [];
		const replies = ["First chunk.", "  Second chunk.  "];

		t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
			const payload = JSON.parse(String(init.body));
			if (url.endsWith(":fetchAvailableModels")) {
				catalogReads++;
				return Response.json({
					models: { "gemini-flash": { supportsAudio: true } },
					agentModelSorts: [{ groups: [{ modelIds: ["gemini-flash"] }] }],
				});
			}
			const wav = Buffer.from(payload.request.contents[0].parts[0].inlineData.data, "base64");
			assert.equal(wav.subarray(0, 4).toString(), "RIFF");
			assert.equal(wav.readUInt32LE(24), 24_000);
			const dataBytes = wav.readUInt32LE(40);
			assert.equal(wav.length, dataBytes + 44);
			assert.ok(dataBytes <= MAX_DICTATION_BYTES);
			chunkByteLengths.push(dataBytes);
			const reply = replies[chunkByteLengths.length - 1] ?? "";
			return new Response(`data: {"response":{"candidates":[{"content":{"parts":[{"text":${JSON.stringify(reply)}}]}}]}}\n\n`);
		});

		const result = await transcribeAntigravityDictation(pcm, new AbortController().signal);
		assert.equal(catalogReads, 1);
		assert.equal(chunkByteLengths.length, 2);
		assert.ok(chunkByteLengths.reduce((sum, n) => sum + n, 0) < pcm.length);
		assert.equal(result, "First chunk. Second chunk.");
	});

	it("returns empty string for a >2-minute recording of pure silence without network calls", async (t) => {
		writeValidCreds();
		const fetchMock = t.mock.method(globalThis, "fetch", async () => {
			assert.fail("expected no network requests for silent audio");
		});
		const pcm = Buffer.alloc(MAX_DICTATION_BYTES + 48_000);
		assert.equal(await transcribeAntigravityDictation(pcm, new AbortController().signal), "");
		assert.equal(fetchMock.mock.callCount(), 0);
	});

	it("sends exactly one chunk at the 2-minute boundary", async (t) => {
		writeValidCreds();
		const pcm = tonePcm(MAX_DICTATION_BYTES);
		const dataLengths: number[] = [];
		t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
			if (url.endsWith(":fetchAvailableModels")) {
				return Response.json({
					models: { "gemini-flash": { supportsAudio: true } },
					agentModelSorts: [{ groups: [{ modelIds: ["gemini-flash"] }] }],
				});
			}
			const payload = JSON.parse(String(init.body));
			const wav = Buffer.from(payload.request.contents[0].parts[0].inlineData.data, "base64");
			dataLengths.push(wav.readUInt32LE(40));
			return new Response('data: {"response":{"candidates":[{"content":{"parts":[{"text":"Exact boundary."}]}}]}}\n\n');
		});
		assert.equal(await transcribeAntigravityDictation(pcm, new AbortController().signal), "Exact boundary.");
		assert.deepEqual(dataLengths, [MAX_DICTATION_BYTES]);
	});

	it("propagates a chunk failure instead of returning partial text", async (t) => {
		writeValidCreds();
		const pcm = tonePcm(MAX_DICTATION_BYTES + 96_000);
		let calls = 0;
		t.mock.method(globalThis, "fetch", async (url: string) => {
			if (url.endsWith(":fetchAvailableModels")) {
				return Response.json({
					models: { "gemini-flash": { supportsAudio: true } },
					agentModelSorts: [{ groups: [{ modelIds: ["gemini-flash"] }] }],
				});
			}
			calls++;
			if (calls === 1) {
				return new Response('data: {"response":{"candidates":[{"content":{"parts":[{"text":"First."}]}}]}}\n\n');
			}
			return new Response(null, { status: 429 });
		});
		await assert.rejects(
			transcribeAntigravityDictation(pcm, new AbortController().signal),
			/HTTP 429/,
		);
		assert.equal(calls, 2);
	});

	it("persists a fallback model discovered on chunk 1 for subsequent chunks", async (t) => {
		writeValidCreds();
		const pcm = tonePcm(MAX_DICTATION_BYTES + 96_000);
		const oldModel = "gemini-old-flash";
		const newModel = "gemini-new-flash";
		const requestedModels: string[] = [];
		t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
			if (url.endsWith(":fetchAvailableModels")) {
				return Response.json({
					models: {
						[oldModel]: { supportsAudio: true },
						[newModel]: { supportsAudio: true },
					},
					agentModelSorts: [{ groups: [{ modelIds: [oldModel, newModel] }] }],
				});
			}
			const payload = JSON.parse(String(init.body));
			requestedModels.push(payload.model);
			if (payload.model === oldModel) return new Response(null, { status: 404 });
			const text = requestedModels.length === 2 ? "One." : "Two.";
			return new Response(`data: {"response":{"candidates":[{"content":{"parts":[{"text":"${text}"}]}}]}}\n\n`);
		});
		assert.equal(await transcribeAntigravityDictation(pcm, new AbortController().signal), "One. Two.");
		assert.deepEqual(requestedModels, [oldModel, newModel, newModel]);
	});

	it("stops before the next chunk when aborted", async (t) => {
		writeValidCreds();
		const pcm = tonePcm(MAX_DICTATION_BYTES + 96_000);
		const controller = new AbortController();
		let calls = 0;
		t.mock.method(globalThis, "fetch", async (url: string) => {
			if (url.endsWith(":fetchAvailableModels")) {
				return Response.json({
					models: { "gemini-flash": { supportsAudio: true } },
					agentModelSorts: [{ groups: [{ modelIds: ["gemini-flash"] }] }],
				});
			}
			calls++;
			controller.abort();
			return new Response('data: {"response":{"candidates":[{"content":{"parts":[{"text":"Partial."}]}}]}}\n\n');
		});
		await assert.rejects(transcribeAntigravityDictation(pcm, controller.signal));
		assert.equal(calls, 1);
	});
});
