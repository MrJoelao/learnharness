import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as module from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const CACHE_DIR = path.join(os.tmpdir(), "learnharness-fast-ts-cache-v1");
fs.mkdirSync(CACHE_DIR, { recursive: true });

const require = module.createRequire(import.meta.url);
const { transformSync } = require("esbuild");

const EXTENSIONS = [".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", "/index.ts", "/index.tsx", "/index.js"];

function tryResolveFile(basePath) {
	try {
		if (fs.statSync(basePath).isFile()) return basePath;
	} catch {
		/* not a direct file */
	}
	for (const ext of EXTENSIONS) {
		const candidate = basePath + ext;
		try {
			if (fs.statSync(candidate).isFile()) return candidate;
		} catch {
			/* try next extension */
		}
	}
	return null;
}

if (typeof module.registerHooks === "function") {
	module.registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier.startsWith("@/")) {
				const target = tryResolveFile(path.join(ROOT, specifier.slice(2)));
				if (target) return { url: pathToFileURL(target).href, shortCircuit: true };
			}
			if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file://")) {
				const parentDir = path.dirname(fileURLToPath(context.parentURL));
				const raw = path.resolve(parentDir, specifier);
				let isDirectFile = false;
				try {
					isDirectFile = fs.statSync(raw).isFile();
				} catch {
					isDirectFile = false;
				}
				if (!isDirectFile) {
					const stripped = raw.replace(/\.js$/, "");
					const target = tryResolveFile(stripped);
					if (target) return { url: pathToFileURL(target).href, shortCircuit: true };
				}
			}
			try {
				return nextResolve(specifier, context);
			} catch (err) {
				if (err?.code === "ERR_MODULE_NOT_FOUND" && !specifier.endsWith(".js")) {
					try {
						return nextResolve(`${specifier}.js`, context);
					} catch {
						/* fall through to original error */
					}
				}
				throw err;
			}
		},
		load(url, context, nextLoad) {
			if (url.startsWith("file://")) {
				const filename = fileURLToPath(url);
				if (filename.endsWith(".json") && !context.importAttributes?.type) {
					return { format: "json", source: fs.readFileSync(filename, "utf8"), shortCircuit: true };
				}
				const isNodeModules = filename.includes(`${path.sep}node_modules${path.sep}`);
				if (!isNodeModules && (filename.endsWith(".ts") || filename.endsWith(".tsx") || filename.endsWith(".mts"))) {
					const st = fs.statSync(filename);
					const key = createHash("sha1").update(`${filename}:${st.size}:${st.mtimeMs}`).digest("hex");
					const cached = path.join(CACHE_DIR, `${key}.mjs`);
					let code;
					try {
						code = fs.readFileSync(cached, "utf8");
					} catch {
						const raw = fs.readFileSync(filename, "utf8");
						const res = transformSync(raw, {
							loader: filename.endsWith(".tsx") ? "tsx" : "ts",
							format: "esm",
							target: "node24",
							jsx: "automatic",
							sourcefile: filename,
							sourcemap: "inline",
						});
						code = res.code;
						const tmp = `${cached}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
						try {
							fs.writeFileSync(tmp, code);
							fs.renameSync(tmp, cached);
						} catch {
							try { fs.unlinkSync(tmp); } catch { /* ignore */ }
						}
					}
					return { format: "module", source: code, shortCircuit: true };
				}
			}
			return nextLoad(url, context);
		},
	});
}
