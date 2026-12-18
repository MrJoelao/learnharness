// Load explicitly selected local plugin bundles into an isolated instance's data dir.
// Generic: nothing here knows a plugin id. Validation is the host's own (snapshot/parsePluginManifest, run via plugin-install.mjs).

import fs from "node:fs";
import path from "node:path";
import { mergePluginsState, trustPlugins } from "./plugin-install.mjs";

const PLUGIN_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Invalid bundle or failed install: the launcher exits 3. */
export class BundleError extends Error {
	exitCode = 3;
}

/**
 * Resolve `--plugin <dir>` (plugin root containing dist/, or the dist dir itself) and reject unsafe bundles.
 * @param {string} input
 * @returns {{ id: string, dist: string }}
 */
export function inspectBundle(input) {
	if (!input) throw new BundleError("--plugin needs a directory");
	if (input.split(/[\\/]/).includes("..")) throw new BundleError(`path traversal in --plugin ${input}`);
	let resolved;
	try {
		if (fs.lstatSync(input).isSymbolicLink()) throw new BundleError(`${input} is a symlink`);
		resolved = fs.realpathSync(input);
	} catch (error) {
		if (error instanceof BundleError) throw error;
		throw new BundleError(`no such plugin directory ${input}`);
	}
	const nested = path.join(resolved, "dist");
	const dist = fs.existsSync(path.join(nested, "manifest.json")) || !fs.existsSync(path.join(resolved, "manifest.json")) ? nested : resolved;
	const manifestFile = path.join(dist, "manifest.json");
	if (!fs.existsSync(dist) || !fs.existsSync(manifestFile)) throw new BundleError(`${input}: missing dist/manifest.json`);
	if (fs.lstatSync(dist).isSymbolicLink()) throw new BundleError(`${dist} is a symlink`);
	assertNoSymlinks(dist);
	let manifest;
	try {
		manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
	} catch (error) {
		throw new BundleError(`${manifestFile}: not valid JSON (${error.message})`);
	}
	if (typeof manifest?.id !== "string" || !PLUGIN_ID_PATTERN.test(manifest.id)) throw new BundleError(`${manifestFile}: invalid plugin id`);
	return { id: manifest.id, dist };
}

/** @param {string} dir */
function assertNoSymlinks(dir) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const file = path.join(dir, entry.name);
		if (entry.isSymbolicLink()) throw new BundleError(`symlink not allowed in plugin bundle: ${file}`);
		if (entry.isDirectory()) assertNoSymlinks(file);
	}
}

/**
 * Pre-boot checks for the whole request: each bundle, duplicates, collisions with core (or other reserved) ids.
 * @param {string[]} inputs
 * @param {{ reservedIds?: Iterable<string> }} [options]
 * @returns {{ id: string, dist: string }[]}
 */
export function planBundles(inputs, { reservedIds = [] } = {}) {
	const reserved = new Set(reservedIds);
	const seen = new Map();
	return inputs.map((input) => {
		const bundle = inspectBundle(input);
		if (reserved.has(bundle.id)) throw new BundleError(`plugin id "${bundle.id}" collides with a built-in plugin`);
		if (seen.has(bundle.id)) throw new BundleError(`duplicate plugin id "${bundle.id}" (${seen.get(bundle.id)} and ${input})`);
		seen.set(bundle.id, input);
		return bundle;
	});
}

/** @param {string} child @param {string} parent */
function assertInside(child, parent) {
	const relative = path.relative(parent, child);
	if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error(`refusing to write ${child} outside ${parent}`);
}

/**
 * Copy each bundle's dist into <dataDir>/plugins/<id>/dist (replacing a previous dist, keeping plugin data),
 * enable the plugins and community plugins, then validate + trust through the host helpers.
 * @param {{ root: string, scratch: string, dataDir: string, bundles: { id: string, dist: string }[] }} args
 * @returns {Record<string, string>} revision per id
 */
