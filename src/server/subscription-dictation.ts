import { DICTATION_MAX_SECONDS, DICTATION_SUBSCRIPTION_MAX_SECONDS } from "../core/dictation.ts";

export const SUBSCRIPTION_SAMPLE_RATE = 24_000;
/** Per-request limit accepted by Codex and Antigravity transcription backends (2 minutes). */
export const SUBSCRIPTION_CHUNK_MAX_BYTES = SUBSCRIPTION_SAMPLE_RATE * 2 * DICTATION_SUBSCRIPTION_MAX_SECONDS;
/** Maximum total recording length accepted before chunking (10 minutes). */
export const SUBSCRIPTION_MAX_BYTES = SUBSCRIPTION_SAMPLE_RATE * 2 * DICTATION_MAX_SECONDS;
export const INVALID_SUBSCRIPTION_AUDIO_ERROR = "Invalid dictation audio. Record up to ten minutes and try again.";

/** Split 16-bit mono PCM into contiguous sample-aligned slices at most `maxChunkBytes`
 * long, preferring the quietest 20 ms frame near the end of each window so words are
 * less likely to be cut at chunk boundaries. */
export function splitSubscriptionPcm(
	pcm: Buffer,
	maxChunkBytes = SUBSCRIPTION_CHUNK_MAX_BYTES,
	sampleRate = SUBSCRIPTION_SAMPLE_RATE,
): Buffer[] {
	if (!pcm.length) return [];
	if (pcm.length <= maxChunkBytes) return [pcm];
	const totalSamples = Math.floor(pcm.length / 2);
	const maxSamples = Math.floor(maxChunkBytes / 2);
	const frame = Math.max(1, Math.floor(0.02 * sampleRate));
	const searchWindow = Math.min(Math.floor(10 * sampleRate), Math.floor(maxSamples / 3));
	const chunks: Buffer[] = [];
	let start = 0;
	while (totalSamples - start > maxSamples) {
		const searchFrom = start + maxSamples - searchWindow;
		const searchTo = start + maxSamples - frame;
		let best = start + maxSamples;
		let bestEnergy = Infinity;
		for (let at = searchFrom; at <= searchTo; at += frame) {
			let energy = 0;
			for (let i = at; i < at + frame; i++) {
				const sample = pcm.readInt16LE(i * 2);
				energy += sample * sample;
			}
			if (energy <= bestEnergy) {
				bestEnergy = energy;
				best = at + Math.floor(frame / 2);
			}
		}
		chunks.push(pcm.subarray(start * 2, best * 2));
		start = best;
	}
	chunks.push(pcm.subarray(start * 2, pcm.length));
	return chunks;
}

/** Join non-empty trimmed chunk transcripts with a single space. */
export function joinDictationTranscripts(parts: readonly string[]): string {
	return parts.map((part) => part.trim()).filter(Boolean).join(" ");
}
