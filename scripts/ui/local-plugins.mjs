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
	for (const devOnly of ["dev", "harness.json"]) {
		if (fs.existsSync(path.join(dist, devOnly))) throw new BundleError(`${dist}/${devOnly} is dev-only content and must not ship in a bundle`);
	}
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

/**
 * Every existing ancestor of the install targets must be a real directory (not a symlink) inside the real scratch.
 * @param {string} scratch
 * @param {string[]} paths
 */
function assertRealInside(scratch, paths) {
	const realScratch = fs.realpathSync(scratch);
	for (const p of paths) {
		let stat;
		try {
			stat = fs.lstatSync(p);
		} catch {
			continue;
		}
		if (stat.isSymbolicLink() || !stat.isDirectory() || !(fs.realpathSync(p) + path.sep).startsWith(realScratch + path.sep)) {
			throw new BundleError(`refusing to install through ${p}: not a real directory inside ${scratch}`);
		}
	}
}

/**
 * Copy the bundles to a staging data dir inside the scratch and run the host's validation (snapshot rules) there.
 * Nothing in the live data dir is touched; throws BundleError on any invalid bundle.
 * @param {{ root: string, scratch: string, bundles: { id: string, dist: string }[] }} args
 * @returns {string} staging data dir, to pass to installBundles
 */
export function stageBundles({ root, scratch, bundles }) {
	assertRealInside(scratch, [scratch]);
	const stageDir = fs.mkdtempSync(path.join(scratch, "stage."));
	try {
		for (const { id, dist } of bundles) {
			const dest = path.join(stageDir, "plugins", id, "dist");
			fs.mkdirSync(path.dirname(dest), { recursive: true });
			fs.cpSync(dist, dest, { recursive: true, dereference: false });
		}
		const { errors } = trustPlugins(root, stageDir, bundles.map(({ id }) => id));
		const failed = Object.entries(errors);
		if (failed.length) throw new BundleError(failed.map(([id, message]) => `${id}: ${message}`).join("\n"));
	} catch (error) {
		fs.rmSync(stageDir, { recursive: true, force: true });
		throw error;
	}
	return stageDir;
}

/**
 * Swap the staged dists into <dataDir>/plugins/<id>/dist (replacing a previous dist, keeping plugin data),
 * enable the plugins and community plugins, then record trust through the host helpers.
 * @param {{ root: string, scratch: string, dataDir: string, bundles: { id: string, dist: string }[], stageDir?: string }} args
 * @returns {Record<string, string>} revision per id
 */
export function installBundles({ root, scratch, dataDir, bundles, stageDir }) {
	if (!bundles.length) return {};
	const staged = stageDir ?? stageBundles({ root, scratch, bundles });
	try {
		const pluginsDir = path.join(dataDir, "plugins");
		const destOf = (id) => path.join(pluginsDir, id, "dist");
		assertRealInside(scratch, [dataDir, path.join(dataDir, "sync"), pluginsDir, ...bundles.flatMap(({ id }) => [path.dirname(destOf(id)), destOf(id)])]);
		const stateFile = path.join(dataDir, "plugins-state.json");
		if (fs.lstatSync(stateFile, { throwIfNoEntry: false })?.isSymbolicLink()) throw new BundleError(`refusing to write through symlink ${stateFile}`);
		for (const { id } of bundles) {
			fs.rmSync(destOf(id), { recursive: true, force: true });
			fs.mkdirSync(path.dirname(destOf(id)), { recursive: true });
			fs.renameSync(path.join(staged, "plugins", id, "dist"), destOf(id));
		}
	} finally {
		fs.rmSync(staged, { recursive: true, force: true });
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
const withTimeout = (ms, signal) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));

/**
 * Poll GET /api/plugins until every id is active; an error status, a non-empty error (e.g. disabled by approval) or timeout throws.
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
			const res = await fetch(`${url}/api/plugins`, { signal: withTimeout(10_000, signal) });
			if (res.ok) {
				last = (await res.json()).plugins ?? [];
				const mine = ids.map((id) => last.find((p) => p.id === id));
				const bad = mine.find((p) => p?.status === "error" || p?.error);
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
 * @param {AbortSignal} [signal]
 */
export async function describePlugins(url, ids, openModes = [], signal) {
	const api = async (route, init) => {
		const res = await fetch(`${url}${route}`, { ...init, signal: withTimeout(30_000, signal) });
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
export async function attachExistingWorkspaces(url, described, signal) {
	const res = await fetch(`${url}/api/workspaces`, { signal: withTimeout(30_000, signal) });
	const body = await res.json();
	const list = Array.isArray(body) ? body : (body.workspaces ?? []);
	for (const plugin of described) {
		plugin.workspaces = list
			.filter((w) => w.pluginId === plugin.id)
			.map((w) => ({ modeId: w.modeId, id: w.id, url: `${url}/workspaces/${w.id}` }));
	}
}
