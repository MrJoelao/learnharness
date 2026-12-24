// What `ui:check` may point a browser at: loopback only, and only the QA instance
// recorded by the lifecycle lock (never the user's standing dev servers).

import { isLockOwnerAlive, lockPath, readLock } from "./instance.mjs";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Parse `raw` and require an http(s) loopback URL.
 * @param {string} raw
 * @returns {URL}
 */
export function assertLoopbackUrl(raw) {
	let url;
	try {
		url = new URL(raw);
	} catch {
		throw new Error(`not a valid URL: ${raw}`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`only http(s) URLs are allowed: ${raw}`);
	if (!LOOPBACK_HOSTS.has(url.hostname)) throw new Error(`refusing non-loopback host "${url.hostname}" (allowed: localhost, 127.0.0.1, [::1])`);
	return url;
}

/**
 * Require that the URL's port is the running QA instance recorded in the lock.
 * @param {URL} url
 * @param {import("./instance.mjs").LockRecord | null} lock
 * @param {(lock: import("./instance.mjs").LockRecord) => boolean} [alive]
 */
export function assertQaInstance(url, lock, alive = isLockOwnerAlive) {
	if (!lock || !alive(lock)) throw new Error("no running QA instance recorded for this checkout; start one with `npm run ui:dev` (or pass --allow-unregistered)");
	if (String(lock.port) !== url.port) throw new Error(`port ${url.port || "(default)"} is not the QA instance (lock records port ${lock.port}); pass --allow-unregistered to override`);
}

/** @param {string} raw @param {{ allowUnregistered?: boolean }} [options] @returns {URL} */
export function assertAllowedTarget(raw, { allowUnregistered = false } = {}) {
	const url = assertLoopbackUrl(raw);
	if (!allowUnregistered) assertQaInstance(url, readLock(lockPath()));
	return url;
}

/**
 * Resolve a route against the approved base and require the same origin
 * (absolute and protocol-relative routes would otherwise escape it).
 * @param {string} route @param {string | URL} base @returns {URL}
 */
export function resolveRoute(route, base) {
	const baseUrl = new URL(base);
	const url = new URL(route, baseUrl);
	if (url.origin !== baseUrl.origin) throw new Error(`route "${route}" leaves the approved origin ${baseUrl.origin}`);
	return url;
}
