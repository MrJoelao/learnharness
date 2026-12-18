/** Profiles an isolated UI instance can start with. */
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
	// Lo seeder demo arriva con T-2: fallire forte finche' non esiste.
	throw new Error(`profile "${profile}" is not implemented yet (seedProfile -> ${dataDir})`);
}
