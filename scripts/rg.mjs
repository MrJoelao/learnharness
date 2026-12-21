import { spawnSync } from "node:child_process";
import { rgPath } from "@vscode/ripgrep";

const { error, signal, status } = spawnSync(rgPath, process.argv.slice(2), {
	stdio: "inherit",
});

if (error) {
	console.error(error.message);
}
if (signal) {
	process.kill(process.pid, signal);
}
process.exitCode = status ?? 1;
