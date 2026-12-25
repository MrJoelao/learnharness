/** Build app-owned packages only. Never installs into a learning-data profile. */
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parsePluginManifest, PLUGIN_ID_PATTERN } from "../src/core/plugins.ts";

const exists = filename => { try { fs.lstatSync(filename); return true; } catch (error) { if (error.code === "ENOENT") return false; throw error; } };
function directory(filename) {
	const stat = fs.lstatSync(filename);
	if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Unsafe Core plugin directory: ${filename}`);
}
export function readCoreCatalog(root) {
	const filename = path.join(root, "core-plugins.json");
	if (!fs.lstatSync(filename).isFile() || fs.lstatSync(filename).isSymbolicLink()) throw new Error("Unsafe Core plugin catalog");
	const ids = JSON.parse(fs.readFileSync(filename, "utf8"));
	if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string" || !PLUGIN_ID_PATTERN.test(id)) || new Set(ids).size !== ids.length) throw new Error("Invalid Core plugin catalog");
	return ids;
}
function safeTree(root) {
	directory(root);
	function visit(current) {
		for (const name of fs.readdirSync(current)) {
			if (/^(data|core-plugin-data|node_modules|src|tests|\.sdk|\.git)$/.test(name) || /^(\.env($|\.)|auth\.json($|\.)|(chatgpt|github-copilot|xai)-credentials\.json)/.test(name) || /\.(ts|tsx)$/.test(name) || /^(package|package-lock)\.json$/.test(name)) throw new Error(`Refusing unsafe Core package content: ${path.join(current, name)}`);
			const filename = path.join(current, name), stat = fs.lstatSync(filename);
			if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) throw new Error(`Unsafe Core package file: ${filename}`);
			if (stat.isDirectory()) visit(filename);
		}
	}
	visit(root);
}
function validatePackage(root, code, id) {
	safeTree(code);
	const appVersion = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
	const manifest = parsePluginManifest(JSON.parse(fs.readFileSync(path.join(code, "manifest.json"), "utf8")), id, appVersion);
	for (const entry of [manifest.main, manifest.backend, manifest.styles].filter(Boolean)) {
		if (!fs.lstatSync(path.join(code, entry)).isFile()) throw new Error(`Missing Core package entry: ${id}/${entry}`);
	}
}
export function validateCorePackages(root, packages) {
	directory(packages);
	const ids = readCoreCatalog(root);
	if (JSON.stringify(fs.readdirSync(packages).sort()) !== JSON.stringify([...ids].sort())) throw new Error("Core package directories do not match the catalog");
	for (const id of ids) validatePackage(root, path.join(packages, id), id);
}
function publicCodePermissions(root) {
	// A mkdtemp staging root is 0700; app code must also be readable by users
	// other than the build account. Never apply these modes to learner data.
	fs.chmodSync(root, 0o755);
	for (const name of fs.readdirSync(root)) {
		const file = path.join(root, name), stat = fs.lstatSync(file);
		if (stat.isDirectory()) publicCodePermissions(file);
		else fs.chmodSync(file, stat.mode & 0o111 ? 0o755 : 0o644);
	}
}
function runNpm(args, cwd) {
	if (!process.env.npm_execpath) throw new Error("Run through npm run plugins:build-core; run npm run plugins:setup first on a fresh checkout");
	const result = spawnSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, stdio: "inherit" });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`${path.basename(cwd)} build failed (${result.signal ?? result.status})`);
}
export function buildCorePlugins(root, { run = runNpm } = {}) {
	const ids = readCoreCatalog(root), source = path.join(root, "plugins"), out = path.join(root, "core-plugins");
	directory(source);
	if (exists(out)) safeTree(out); // Never clean away accidentally misplaced data or linked files.
	const staged = fs.mkdtempSync(path.join(root, ".core-plugins-build-"));
	const previous = path.join(root, `.core-plugins-backup-${randomUUID()}`);
	try {
		for (const id of ids) {
			const project = path.join(source, id), code = path.join(project, "dist");
			directory(project); if (exists(code)) safeTree(code);
			run(["run", "build"], project);
			validatePackage(root, code, id);
			fs.cpSync(code, path.join(staged, id), { recursive: true });
		}
		validateCorePackages(root, staged);
		publicCodePermissions(staged);
		const hadPrevious = exists(out);
		if (hadPrevious) fs.renameSync(out, previous);
		try { fs.renameSync(staged, out); }
		catch (error) { if (hadPrevious) fs.renameSync(previous, out); throw error; }
		if (hadPrevious) fs.rmSync(previous, { recursive: true });
		console.log(`[core-plugins] built ${ids.join(", ")} into ${out}`);
	} finally { if (exists(staged)) fs.rmSync(staged, { recursive: true, force: true }); }
}
function hashTree(dir, hash) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en"))) {
		if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".sdk" || entry.name === ".git") continue;
		const full = path.join(dir, entry.name);
		if (entry.isSymbolicLink()) {
			hash.update(`symlink:${full}\n`);
		} else if (entry.isDirectory()) {
			hashTree(full, hash);
		} else if (entry.isFile()) {
			const stat = fs.lstatSync(full);
			hash.update(`file:${full}:${stat.size}:${stat.mtimeMs}\n`);
		}
	}
}

function computeCorePluginsHash(root, ids) {
	const hash = createHash("sha256");
	for (const file of ["core-plugins.json", "package.json", "scripts/build-core-plugins.mjs"]) {
		const full = path.join(root, file);
		if (exists(full)) {
			const stat = fs.lstatSync(full);
			hash.update(`${file}:${stat.size}:${stat.mtimeMs}\n`);
		}
	}
	for (const id of ids) hashTree(path.join(root, "plugins", id), hash);
	return hash.digest("hex");
}

function runDirectBuildAsync(cwd) {
	const buildScript = path.join(cwd, "scripts", "build.mjs");
	if (exists(buildScript)) {
		return new Promise((resolve, reject) => {
			const child = spawn(process.execPath, [buildScript], { cwd, stdio: "inherit" });
			child.on("error", reject);
			child.on("close", (code, signal) => {
				if (code === 0) resolve();
				else reject(new Error(`${path.basename(cwd)} build failed (${signal ?? code})`));
			});
		});
	}
	return new Promise((resolve, reject) => {
		if (!process.env.npm_execpath) return reject(new Error("Run through npm run plugins:build-core; run npm run plugins:setup first on a fresh checkout"));
		const child = spawn(process.execPath, [process.env.npm_execpath, "run", "build"], { cwd, stdio: "inherit" });
		child.on("error", reject);
		child.on("close", (code, signal) => {
			if (code === 0) resolve();
			else reject(new Error(`${path.basename(cwd)} build failed (${signal ?? code})`));
		});
	});
}

export async function buildCorePluginsAsync(root, { useCache = true } = {}) {
	const ids = readCoreCatalog(root), source = path.join(root, "plugins"), out = path.join(root, "core-plugins");
	directory(source);
	if (exists(out)) safeTree(out);
	const cacheFile = path.join(root, ".cache", "core-plugins.hash");
	const inputHash = useCache ? computeCorePluginsHash(root, ids) : null;
	if (inputHash && exists(out) && exists(cacheFile)) {
		try {
			if (fs.readFileSync(cacheFile, "utf8").trim() === inputHash) {
				validateCorePackages(root, out);
				console.log(`[core-plugins] up-to-date (${ids.join(", ")})`);
				return;
			}
		} catch {
			/* fall through to full rebuild */
		}
	}
	const staged = fs.mkdtempSync(path.join(root, ".core-plugins-build-"));
	const previous = path.join(root, `.core-plugins-backup-${randomUUID()}`);
	try {
		for (const id of ids) {
			const project = path.join(source, id), code = path.join(project, "dist");
			directory(project); if (exists(code)) safeTree(code);
		}
		await Promise.all(ids.map((id) => runDirectBuildAsync(path.join(source, id))));
		for (const id of ids) {
			const code = path.join(source, id, "dist");
			validatePackage(root, code, id);
			fs.cpSync(code, path.join(staged, id), { recursive: true });
		}
		validateCorePackages(root, staged);
		publicCodePermissions(staged);
		const hadPrevious = exists(out);
		if (hadPrevious) fs.renameSync(out, previous);
		try { fs.renameSync(staged, out); }
		catch (error) { if (hadPrevious) fs.renameSync(previous, out); throw error; }
		if (hadPrevious) fs.rmSync(previous, { recursive: true });
		if (inputHash) {
			fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
			fs.writeFileSync(cacheFile, inputHash + "\n");
		}
		console.log(`[core-plugins] built ${ids.join(", ")} into ${out}`);
	} finally { if (exists(staged)) fs.rmSync(staged, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try { await buildCorePluginsAsync(path.resolve(import.meta.dirname, ".."), { useCache: !process.argv.includes("--no-cache") }); }
	catch (error) { console.error("[core-plugins]", error); process.exitCode = 1; }
}
