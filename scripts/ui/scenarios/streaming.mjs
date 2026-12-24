import { fileURLToPath } from "node:url";
import { runSeedScript } from "../scenario-registry.mjs";

export default {
	name: "streaming",
	description: "Demo data plus scripted slow, progressive long markdown replies with code blocks (about 60 tokens/s) for multiple turns.",
	seed: (ctx) => runSeedScript(fileURLToPath(new URL("../seeds/demo.ts", import.meta.url)), ctx),
	testProvider: { script: { steps: Array.from({ length: 20 }, (_, turn) => ({ kind: "longText", paragraphs: 12, codeBlocks: 3, seed: `streaming-scenario-${turn + 1}`, pacing: { tokensPerSecond: 60, chunkSize: 4 } })) } },
};
