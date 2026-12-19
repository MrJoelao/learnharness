// `npm run test:ui:a11y:update-baseline`: run the a11y gate with LH_A11Y_UPDATE_BASELINE=1 so it rewrites tests/e2e/a11y-baseline.json.
import { spawnSync } from "node:child_process";
import { assertMayUpdateBaseline } from "./a11y-baseline.mjs";

try {
	assertMayUpdateBaseline(process.env);
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(2);
}
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const result = spawnSync(npm, ["run", "test:ui:a11y"], { stdio: "inherit", env: { ...process.env, LH_A11Y_UPDATE_BASELINE: "1" }, shell: process.platform === "win32" });
process.exit(result.status ?? 1);
