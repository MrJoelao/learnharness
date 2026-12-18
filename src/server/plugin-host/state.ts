import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { PLUGIN_ID_PATTERN, parsePluginManifest } from "../../core/plugins.ts";
import { REPOSITORY_PATTERN, SHA256_PATTERN } from "../../core/community-catalog.ts";
import { catalogUpdateId } from "../community-plugin-updates.ts";
import type { Package } from "./types.ts";

export interface CatalogInstall { repository: string; revision: string; tree: string }
export interface State { version: 1; enabled: Record<string, boolean>; /** Absent until a choice is stored. */ communityEnabled?: boolean; catalog: Record<string, CatalogInstall>; automaticUpdates: Record<string, string> }
export const exists = (p: string) => { try { fs.lstatSync(p); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e; } };
export const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const safeSegment = (p: string) => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(p);
export function readStateSource(filename: string): Buffer | undefined {
	if (!exists(filename)) return undefined;
	if (!fs.lstatSync(filename).isFile() || fs.lstatSync(filename).isSymbolicLink()) throw new Error("Unsafe plugins-state.json");
	return fs.readFileSync(/* turbopackIgnore: true */ filename);
}
export function readState(filename: string): State { return parseState(readStateSource(filename)); }
export function parseState(source: Buffer | undefined): State {
	if (source === undefined) return { version: 1, enabled: Object.create(null), communityEnabled: false, catalog: Object.create(null), automaticUpdates: Object.create(null) };
	const value: unknown = JSON.parse(source.toString("utf8"));
	if (!object(value) || value.version !== 1 || !object(value.enabled)) throw new Error("Invalid or unsupported plugins-state.json");
	const enabled: Record<string, boolean> = Object.create(null);
	for (const [id, flag] of Object.entries(value.enabled)) {
		if (!PLUGIN_ID_PATTERN.test(id) || typeof flag !== "boolean") throw new Error("Invalid plugins-state.json enabled entry");
		enabled[id] = flag;
	}
	if (value.communityEnabled !== undefined && typeof value.communityEnabled !== "boolean") throw new Error("Invalid community plugin mode");
	const catalog: State["catalog"] = Object.create(null);
	if (value.catalog !== undefined) {
		if (!object(value.catalog)) throw new Error("Invalid catalog plugin state");
		for (const [id, install] of Object.entries(value.catalog)) {
			if (!PLUGIN_ID_PATTERN.test(id) || !object(install) || typeof install.repository !== "string" || !REPOSITORY_PATTERN.test(install.repository) || typeof install.revision !== "string" || !SHA256_PATTERN.test(install.revision) || typeof install.tree !== "string" || !SHA256_PATTERN.test(install.tree)) throw new Error("Invalid catalog plugin state entry");
			catalog[id] = { repository: install.repository, revision: install.revision, tree: install.tree };
		}
	}
	const automaticUpdates: State["automaticUpdates"] = Object.create(null);
	if (value.automaticUpdates !== undefined) {
		if (!Array.isArray(value.automaticUpdates)) throw new Error("Invalid automatic plugin update preferences");
		for (const item of value.automaticUpdates) {
			if (!object(item) || typeof item.id !== "string" || !catalogUpdateId(item.id) || typeof item.repository !== "string" || !REPOSITORY_PATTERN.test(item.repository) || Object.hasOwn(automaticUpdates, item.id)) throw new Error("Invalid automatic plugin update preference");
			automaticUpdates[item.id] = item.repository;
		}
	}
	return { version: 1, enabled, communityEnabled: value.communityEnabled, catalog, automaticUpdates };
}
export function writeState(filename: string, state: State | Buffer): void {
	let serialized: string | Buffer;
	if (Buffer.isBuffer(state)) serialized = state;
	else {
		const { automaticUpdates, ...existing } = state;
		const optedIn = Object.keys(automaticUpdates).sort().map(id => ({ id, repository: automaticUpdates[id] }));
		serialized = JSON.stringify(optedIn.length ? { ...existing, automaticUpdates: optedIn } : existing);
	}
	const temp = `${filename}.${randomUUID()}.tmp`;
	try {
		const fd = fs.openSync(temp, "wx", 0o600);
		try { fs.writeFileSync(fd, serialized); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
		fs.renameSync(temp, filename);
	} catch (error) {
		if (exists(temp)) fs.unlinkSync(temp);
		throw error;
	}
}
export function regularFile(root: string, relative: string): string {
	const segments = relative.split("/");
	if (!segments.every(safeSegment)) throw new Error("Invalid plugin file path");
	let current = root;
	if (!fs.lstatSync(root).isDirectory() || fs.lstatSync(root).isSymbolicLink()) throw new Error("Unsafe plugin directory");
	const realRoot = fs.realpathSync(/* turbopackIgnore: true */ root);
	for (let i = 0; i < segments.length; i++) {
		current = path.join(current, segments[i]!);
		const stat = fs.lstatSync(current);
		if (stat.isSymbolicLink() || (i === segments.length - 1 ? !stat.isFile() : !stat.isDirectory())) throw new Error("Symlinks and non-files are not plugin assets");
		const real = fs.realpathSync(/* turbopackIgnore: true */ current);
		if (!real.startsWith(realRoot + path.sep)) throw new Error("Plugin file escapes its package");
	}
	return current;
}
export function pluginRoot(directory: string): void {
	const stat = fs.lstatSync(directory);
	if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe plugin directory");
}
export function snapshot(rootDirectory: string, id: string, appVersion: string, origin: "core" | "community"): Package {
	pluginRoot(rootDirectory);
	const directory = origin === "core" ? rootDirectory : path.join(/* turbopackIgnore: true */ rootDirectory, "dist");
	if (!exists(directory)) throw new Error("Missing plugin build: expected dist/manifest.json. Build the plugin into dist/ or install a built package there.");
	pluginRoot(directory);
	const files = new Map<string, Buffer>();
	const manifestBytes = fs.readFileSync(/* turbopackIgnore: true */ regularFile(directory, "manifest.json"));
	const manifest = Object.freeze(parsePluginManifest(JSON.parse(manifestBytes.toString("utf8")), id, appVersion));
	function collect(relative: string): void {
		for (const name of fs.readdirSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ directory, relative)).sort()) {
			if (!safeSegment(name) || (!relative && name === "data")) continue;
			const file = relative ? `${relative}/${name}` : name;
			const stat = fs.lstatSync(path.join(directory, file));
			if (stat.isSymbolicLink()) throw new Error(`Symlinks are not allowed in plugin package files: ${file}`);
			if (stat.isDirectory()) {
				if (file === "assets" || file.startsWith("assets/")) collect(file);
			} else if (stat.isFile()) files.set(file, fs.readFileSync(/* turbopackIgnore: true */ regularFile(directory, file)));
			else throw new Error(`Invalid plugin file: ${file}`);
		}
	}
	collect("");
	for (const entry of [manifest.main, manifest.backend, manifest.styles]) if (entry && !files.has(entry)) throw new Error(`Missing plugin entry: ${entry}`);
	const hash = createHash("sha256");
	for (const [file, bytes] of files) { hash.update(`${file.length}:${file}:${bytes.length}:`); hash.update(bytes); }
	return { rootDirectory, directory, files, info: { id, origin, manifest, enabled: false, status: "disabled", revision: hash.digest("hex") } };
}
