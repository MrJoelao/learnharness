import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DICTATION_MAX_PCM_BYTES, dictationMaxPcmBytes } from "../src/core/dictation.ts";
import { transcribeCodexDictation, MAX_DICTATION_BYTES } from "../src/server/codex-dictation.ts";
import {
	SUBSCRIPTION_CHUNK_MAX_BYTES,
	SUBSCRIPTION_MAX_BYTES,
	SUBSCRIPTION_SAMPLE_RATE,
	joinDictationTranscripts,
	splitSubscriptionPcm,
} from "../src/server/subscription-dictation.ts";

function tonePcm(bytes: number, amplitude = 1000): Buffer {
	const buf = Buffer.alloc(bytes);
	for (let offset = 0; offset < buf.length; offset += 2) {
		buf.writeInt16LE(offset % 4 === 0 ? amplitude : -amplitude, offset);
	}
	return buf;
}

describe("dictation limits", () => {
	it("allows Codex and Antigravity to record up to the 10-minute batch limit", () => {
		assert.equal(dictationMaxPcmBytes("codex"), DICTATION_MAX_PCM_BYTES);
		assert.equal(dictationMaxPcmBytes("antigravity"), DICTATION_MAX_PCM_BYTES);
		assert.equal(dictationMaxPcmBytes("openai"), DICTATION_MAX_PCM_BYTES);
		assert.equal(dictationMaxPcmBytes("parakeet"), DICTATION_MAX_PCM_BYTES);
		assert.equal(MAX_DICTATION_BYTES, SUBSCRIPTION_CHUNK_MAX_BYTES);
		assert.equal(SUBSCRIPTION_MAX_BYTES, SUBSCRIPTION_CHUNK_MAX_BYTES * 5);
	});
});

describe("splitSubscriptionPcm", () => {
	it("returns empty array for empty audio and single slice at or below the chunk limit", () => {
		assert.deepEqual(splitSubscriptionPcm(Buffer.alloc(0)), []);
		const exact = Buffer.alloc(SUBSCRIPTION_CHUNK_MAX_BYTES);
		const chunks = splitSubscriptionPcm(exact);
		assert.equal(chunks.length, 1);
		assert.equal(chunks[0]!.length, SUBSCRIPTION_CHUNK_MAX_BYTES);
		assert.equal(chunks[0], exact);
	});

	it("splits audio longer than maxChunkBytes without gaps, overlap, or odd byte lengths", () => {
		const sampleRate = 1_000;
		const maxChunkBytes = 2_000; // 1000 samples
		const pcm = tonePcm(5_200, 1200);
		const chunks = splitSubscriptionPcm(pcm, maxChunkBytes, sampleRate);
		assert.ok(chunks.length >= 3);
		for (const chunk of chunks) {
			assert.ok(chunk.length > 0);
			assert.equal(chunk.length % 2, 0);
			assert.ok(chunk.length <= maxChunkBytes);
		}
		assert.deepEqual(Buffer.concat(chunks), pcm);
	});

	it("prefers a quiet frame inside the search window when splitting", () => {
		const sampleRate = 1_000; // 20 ms frame = 20 samples
		const maxChunkBytes = 400; // 200 samples; searchWindow = min(10000, 66) = 66 => frames at 134, 154, 174
		const pcm = tonePcm(500, 5000); // 250 samples
		// Carve a silent 20-sample frame at sample 154..174 (midpoint = 164).
		pcm.fill(0, 154 * 2, 174 * 2);
		const chunks = splitSubscriptionPcm(pcm, maxChunkBytes, sampleRate);
		assert.equal(chunks.length, 2);
		assert.equal(chunks[0]!.length, 164 * 2);
		assert.equal(chunks[1]!.length, 86 * 2);
		assert.deepEqual(Buffer.concat(chunks), pcm);
	});

	it("splits a full 10-minute recording into sample-aligned <=2-minute chunks", () => {
		const full = tonePcm(SUBSCRIPTION_MAX_BYTES, 800);
		const chunks = splitSubscriptionPcm(full);
		assert.ok(chunks.length >= 5 && chunks.length <= 6);
		let total = 0;
		for (const chunk of chunks) {
			assert.equal(chunk.length % 2, 0);
			assert.ok(chunk.length <= SUBSCRIPTION_CHUNK_MAX_BYTES);
			total += chunk.length;
		}
		assert.equal(total, SUBSCRIPTION_MAX_BYTES);
	});
});

describe("joinDictationTranscripts", () => {
	it("trims parts, skips blanks, and joins with single spaces", () => {
		assert.equal(joinDictationTranscripts([]), "");
		assert.equal(joinDictationTranscripts(["", "   "]), "");
		assert.equal(joinDictationTranscripts(["  Hello. ", "", "World.  ", "  ", "Again."]), "Hello. World. Again.");
	});
});

