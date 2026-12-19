#!/usr/bin/env node
// Explicit, opt-in browser setup for the UI tooling (Linux and macOS).
//
//   npm run ui:browser:setup
//
// A detected Chrome (CHROME_PATH, system, or the project cache) needs no setup and no shell export.
// Otherwise Chrome for Testing is downloaded into the gitignored project cache .cache/ui-browser, which
// resolveChrome (scripts/ui/chrome.mjs) and `npm run ui:browser` pick up on their own.

import path from "node:path";
import { pathToFileURL } from "node:url";
import { findInCache, projectBrowserCache, resolveChrome } from "./chrome.mjs";
import { ROOT } from "./instance.mjs";

/** @param {string} cacheDir @returns {Promise<string>} */
async function downloadChrome(cacheDir) {
	const browsers = await import("@puppeteer/browsers");
	const platform = browsers.detectBrowserPlatform();
	if (!platform) throw new Error(`unsupported platform ${process.platform}/${process.arch}`);
	const buildId = await browsers.resolveBuildId(browsers.Browser.CHROME, platform, "stable");
	console.log(`Downloading Chrome for Testing ${buildId} (${platform}) into ${path.relative(ROOT, cacheDir)} ...`);
	const installed = await browsers.install({ browser: browsers.Browser.CHROME, buildId, cacheDir, platform });
	return installed.executablePath;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		const found = resolveChrome();
		console.log(`Chrome found (${found.source}): ${found.path}\nNothing to set up; ui:check and ui:browser use it automatically.`);
	} catch {
		const cacheDir = projectBrowserCache();
		try {
			const exe = await downloadChrome(cacheDir);
			const resolved = findInCache(cacheDir) ?? exe;
			console.log(`\nInstalled: ${resolved}\nui:check and ui:browser find it through the project cache; no export needed.`);
		} catch (error) {
			console.error(`error: download failed: ${/** @type {Error} */ (error).message}\nFallback: install Chrome/Chromium yourself, or run \`node_modules/.bin/agent-browser install\` and point CHROME_PATH at the result.`);
			process.exit(1);
		}
	}
}
