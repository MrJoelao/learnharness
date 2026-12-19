import { fileURLToPath } from "node:url";
import { runSeedScript } from "../scenario-registry.mjs";

export default {
	name: "populated",
	description: "Synthetic bulk data: 40 chats of 12 messages, 120 graph nodes with chains, 12 topics, 5 workspaces.",
	seed: (ctx) => runSeedScript(fileURLToPath(new URL("../seeds/populated.ts", import.meta.url)), ctx),
};
