#!/usr/bin/env node
// Explicit, opt-in browser setup for the local agent-browser (never global, never @latest).
//
//   npm run ui:browser:setup
//
// A detected Chrome is reused (print the export line). Otherwise the local
// `agent-browser install` downloads its own browser into ~/.agent-browser.

import { spawnSync } from "node:child_process";
import path from "node:path";
import { findChrome } from "../isolated-env.mjs";
import { ROOT } from "./instance.mjs";

let chrome = null;
try {
	chrome = findChrome();
} catch {
	/* nessun Chrome: scarica quello di agent-browser */
}

if (chrome) {
	console.log(`Chrome detected. Use it with agent-browser:\n\nexport AGENT_BROWSER_EXECUTABLE_PATH=${JSON.stringify(chrome)}${process.platform === "linux" ? '\n\nOn Linux hosts that restrict unprivileged user namespaces, Chrome also needs:\nexport AGENT_BROWSER_ARGS="--no-sandbox"' : ""}`);
	process.exit(0);
}

const bin = path.join(ROOT, "node_modules", ".bin", "agent-browser");
console.log("No Chrome found; running the local `agent-browser install` (downloads a browser)...");
const result = spawnSync(bin, ["install"], { stdio: "inherit" });
if (result.error) {
	console.error(`error: ${result.error.message} (run npm ci first)`);
	process.exit(1);
}
process.exit(result.status ?? 1);
