import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-session-tools-layout-"));
process.env.LH_DATA_DIR = directory;
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { sanitizeUserSettings } = await import("../src/core/settings.ts");
const { parseSessionToolsSettingsBody } = await import("../src/server/settings-body.ts");
const { SETTINGS_FILE } = await import("../config.ts");
const { PUT } = await import("../app/api/settings/[section]/route.ts");
const { GET } = await import("../app/api/settings/route.ts");

after(() => fs.rmSync(directory, { recursive: true, force: true }));

const put = (section: string, body: unknown) => PUT(
	new Request(`http://localhost/api/settings/${section}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
	{ params: Promise.resolve({ section }) },
);
const read = async () => await (await GET()).json() as { readable: boolean; settings: { general?: unknown; sessionTools?: unknown } | null };
const LAYOUT = { capsule: ["core:plan"], panel: ["core:sources"], hidden: [] };

test("the sanitizer keeps each non-empty id once and drops a value that is not a layout", () => {
	const clean = sanitizeUserSettings({ sessionTools: { capsule: ["a", "a", "", 3, "b"], panel: ["b", "c"], hidden: ["c", "a", "d"], extra: 1 } });
	assert.deepEqual(clean?.sessionTools, { capsule: ["a", "b"], panel: ["c"], hidden: ["d"] });
	for (const value of [null, 3, "x", [], {}, { capsule: [], panel: [] }, { capsule: "a", panel: [], hidden: [] }]) {
		const record = sanitizeUserSettings({ sessionTools: value });
		assert.ok(record);
		assert.equal("sessionTools" in record, false, JSON.stringify(value));
	}
});

test("the parser wants three lists of ids", () => {
	const ok = parseSessionToolsSettingsBody({ ...LAYOUT, extra: true });
	assert.ok(ok.ok);
	assert.deepEqual(ok.settings, LAYOUT);
	for (const body of [null, [], {}, { capsule: [], panel: [] }, { ...LAYOUT, hidden: "a" }, { ...LAYOUT, panel: [""] }, { ...LAYOUT, capsule: [1] }]) {
		assert.equal(parseSessionToolsSettingsBody(body).ok, false, JSON.stringify(body));
	}
});

test("an absent file is readable; a bad body is a 400; the section leaves general alone", async () => {
	assert.deepEqual(await read().then(body => [body.settings, body.readable]), [null, true]);
	assert.equal((await put("sessionTools", { capsule: [] })).status, 400);
	assert.equal(fs.existsSync(SETTINGS_FILE), false);
	assert.equal((await put("general", { autoUpdate: false })).status, 200);
	assert.equal((await put("sessionTools", LAYOUT)).status, 200);
	let body = await read();
	assert.deepEqual(body.settings?.general, { autoUpdate: false });
	assert.deepEqual(body.settings?.sessionTools, LAYOUT);
	assert.equal((await put("general", { activities: false })).status, 200);
	body = await read();
	assert.deepEqual(body.settings?.sessionTools, LAYOUT);
});

test("an unreadable file is reported and never written over", async () => {
	for (const text of ["{ \"general\": { \"autoUpdate\": false }, ", "[1]"]) {
		fs.writeFileSync(SETTINGS_FILE, text);
		const before = fs.readFileSync(SETTINGS_FILE);
		assert.equal((await read()).readable, false, text);
		const response = await put("sessionTools", LAYOUT);
		assert.equal(response.status, 500);
		assert.match((await response.json()).error, /cannot be read/);
		assert.deepEqual(fs.readFileSync(SETTINGS_FILE), before);
	}
});
