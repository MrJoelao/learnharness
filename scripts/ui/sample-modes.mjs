import fs from "node:fs";
import path from "node:path";
import { mergePluginsState, trustPlugins } from "./plugin-install.mjs";

export const SAMPLE_MODES = ["concurrency-lab", "multi-mode", "algo-visualizer", "quantum-sim"];

const PLUGINS_STATE = {
	version: 1,
	enabled: {
		"coding-questions": false,
		"drawing-pad": false,
		flashcards: true,
		"rich-code-blocks": true,
		"concurrency-lab": true,
		"multi-mode": true,
		"algo-visualizer": true,
		"quantum-sim": true,
	},
};

/**
 * Seed a data dir with the four example study modes, enabled and trusted.
 * Never reads a real user profile.
 * @param {string} root repo root
 * @param {string} dataDir
 */
export function seedSampleModes(root, dataDir) {
	const pluginsDir = path.join(dataDir, "plugins");
	fs.mkdirSync(pluginsDir, { recursive: true });
	for (const id of SAMPLE_MODES) {
		fs.cpSync(path.join(root, "examples", "plugins", id), path.join(pluginsDir, id), { recursive: true });
	}
	mergePluginsState(dataDir, PLUGINS_STATE.enabled);
	const { errors } = trustPlugins(root, dataDir, SAMPLE_MODES);
	if (Object.keys(errors).length) throw new Error(`sample modes trust step failed:\n${JSON.stringify(errors)}`);
}
