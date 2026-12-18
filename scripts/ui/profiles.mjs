import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * Demo records: chat "Learning about plants" (generated id), messages
 * demo-user and demo-assistant; workspace workspace_00000000-0000-4000-8000-000000000001
 * "Plant study"; topic tp_demo0001 "Plants"; graph nodes n_demo_sunlight
 * and n_demo_photosynthesis, chain arg_demo, and one study interval.
 */
export const PROFILES = /** @type {const} */ (["empty", "demo"]);
/** @typedef {(typeof PROFILES)[number]} Profile */
/**
 * Fill a fresh data dir for the given profile.
 * @param {Profile} profile
 * @param {string} dataDir
 * @returns {Promise<void>}
 */
export async function seedProfile(profile, dataDir) {
	if (profile === "empty") return;
	const result = spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./demo-seed.ts", import.meta.url))], {
		env: { ...process.env, LH_DATA_DIR: dataDir }, encoding: "utf8",
	});
	if (result.status !== 0) throw new Error(`demo seed failed: ${result.stderr}`);
}
