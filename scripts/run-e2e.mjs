import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";

const standalone = new Set(["documents.e2e.ts", "flows.e2e.ts", "keyboard.e2e.ts"]);
const SHARD_FILES = {
	a11y: new Set(["a11y.e2e.ts"]),
	chat: new Set(["chat-ai.e2e.ts", "smoke.e2e.ts"]),
};
const NAMED_SHARDS = new Set(["a11y", "chat", "flows"]);

const rawArgs = process.argv.slice(2);
let shard;
const passthrough = [];
for (let i = 0; i < rawArgs.length; i++) {
	const arg = rawArgs[i];
	if (arg === "--shard") {
		shard = rawArgs[++i];
	} else if (arg.startsWith("--shard=")) {
		shard = arg.slice("--shard=".length);
	} else {
		passthrough.push(arg);
	}
}
if (shard !== undefined && !NAMED_SHARDS.has(shard)) {
	console.error(`Unknown --shard "${shard}" (expected one of: ${[...NAMED_SHARDS].join(", ")})`);
	process.exit(2);
}

const discovered = readdirSync("tests/e2e")
	.filter((file) => file.endsWith(".e2e.ts") && !standalone.has(file))
	.sort();

const selected = shard === undefined
	? discovered
	: shard === "flows"
		? discovered.filter((file) => !SHARD_FILES.a11y.has(file) && !SHARD_FILES.chat.has(file))
		: discovered.filter((file) => SHARD_FILES[shard].has(file));

const files = selected.map((file) => `tests/e2e/${file}`);
const result = spawnSync(process.execPath, ["--import", "tsx", "--test", "--test-concurrency=1", "--test-timeout=1800000", ...files, ...passthrough], { stdio: "inherit" });
if (result.error) throw result.error;
if (result.signal) process.kill(process.pid, result.signal);
else process.exitCode = result.status ?? 1;
