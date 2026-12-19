/** Deterministic filler text: a seeded PRNG over a fixed word list. */

const WORDS = ["alpha", "bridge", "cipher", "delta", "ember", "forest", "granite", "harbor", "island", "juniper", "kernel", "lantern", "meadow", "nebula", "orchid", "pillar", "quartz", "river", "signal", "timber", "umbra", "velvet", "willow", "zephyr"];

function seedOf(seed: string): number {
	let h = 2166136261;
	for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
	return h >>> 0;
}

function prng(seed: string): () => number {
	let a = seedOf(seed);
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

export function hashKey(text: string): string {
	return seedOf(text).toString(16);
}

export function longText(paragraphs: number, seed = "lh-test", codeBlocks = 0): string {
	const next = prng(seed);
	const word = () => WORDS[Math.floor(next() * WORDS.length)]!;
	const blocks: string[] = [];
	for (let p = 0; p < paragraphs; p++) {
		const sentences = Array.from({ length: 3 }, () => {
			const words = Array.from({ length: 8 + Math.floor(next() * 6) }, word);
			return `${words[0]!.charAt(0).toUpperCase()}${words[0]!.slice(1)} ${words.slice(1).join(" ")}.`;
		});
		blocks.push(`${p === 0 ? "## " : ""}${sentences.join(" ")}`);
		if (p < codeBlocks) blocks.push(`\`\`\`ts\nexport function ${word()}${p}(input: number): number {\n\treturn input * ${p + 2};\n}\n\`\`\``);
	}
	return blocks.join("\n\n");
}
