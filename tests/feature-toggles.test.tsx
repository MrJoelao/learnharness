import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseGeneralSettingsBody } from "../src/server/settings-body.ts";
import { resolveSettings, FACTORY_SETTINGS, CURRENT_SETTINGS_VERSION } from "../src/core/index.ts";

describe("Feature toggles: Activities", () => {
	it("GeneralSettings defaults to activities: true in FACTORY_SETTINGS and resolveSettings", () => {
		assert.equal(FACTORY_SETTINGS.general.activities, true);
		assert.equal(FACTORY_SETTINGS.general.autoUpdate, true);

		const resolved = resolveSettings(null);
		assert.equal(resolved.general.activities, true);

		const resolvedDisabled = resolveSettings({
			version: CURRENT_SETTINGS_VERSION,
			general: { autoUpdate: false, activities: false },
		});
		assert.equal(resolvedDisabled.general.activities, false);
	});

	it("parseGeneralSettingsBody validates boolean activities correctly", () => {
		const parsed = parseGeneralSettingsBody({
			autoUpdate: true,
			activities: false,
		});
		assert.equal(parsed.ok, true);
		if (parsed.ok) {
			assert.equal(parsed.settings.activities, false);
		}

		const invalidActivities = parseGeneralSettingsBody({ activities: "invalid" });
		assert.equal(invalidActivities.ok, false);
	});

});
