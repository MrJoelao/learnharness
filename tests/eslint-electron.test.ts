import assert from "node:assert/strict";
import * as path from "node:path";
import { describe, it } from "node:test";
import { ESLint } from "eslint";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

const eslint = new ESLint({ cwd: REPO_ROOT });

async function lintElectron(code: string, filePath = "electron/x.ts") {
	const [result] = await eslint.lintText(code, { filePath });
	assert.ok(result);
	return result;
}

describe("eslint electron/** security rules", () => {
	it("flags nodeIntegration: true", async () => {
		const res = await lintElectron(`const prefs = { nodeIntegration: true };`);
		assert.equal(res.errorCount, 1);
		assert.equal(res.messages[0]?.ruleId, "no-restricted-syntax");
		assert.match(res.messages[0]?.message ?? "", /nodeIntegration/);
	});

	it("flags string-keyed 'nodeIntegration': true", async () => {
		const res = await lintElectron(`const prefs = { "nodeIntegration": true };`);
		assert.equal(res.errorCount, 1);
		assert.equal(res.messages[0]?.ruleId, "no-restricted-syntax");
	});

	it("flags contextIsolation: false", async () => {
		const res = await lintElectron(`const prefs = { contextIsolation: false };`);
		assert.equal(res.errorCount, 1);
		assert.equal(res.messages[0]?.ruleId, "no-restricted-syntax");
		assert.match(res.messages[0]?.message ?? "", /contextIsolation/);
	});

	it("flags webSecurity: false", async () => {
		const res = await lintElectron(`const prefs = { webSecurity: false };`);
		assert.equal(res.errorCount, 1);
		assert.equal(res.messages[0]?.ruleId, "no-restricted-syntax");
		assert.match(res.messages[0]?.message ?? "", /webSecurity/);
	});

	it("flags sandbox: false", async () => {
		const res = await lintElectron(`const prefs = { sandbox: false };`);
		assert.equal(res.errorCount, 1);
		assert.equal(res.messages[0]?.ruleId, "no-restricted-syntax");
		assert.match(res.messages[0]?.message ?? "", /sandbox/);
	});

	it("allows secure webPreferences defaults", async () => {
		const res = await lintElectron(`
			const prefs = {
				nodeIntegration: false,
				contextIsolation: true,
				webSecurity: true,
				sandbox: true,
			};
		`);
		assert.equal(res.errorCount, 0);
		assert.equal(res.warningCount, 0);
	});

	it("flags unapproved shell.openExternal calls in electron/x.cjs", async () => {
		const res = await lintElectron(
			`function handleUrl(url) { shell.openExternal(url); }`,
			"electron/x.cjs",
		);
		assert.equal(res.errorCount, 1);
		assert.equal(res.messages[0]?.ruleId, "lh/electron-open-external");
		assert.match(res.messages[0]?.message ?? "", /openExternalLink/);
	});

	it("flags openExternalLink in electron/x.cjs (per-file allow)", async () => {
		const res = await lintElectron(
			`function openExternalLink(url) { shell.openExternal(url); }`,
			"electron/x.cjs",
		);
		assert.equal(res.errorCount, 1);
		assert.equal(res.messages[0]?.ruleId, "lh/electron-open-external");
	});

	it("allows openExternalFromMain and flags openExternal in electron/main.cjs", async () => {
		const allowed = await lintElectron(
			`function openExternalFromMain(url) { return shell.openExternal(url); }`,
			"electron/main.cjs",
		);
		assert.equal(allowed.errorCount, 0);

		const disallowed = await lintElectron(
			`function openExternal(url) { shell.openExternal(url); }`,
			"electron/main.cjs",
		);
		assert.equal(disallowed.errorCount, 1);
		assert.equal(disallowed.messages[0]?.ruleId, "lh/electron-open-external");
	});

	it("does not apply import-law or Next/lh rules to electron/**", async () => {
		const res = await lintElectron(`
			import { x } from "../src/server/index";
			import { y } from "@/src/store/z";
			export const el = x ?? y;
		`);
		assert.equal(res.errorCount, 0);
		assert.equal(res.warningCount, 0);
	});
});
