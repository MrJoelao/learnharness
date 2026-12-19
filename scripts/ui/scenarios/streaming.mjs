import { fileURLToPath } from "node:url";
import { runSeedScript } from "../scenario-registry.mjs";

export default {
	name: "streaming",
	description: "Demo data plus the scripted test provider: a slow, progressive long markdown reply with code blocks (about 60 tokens/s).",
	seed: (ctx) => runSeedScript(fileURLToPath(new URL("../seeds/demo.ts", import.meta.url)), ctx),
	testProvider: { script: { steps: [{ kind: "longText", paragraphs: 12, codeBlocks: 3, seed: "streaming-scenario", pacing: { tokensPerSecond: 60, chunkSize: 4 } }] } },
};
