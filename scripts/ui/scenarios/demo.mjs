import { fileURLToPath } from "node:url";
import { runSeedScript } from "../scenario-registry.mjs";

export default {
	name: "demo",
	description: "Small fixed dataset: chat \"Learning about plants\", workspace \"Plant study\", topic \"Plants\", two graph nodes and a chain.",
	seed: (ctx) => runSeedScript(fileURLToPath(new URL("../seeds/demo.ts", import.meta.url)), ctx),
};
