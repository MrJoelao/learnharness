// Shared by sample-modes.mjs and local-plugins.mjs: merge plugins-state.json and record trust through the host's real helpers.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// Gira sotto tsx: plugin-host usa sintassi che lo type stripping di Node rifiuta.
// computeCommunityPluginRevision runs the host's snapshot() validation, so an invalid package fails here.
const TRUST_SCRIPT = `
import fs from "node:fs";
import path from "node:path";
import { computeCommunityPluginRevision, recordTrustedCommunityPlugin, trustedPluginsPathFor } from "./src/server/plugin-host/index.ts";
const pluginsDir = path.join(process.env.DATA_DIR, "plugins");
const { version } = JSON.parse(fs.readFileSync("package.json", "utf8"));
const revisions = {};
const errors = {};
for (const id of process.env.IDS.split(" ")) {
	try {
		const revision = computeCommunityPluginRevision(path.join(pluginsDir, id), id, version);
		recordTrustedCommunityPlugin(trustedPluginsPathFor(pluginsDir), id, revision);
		revisions[id] = revision;
	} catch (error) {
		errors[id] = error instanceof Error ? error.message : String(error);
	}
}
process.stdout.write("\\n@@RESULT@@" + JSON.stringify({ revisions, errors }));
`;

/**
 * Validate (host snapshot rules) and trust the packages already copied to <dataDir>/plugins/<id>/dist.
 * @param {string} root repo root
 * @param {string} dataDir
 * @param {string[]} ids
 * @returns {{ revisions: Record<string, string>, errors: Record<string, string> }}
 */
export function trustPlugins(root, dataDir, ids) {
	const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", TRUST_SCRIPT], {
		cwd: root,
		env: { ...process.env, DATA_DIR: dataDir, IDS: ids.join(" ") },
		encoding: "utf8",
	});
	const marker = result.stdout?.lastIndexOf("@@RESULT@@") ?? -1;
	if (result.status !== 0 || marker < 0) throw new Error(`plugin trust step failed:\n${result.stderr}`);
	return JSON.parse(result.stdout.slice(marker + "@@RESULT@@".length));
}

/**
 * Merge `enabled` (and optionally communityEnabled) into <dataDir>/plugins-state.json, keeping what is already there.
 * @param {string} dataDir
 * @param {Record<string, boolean>} enabled
 * @param {{ communityEnabled?: boolean }} [options]
 */
export function mergePluginsState(dataDir, enabled, { communityEnabled } = {}) {
	const file = path.join(dataDir, "plugins-state.json");
	let state = { version: 1, enabled: {} };
	try {
		state = JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		/* first write */
	}
	const merged = { ...state, version: 1, enabled: { ...state.enabled, ...enabled } };
	if (communityEnabled !== undefined) merged.communityEnabled = communityEnabled;
	fs.writeFileSync(file, `${JSON.stringify(merged, null, "\t")}\n`);
}
