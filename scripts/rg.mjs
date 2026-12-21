import { spawnSync } from "node:child_process";

try {
	const { rgPath } = await import("@vscode/ripgrep");
	const { error, signal, status } = spawnSync(rgPath, process.argv.slice(2), {
		stdio: "inherit",
	});
	if (error) throw error;
	if (signal) process.kill(process.pid, signal);
	process.exitCode = status ?? 2;
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 2;
}
