// TEMPORARY diagnostic for the Windows browser-service handshake hang. Not for merge.
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { probeEnv } from "./smoke-demo-runtime.mjs";

const exe = path.resolve(process.argv[2]);
const name = path.basename(exe);
const ps = (cmd) => spawnSync("powershell", ["-NoProfile", "-Command", cmd], { encoding: "utf8" }).stdout;
const tree = (dir) => { try { return fs.readdirSync(dir, { recursive: true }).slice(0, 40).join(", "); } catch (e) { return String(e.code); } };

async function variant(label, { smokeEnv, userDataDir, mkAppData }) {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-diag-"));
	if (mkAppData) { fs.mkdirSync(path.join(home, "config"), { recursive: true }); fs.mkdirSync(path.join(home, "local"), { recursive: true }); }
	const env = smokeEnv ? probeEnv(process.env, home) : { ...process.env };
	delete env.ELECTRON_RUN_AS_NODE;
	const args = ["--browser-service", ...(userDataDir ? [`--user-data-dir=${path.join(home, "browser-profile")}`] : []), "--disable-background-networking", "--disable-component-update", "--no-proxy-server"];
	const child = spawn(exe, args, { cwd: home, env, stdio: ["ignore", "pipe", "pipe", "ipc"] });
	let out = "", err = "";
	child.stdout.on("data", (c) => { out += c; });
	child.stderr.on("data", (c) => { err += c; });
	const t0 = Date.now();
	const result = await new Promise((resolve) => {
		const timer = setTimeout(() => resolve("TIMEOUT"), 20_000);
		child.stdout.on("data", () => { if (/BROWSER_SERVICE_CDP \d+/.test(out)) { clearTimeout(timer); resolve("HANDSHAKE"); } });
		child.once("exit", (code) => { clearTimeout(timer); resolve(`EXIT ${code}`); });
	});
	console.log(`\n===== ${label}: ${result} after ${Date.now() - t0}ms`);
	console.log(`stdout: ${JSON.stringify(out)}\nstderr: ${JSON.stringify(err.slice(-4000))}`);
	console.log(ps(`Get-Process | Where-Object { $_.Path -eq '${exe}' } | Format-Table Id,MainWindowTitle,Responding -AutoSize | Out-String -Width 300`));
	console.log(ps(`Get-CimInstance Win32_Process -Filter "Name='${name}'" | ForEach-Object { $_.ProcessId.ToString() + ' ' + $_.CommandLine } | Out-String -Width 1000`));
	console.log(`home tree: ${tree(home)}`);
	console.log(`real roaming LearnHarness-forked: ${tree(path.join(process.env.APPDATA ?? "", "LearnHarness-forked"))}`);
	if (child.connected) child.disconnect();
	const exited = await new Promise((resolve) => { const t = setTimeout(() => resolve(false), 5000); child.once("exit", () => { clearTimeout(t); resolve(true); }); if (child.exitCode !== null) resolve(true); });
	console.log(`exited after disconnect: ${exited}`);
	spawnSync("taskkill", ["/F", "/T", "/IM", name]);
}

await variant("A smoke-like (probeEnv, --user-data-dir, APPDATA missing)", { smokeEnv: true, userDataDir: true });
await variant("B production-like (real env, no --user-data-dir)", { smokeEnv: false, userDataDir: false });
await variant("C smoke-like with APPDATA/LOCALAPPDATA dirs created", { smokeEnv: true, userDataDir: true, mkAppData: true });
await variant("D probeEnv, no --user-data-dir, APPDATA missing", { smokeEnv: true, userDataDir: false });
