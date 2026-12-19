import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const SAMPLE_MODES = ["concurrency-lab", "multi-mode", "algo-visualizer", "quantum-sim"];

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

// Gira sotto tsx: plugin-host.ts usa sintassi che lo type stripping di Node rifiuta.
const TRUST_SCRIPT = `
import fs from "node:fs";
import path from "node:path";
import { computeCommunityPluginRevision, recordTrustedCommunityPlugin, trustedPluginsPathFor } from "./src/server/plugin-host/index.ts";
const pluginsDir = path.join(process.env.DATA_DIR, "plugins");
const { version } = JSON.parse(fs.readFileSync("package.json", "utf8"));
for (const id of process.env.IDS.split(" ")) {
	const revision = computeCommunityPluginRevision(path.join(pluginsDir, id), id, version);
	recordTrustedCommunityPlugin(trustedPluginsPathFor(pluginsDir), id, revision);
}
`;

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
	fs.writeFileSync(path.join(dataDir, "plugins-state.json"), `${JSON.stringify(PLUGINS_STATE, null, "\t")}\n`);
	const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", TRUST_SCRIPT], {
		cwd: root,
		env: { ...process.env, DATA_DIR: dataDir, IDS: SAMPLE_MODES.join(" ") },
		encoding: "utf8",
	});
	if (result.status !== 0) throw new Error(`sample modes trust step failed:\n${result.stderr}`);
}
