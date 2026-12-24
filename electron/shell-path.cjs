/**
 * macOS apps opened from Finder or the Dock get launchd's minimal PATH
 * (/usr/bin:/bin:/usr/sbin:/sbin), so the server child cannot find npm, node
 * or other user-installed tools. Ask the user's login shell for its PATH.
 */
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const { homedir, userInfo } = require("node:os");
const path = require("node:path");

const MARKER = "__LH_PATH__";
// printenv, not "$PATH": fish expands that as a space-separated list.
const COMMAND = `echo ${MARKER}; /usr/bin/printenv PATH; echo ${MARKER}`;
// Appended last: the shell's order still wins, but Homebrew and Docker tools
// stay findable when its startup files do not add them.
const COMMON_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"];
const HOME_DIRS = [".docker/bin", ".orbstack/bin"];
const TIMEOUT_MS = 5000;
// The retry skips interactive files, so it needs less: startup waits 8 s at worst.
const RETRY_TIMEOUT_MS = 3000;

/** The line between the markers; shell startup files may print around them. */
function parsePath(output) {
	const match = output.match(new RegExp(`${MARKER}\\r?\\n([^\\r\\n]+)\\r?\\n${MARKER}`));
	return match ? match[1] : null;
}

/** Resolves null on any failure: startup must never depend on shell config. */
function readShellPath(shell, flags, env, timeoutMs) {
	return new Promise((resolve) => {
		let output = "";
		let done = false;
		let child;
		let timer;
		const finish = () => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			// The whole group: startup files can leave processes holding stdout.
			if (child?.pid) {
				try {
					process.kill(-child.pid, "SIGKILL");
				} catch {
					/* already gone */
				}
			}
			child?.stdout.destroy();
			resolve(parsePath(output));
		};
		try {
			child = spawn(shell, [flags, COMMAND], { env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
		} catch {
			resolve(null);
			return;
		}
		timer = setTimeout(finish, timeoutMs);
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			output += chunk;
			if (parsePath(output)) finish();
		});
		child.on("error", finish);
		child.on("close", finish);
	});
}

function defaultShell(env) {
	if (env.SHELL) return env.SHELL;
	try {
		return userInfo().shell || "/bin/zsh";
	} catch {
		return "/bin/zsh";
	}
}

function mergePath(shellPath, currentPath, home) {
	const current = (currentPath ?? "").split(":");
	const common = [...COMMON_DIRS, ...HOME_DIRS.map((dir) => path.posix.join(home, dir))];
	const dirs = [...(shellPath?.split(":") ?? []), ...current, ...common];
	return [...new Set(dirs.filter(Boolean))].join(":");
}

function readCachedShellPath(cacheFile, shell, home) {
	if (!cacheFile) return null;
	try {
		const raw = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
		if (raw && typeof raw.path === "string" && raw.path.length > 0 && raw.shell === shell && raw.home === home) {
			return raw.path;
		}
	} catch {
		/* cache absent or unreadable */
	}
	return null;
}

function writeCachedShellPath(cacheFile, shell, home, shellPath) {
	if (!cacheFile || !shellPath) return;
	try {
		fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
		fs.writeFileSync(cacheFile, JSON.stringify({ shell, home, path: shellPath }));
	} catch {
		/* best effort cache */
	}
}

async function resolveShellPathLive(shell, env, timeoutMs, log) {
	// -i as well as -l: nvm and fnm are usually set up in .zshrc.
	const interactive = await readShellPath(shell, "-ilc", env, timeoutMs);
	// An rc file may exec fish or tmux, or be too slow: try again without it.
	const shellPath = interactive ?? (await readShellPath(shell, "-lc", env, Math.min(timeoutMs, RETRY_TIMEOUT_MS)));
	if (!interactive) {
		log(`interactive login shell PATH unavailable — ${shellPath ? "used the non-interactive one" : "added only common install directories"}`);
	}
	return shellPath;
}

/** Rewrite env.PATH in place on macOS; a no-op elsewhere.
 *  When cacheFile holds a previously resolved PATH for the same shell/home,
 *  apply it immediately and refresh the cache in the background so warm boots
 *  never stall on slow .zshrc/.zprofile startup files. */
async function applyShellPath({ platform = process.platform, env = process.env, timeoutMs = TIMEOUT_MS, log = () => {}, cacheFile = null } = {}) {
	if (platform !== "darwin") return;
	const shell = defaultShell(env);
	const home = env.HOME || homedir();
	const cached = readCachedShellPath(cacheFile, shell, home);
	if (cached) {
		env.PATH = mergePath(cached, env.PATH, home);
		void resolveShellPathLive(shell, { ...env }, timeoutMs, log).then((fresh) => {
			if (fresh) {
				writeCachedShellPath(cacheFile, shell, home, fresh);
				env.PATH = mergePath(fresh, env.PATH, home);
			}
		});
		return;
	}
	const shellPath = await resolveShellPathLive(shell, env, timeoutMs, log);
	if (shellPath) writeCachedShellPath(cacheFile, shell, home, shellPath);
	env.PATH = mergePath(shellPath, env.PATH, home);
}

module.exports = { applyShellPath };