export function installBundles({ root, scratch, dataDir, bundles }) {
	if (!bundles.length) return {};
	const pluginsDir = path.join(dataDir, "plugins");
	assertInside(pluginsDir, scratch);
	for (const { id, dist } of bundles) {
		const dest = path.join(pluginsDir, id, "dist");
		assertInside(dest, scratch);
		fs.rmSync(dest, { recursive: true, force: true });
		fs.mkdirSync(path.dirname(dest), { recursive: true });
		fs.cpSync(dist, dest, { recursive: true, dereference: false });
	}
	mergePluginsState(dataDir, Object.fromEntries(bundles.map(({ id }) => [id, true])), { communityEnabled: true });
	const { revisions, errors } = trustPlugins(root, dataDir, bundles.map(({ id }) => id));
	const failed = Object.entries(errors);
	if (failed.length) throw new BundleError(failed.map(([id, message]) => `${id}: ${message}`).join("\n"));
	return revisions;
}

export class ActivationError extends Error {
	exitCode = 4;
}
export class ReadinessTimeout extends Error {
	exitCode = 5;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Poll GET /api/plugins until every id is active; an error status or timeout throws.
 * @param {string} url
 * @param {string[]} ids
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
 */
export async function waitPluginsActive(url, ids, { timeoutMs = 60_000, signal } = {}) {
	const deadline = Date.now() + timeoutMs;
	let last = [];
	for (;;) {
		signal?.throwIfAborted();
		try {
			const res = await fetch(`${url}/api/plugins`, { signal: AbortSignal.timeout(10_000) });
			if (res.ok) {
				last = (await res.json()).plugins ?? [];
				const mine = ids.map((id) => last.find((p) => p.id === id));
				const bad = mine.find((p) => p?.status === "error");
				if (bad) throw new ActivationError(`plugin ${bad.id} failed to activate: ${bad.error ?? "unknown error"}`);
				if (mine.every((p) => p?.status === "active")) return last;
			}
		} catch (error) {
			if (error instanceof ActivationError || signal?.aborted) throw error;
		}
		if (Date.now() > deadline) {
			const state = ids.map((id) => `${id}=${last.find((p) => p.id === id)?.status ?? "missing"}`).join(", ");
			throw new ReadinessTimeout(`plugins not active after ${timeoutMs / 1000}s (${state})`);
		}
		await sleep(500);
	}
}

/**
 * Describe the requested plugins and create the requested workspaces through the real API.
 * @param {string} url
 * @param {string[]} ids
 * @param {string[]} openModes mode ids to open
 */
export async function describePlugins(url, ids, openModes = []) {
	const api = async (route, init) => {
		const res = await fetch(`${url}${route}`, { ...init, signal: AbortSignal.timeout(30_000) });
		const body = await res.json().catch(() => ({}));
		if (!res.ok) throw new ActivationError(`${init?.method ?? "GET"} ${route} failed (${res.status}): ${body.error ?? JSON.stringify(body)}`);
		return body;
	};
	const { plugins } = await api("/api/plugins");
	const { modes } = await api("/api/plugins/modes");
	const out = ids.map((id) => {
		const info = plugins.find((p) => p.id === id);
		return {
			id,
			status: info?.status ?? "missing",
			...(info?.error ? { error: info.error } : {}),
			modes: modes.filter((m) => m.pluginId === id).map((m) => ({ modeId: m.id, name: m.name })),
			workspaces: [],
		};
	});
	for (const modeId of openModes) {
		const owners = out.filter((p) => p.modes.some((m) => m.modeId === modeId));
		if (owners.length !== 1) throw new ActivationError(owners.length ? `mode "${modeId}" is ambiguous between ${owners.map((p) => p.id).join(", ")}` : `no requested plugin provides mode "${modeId}"`);
		const { workspace } = await api("/api/workspaces", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ pluginId: owners[0].id, modeId }),
		});
		owners[0].workspaces.push({ modeId, id: workspace.id, url: `${url}/workspaces/${workspace.id}` });
	}
	return out;
}

/**
 * Existing workspaces of the given plugins (after a restart on a kept scratch).
 * @param {string} url
 * @param {{ id: string, workspaces: { modeId: string, id: string, url: string }[] }[]} described
 */
export async function attachExistingWorkspaces(url, described) {
	const res = await fetch(`${url}/api/workspaces`, { signal: AbortSignal.timeout(30_000) });
	const body = await res.json();
	const list = Array.isArray(body) ? body : (body.workspaces ?? []);
	for (const plugin of described) {
		plugin.workspaces = list
			.filter((w) => w.pluginId === plugin.id)
			.map((w) => ({ modeId: w.modeId, id: w.id, url: `${url}/workspaces/${w.id}` }));
	}
}
