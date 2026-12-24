import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";

const standalone = new Set(["flows.e2e.ts", "keyboard.e2e.ts"]);
const files = readdirSync("tests/e2e").filter((file) => file.endsWith(".e2e.ts") && !standalone.has(file)).map((file) => `tests/e2e/${file}`);
const result = spawnSync(process.execPath, ["--import", "tsx", "--test", "--test-concurrency=1", "--test-timeout=1800000", ...files, ...process.argv.slice(2)], { stdio: "inherit" });
if (result.error) throw result.error;
if (result.signal) process.kill(process.pid, result.signal);
else process.exitCode = result.status ?? 1;
