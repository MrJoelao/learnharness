/** Prepare source-plugin dependencies for checkout validation, never distribution.
 * Invoke through npm so npm_execpath works identically on Windows and Unix. */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_CONCURRENCY = 4;

function runNpm(args, cwd) {
	const npm = process.env.npm_execpath;
	if (!npm) throw new Error("Run this helper through npm run plugins:setup");
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [npm, ...args], { cwd, stdio: "inherit" });
		child.on("error", reject);
		child.on("close", (status, signal) => {
			if (status === 0) resolve();
			else reject(new Error(`${path.basename(cwd)}: npm ${args.join(" ")} failed (${signal ?? status})`));
		});
	});
}

export async function setupPlugins(root, { run = runNpm, concurrency = DEFAULT_CONCURRENCY } = {}) {
	const source = path.join(root, "plugins");
	const packages = readdirSync(source, { withFileTypes: true })
		.filter(entry => entry.isDirectory())
		.map(entry => path.join(source, entry.name))
		.filter(directory => existsSync(path.join(directory, "package.json")))
		.sort()
		.map(directory => {
			if (!existsSync(path.join(directory, "package-lock.json"))) throw new Error(`${path.basename(directory)}: package-lock.json is required for reproducible setup`);
			return { directory, manifest: JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8")) };
		});

	const limit = Math.max(1, Math.min(concurrency, packages.length || 1));
	let nextIndex = 0;
	let firstError = null;

	async function worker() {
		while (!firstError) {
			const idx = nextIndex++;
			if (idx >= packages.length) return;
			const { directory, manifest } = packages[idx];
			console.log(`[plugin-setup] ${path.basename(directory)}`);
			try {
				if (typeof manifest.scripts?.sdk === "string") await run(["run", "sdk"], directory);
				await run(["ci", "--prefer-offline", "--no-audit", "--no-fund"], directory);
			} catch (error) {
				firstError ??= error;
				return;
			}
		}
	}

	await Promise.all(Array.from({ length: limit }, () => worker()));
	if (firstError) throw firstError;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	setupPlugins(path.resolve(import.meta.dirname, "..")).catch(error => {
		console.error("[plugin-setup]", error);
		process.exitCode = 1;
	});
}
