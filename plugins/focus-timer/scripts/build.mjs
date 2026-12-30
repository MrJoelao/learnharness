import * as fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);

function loadEsbuild() {
  for (const candidate of [
    path.join(root, "node_modules/esbuild"),
    path.join(root, "../../node_modules/esbuild"),
    path.join(root, "../ui-showcase/node_modules/esbuild"),
    path.join(root, "../session-notes/node_modules/esbuild"),
  ]) {
    if (fs.existsSync(candidate)) return require(candidate);
  }
  return require("esbuild");
}

const { build } = loadEsbuild();
const output = path.join(root, "dist");
try {
  if (fs.lstatSync(output).isSymbolicLink()) throw new Error("Refusing to build into a symlinked dist directory.");
  try {
    fs.lstatSync(path.join(output, "data"));
    throw new Error("Refusing to build over misplaced dist/data.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });

const result = await build({
  absWorkingDir: root,
  entryPoints: ["src/main.ts"],
  outfile: path.join(output, "main.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  legalComments: "eof",
  metafile: true,
});

for (const input of Object.keys(result.metafile.inputs)) {
  if (!input.startsWith("src/")) throw new Error(`Unexpected runtime input in Focus Timer bundle: ${input}`);
}

for (const [from, to] of [
  ["manifest.json", "manifest.json"],
  ["src/styles.css", "styles.css"],
  ["README.md", "README.md"],
  ["LICENSE", "LICENSE"],
]) {
  fs.copyFileSync(path.join(root, from), path.join(output, to));
}
console.log(`focus-timer main.js: ${fs.statSync(path.join(output, "main.js")).size} bytes`);
