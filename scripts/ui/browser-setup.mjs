#!/usr/bin/env node
// Explicit, opt-in browser setup for the local agent-browser (never global, never @latest).
//
//   npm run ui:browser:setup
//
// A detected Chrome is reused (print the export line). Otherwise the local
// `agent-browser install` downloads its own browser into ~/.agent-browser.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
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
if (result.status !== 0) process.exit(result.status ?? 1);

const downloaded = findDownloadedChrome(path.join(os.homedir(), ".agent-browser", "browsers"));
if (downloaded) {
	console.log(`\nDownloaded browser. ui:doctor, ui:check and test:e2e find it only through CHROME_PATH:\n\nexport CHROME_PATH=${JSON.stringify(downloaded)}\nexport AGENT_BROWSER_EXECUTABLE_PATH=${JSON.stringify(downloaded)}`);
} else {
	console.log("\nInstalled, but the browser binary was not found under ~/.agent-browser/browsers; locate it and export CHROME_PATH and AGENT_BROWSER_EXECUTABLE_PATH.");
}

/** First executable named chrome / Google Chrome for Testing under `dir` (depth-first). @param {string} dir @returns {string | null} */
function findDownloadedChrome(dir) {
	let entries;
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return null;
	}
	for (const e of entries) {
		const full = path.join(dir, e.name);
		if (e.isFile() && (e.name === "chrome" || e.name === "Google Chrome for Testing" || e.name === "chrome.exe")) return full;
		if (e.isDirectory()) {
			const found = findDownloadedChrome(full);
			if (found) return found;
		}
	}
	return null;
}
