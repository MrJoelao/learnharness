import { fileURLToPath } from "node:url";
import { runSeedScript } from "../scenario-registry.mjs";

export default {
	name: "long-content",
	description: "Overflow stress data: huge messages and code lines, unbroken tokens, very long chat/topic/workspace titles and graph labels.",
	seed: (ctx) => runSeedScript(fileURLToPath(new URL("../seeds/long-content.ts", import.meta.url)), ctx),
};