describe("transcribeCodexDictation chunking", () => {
	it("rejects empty, odd-length, and >10-minute recordings", async () => {
		const signal = new AbortController().signal;
		await assert.rejects(transcribeCodexDictation(Buffer.alloc(0), signal), /Invalid dictation audio/);
		await assert.rejects(transcribeCodexDictation(Buffer.alloc(4801), signal), /Invalid dictation audio/);
		await assert.rejects(transcribeCodexDictation(Buffer.alloc(SUBSCRIPTION_MAX_BYTES + 2), signal), /Invalid dictation audio/);
	});

	it("returns empty string for audio shorter than the minimum threshold without authenticating", async () => {
		let authCalls = 0;
		const result = await transcribeCodexDictation(Buffer.alloc(2400), new AbortController().signal, undefined, {
			auth: async () => {
				authCalls++;
				return {};
			},
			transcribeChunk: async () => {
				assert.fail("should not transcribe short audio");
			},
		});
		assert.equal(result, "");
		assert.equal(authCalls, 0);
	});

	it("authenticates once, sends unique session IDs per chunk, and joins text", async () => {
		const pcm = Buffer.concat([tonePcm(SUBSCRIPTION_CHUNK_MAX_BYTES), tonePcm(SUBSCRIPTION_SAMPLE_RATE * 2)]);
		let authCalls = 0;
		const seen: { length: number; sessionId: string | undefined; language: string | undefined }[] = [];
		const replies = ["First part.", "  Second part. "];

		const result = await transcribeCodexDictation(pcm, new AbortController().signal, "en", {
			auth: async () => {
				authCalls++;
				return { authorization: "Bearer test", "x-session-id": "initial" };
			},
			transcribeChunk: async (chunk, headers, _signal, language) => {
				seen.push({ length: chunk.length, sessionId: headers["x-session-id"], language });
				assert.equal(headers.authorization, "Bearer test");
				return replies[seen.length - 1] ?? "";
			},
		});

		assert.equal(authCalls, 1);
		assert.equal(seen.length, 2);
		for (const call of seen) {
			assert.ok(call.length <= SUBSCRIPTION_CHUNK_MAX_BYTES);
			assert.ok(call.length >= 4_800);
			assert.equal(call.language, "en");
			assert.ok(call.sessionId && call.sessionId !== "initial");
		}
		assert.equal(new Set(seen.map((c) => c.sessionId)).size, seen.length);
		assert.equal(result, "First part. Second part.");
	});

	it("skips a trailing chunk shorter than the minimum threshold", async () => {
		const pcm = Buffer.concat([tonePcm(SUBSCRIPTION_CHUNK_MAX_BYTES), Buffer.alloc(2_000)]);
		const lengths: number[] = [];
		const result = await transcribeCodexDictation(pcm, new AbortController().signal, undefined, {
			auth: async () => ({ authorization: "Bearer test" }),
			transcribeChunk: async (chunk) => {
				lengths.push(chunk.length);
				return "Only first chunk.";
			},
		});
		assert.equal(lengths.length, 1);
		assert.ok(lengths[0]! <= SUBSCRIPTION_CHUNK_MAX_BYTES);
		assert.equal(result, "Only first chunk.");
	});

	it("sends exactly one chunk at the exact 2-minute boundary", async () => {
		const pcm = tonePcm(SUBSCRIPTION_CHUNK_MAX_BYTES);
		const lengths: number[] = [];
		const result = await transcribeCodexDictation(pcm, new AbortController().signal, undefined, {
			auth: async () => ({ authorization: "Bearer test" }),
			transcribeChunk: async (chunk) => {
				lengths.push(chunk.length);
				return "Boundary ok.";
			},
		});
		assert.deepEqual(lengths, [SUBSCRIPTION_CHUNK_MAX_BYTES]);
		assert.equal(result, "Boundary ok.");
	});

	it("propagates a chunk error instead of returning partial text", async () => {
		const pcm = tonePcm(SUBSCRIPTION_CHUNK_MAX_BYTES + 96_000);
		let calls = 0;
		await assert.rejects(
			transcribeCodexDictation(pcm, new AbortController().signal, undefined, {
				auth: async () => ({ authorization: "Bearer test" }),
				transcribeChunk: async () => {
					calls++;
					if (calls === 1) return "First part.";
					throw new Error("Codex dictation could not transcribe this recording.");
				},
			}),
			/could not transcribe/,
		);
		assert.equal(calls, 2);
	});

	it("stops before the next chunk when aborted", async () => {
		const pcm = tonePcm(SUBSCRIPTION_CHUNK_MAX_BYTES + 96_000);
		const controller = new AbortController();
		let calls = 0;
		await assert.rejects(
			transcribeCodexDictation(pcm, controller.signal, undefined, {
				auth: async () => ({ authorization: "Bearer test" }),
				transcribeChunk: async () => {
					calls++;
					controller.abort();
					return "First part.";
				},
			}),
		);
		assert.equal(calls, 1);
	});
});
