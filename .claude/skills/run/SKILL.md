---
name: run
description: Launch LearnHarness in an isolated dev instance and verify a change in the real running UI. Use when asked to run, start or screenshot the app, verify or confirm a UI change works, reproduce a UI bug, or check a page in a browser rather than only in tests.
---

# Run LearnHarness in isolation and verify in the real UI

Tests prove contracts; they do not prove the screen works. After a UI change, start a scratch instance, drive the actual interaction headlessly, read the screenshots, then stop and clean up.

Paths below are relative to the repo root. Helpers live in `.claude/skills/run/scripts/`.

## Rules

- Never touch the user's data: not the repo `data/`, the repo-root `auth.json`, `~/.config/LearnHarness*` or any other real profile. Always set a scratch `LH_DATA_DIR` and a separate `LH_AUTH_FILE` holding `{}`.
- Never use real credentials. Set `LH_IGNORE_ENV_KEYS=1` so ambient env keys and `.env.local` keys are hidden (real env keys otherwise beat saved keys).
- Never use ports 3000-3004; they are the user's standing instances. The helper starts at 3105.
- Stop only the process group you started. Never `pkill -f next` or kill by port: other agents and the user run `next dev` too.
- One `next dev` per checkout. Next 16 refuses a second dev server in the same directory ("Another next dev server is already running") and `npm run dev` restages `core-plugins/` while the first one runs. If the user's server already runs in this checkout, use a separate git worktree or ask.

## Prerequisites

```sh
npm ci
npm run plugins:setup     # fresh checkout, or after plugin API/lockfile changes
```

`npm run dev` stages the core plugins (`plugins:build-core`, `plugins:build-authoring`) before `next dev`. Plugin code has no hot reload: after editing anything under `plugins/` or `examples/plugins/`, stop and start again. App code under `app/`, `components/` and `src/` hot-reloads.

## Start

```sh
bash .claude/skills/run/scripts/instance.sh start                 # empty profile
bash .claude/skills/run/scripts/instance.sh start --sample-modes  # + four example study modes
bash .claude/skills/run/scripts/instance.sh start --port 3110     # fixed port
```

It creates `SCRATCH` (`${TMPDIR:-/tmp}/lh-run.XXXXXX`, outside the repo) with `data/`, `auth.json` (`{}`), `server.log`, `server.pid` and `shots/`, launches `npm run dev -- --port N` in its own process group with `LH_DATA_DIR`, `LH_AUTH_FILE`, `LH_IGNORE_ENV_KEYS=1`, polls `GET /` until it answers (first start takes about 20 s, `READY_TIMEOUT` defaults to 240 s), then prints:

```
PORT=3105
URL=http://localhost:3105
SCRATCH=/tmp/lh-run.V2wR5j
AB_SESSION=lh-run-V2wR5j
```

Keep `SCRATCH`; you need it to stop. `AB_SESSION` names this instance's agent-browser session (see below). On failure it prints the tail of `server.log`; still run `stop` on that `SCRATCH`.

`--sample-modes` seeds the scratch data dir with four example study modes (concurrency-lab, multi-mode, algo-visualizer, quantum-sim), enabled and trusted. Use it for Activities or plugin-view work. It never copies a real profile or auth file. The `dev:test-ui` npm script is gone; this flag replaces it.

Known, not fixed: with `--sample-modes`, the algo-visualizer and quantum-sim cards render "Plugin Error", so `check.mjs` exits 1 on `/activities`. Pass `--ignore 'algo-visualizer|quantum-sim'` to move those two into `ignored` and see other problems.

The isolation env (`LH_DATA_DIR`, `LH_AUTH_FILE`, `LH_IGNORE_ENV_KEYS`, `NEXT_TELEMETRY_DISABLED`) is defined once in `scripts/isolated-env.mjs`, shared with `tests/e2e/harness.ts`; `node scripts/isolated-env.mjs --data-dir D --auth-file F` prints it as `export` lines.

Without bash (or to do it by hand), the equivalent is:

```sh
mkdir -p "$S/data" && echo '{}' > "$S/auth.json"
LH_DATA_DIR="$S/data" LH_AUTH_FILE="$S/auth.json" LH_IGNORE_ENV_KEYS=1 npm run dev -- --port 3105
# poll until: curl -fs -o /dev/null http://localhost:3105/
```

## Drive and inspect

Three tools, by job:

| Job | Tool |
| --- | --- |
| Click through the UI step by step and read the result as text | `ab.sh` (agent-browser) |
| Errors: build, type, runtime with source-mapped stacks, server and browser logs | `next-devtools` MCP |
| Load a list of routes once, screenshot each, report every console/network/"Plugin Error" problem | `check.mjs` |

### agent-browser (`ab.sh`)

`ab.sh` runs a pinned [agent-browser](https://agent-browser.dev) through `npx` (fetched on first use, nothing added to `package.json`). Each call is one short shell command. The page comes back as an accessibility tree with refs (`@e1`), about 400 tokens for the home screen, instead of a screenshot. The browser stays open between calls.

From the repo root:

```sh
AB=".claude/skills/run/scripts/ab.sh --session $AB_SESSION"
bash $AB open "$URL"
bash $AB wait --load networkidle
bash $AB snapshot -i -c                      # interactive elements only, empty nodes dropped
bash $AB click @e5                           # act on a ref from the last snapshot
bash $AB find role button click --name SETTINGS
bash $AB wait '[role="dialog"]'
bash $AB snapshot -i -c -s '[role="dialog"]' # scope to one region
bash $AB errors                              # uncaught page errors
bash $AB console                             # console messages
bash $AB screenshot "$SCRATCH/shots/settings.png"
```

- Before the first use in a session, run `bash $AB skills get core` once and follow it; it matches the pinned version. Do not install a second copy of the upstream skill.
- `--session $AB_SESSION` comes first, before the command. Every session is a fresh temporary profile that may only load `localhost` (`agent-browser.json`, which replaces any `~/.agent-browser/config.json`); agent-browser then also refuses profiles, auto-connect, CDP and saved state. `ab.sh` drops inherited `AGENT_BROWSER_*` variables and refuses `connect`, `auth`, `state`, `profiles`, `close --all` and the flags that pick another session, profile, provider, config or browser. Never work around it.
- Refs go stale after navigation or a DOM change; take a new snapshot before using them again. A click on a covered or disabled element fails instead of silently landing elsewhere.
- `ab.sh` hides the Next dev indicator (`hide-next-badge.js`), which otherwise sits over Archive and Settings. The Next error overlay stays visible, and it no longer shows an issue count: check `errors` and `get_errors` after each step.
- Browser: `CHROME_PATH` or a system Chrome found by `scripts/isolated-env.mjs`; with neither, run `bash .claude/skills/run/scripts/ab.sh install` once for agent-browser's Chrome for Testing. Chrome runs with `--no-sandbox`, like the E2E harness.
- `instance.sh stop` closes the session; `bash $AB close` does it earlier. A session left open shuts down after 30 minutes without commands. Chrome can take up to a minute to exit after a close.

### Next.js dev MCP (`next-devtools`)

[`next-devtools-mcp`](https://github.com/vercel/next-devtools-mcp) comes with the repo for Claude Code (`.mcp.json`) and Codex (`.codex/config.toml`, trusted projects only). Antigravity reads neither; in T3 Code give it the same server as a project MCP server (`npx -y next-devtools-mcp@0.4.2`, `NEXT_TELEMETRY_DISABLED=1`). If its tools are missing, skip this section. It proxies the `/_next/mcp` endpoint every Next 16 dev server exposes. Call `nextjs_index` with `port` set to your scratch `PORT` (without it, it probes every running server, the user's included), then `nextjs_call` with the same `port` and a `toolName`:

- `get_errors`: build and type errors, plus runtime and hydration errors from browser sessions that have the page open (open it with `ab.sh` first).
- `get_logs`: path of the dev log with browser console and server output.
- `get_routes`, `compile_route`, `get_page_metadata`.

Only call `nextjs_index` and `nextjs_call` with the tools above, only on a port you started. Its `browser_eval` only points at agent-browser: use `ab.sh` so the isolation rules apply.

### Route sweep (`check.mjs`)

Use `check.mjs` (puppeteer-core is already a dependency; no browser is downloaded). Chrome comes from `CHROME_PATH`, else common install paths such as `/usr/bin/chromium` or `/Applications/Google Chrome.app`.

```sh
node .claude/skills/run/scripts/check.mjs --url "$URL" --out "$SCRATCH/shots" / /activities
node .claude/skills/run/scripts/check.mjs --url "$URL" --out "$SCRATCH/shots" --steps steps.mjs /
```

For each route it loads the page, waits for network idle, runs the optional steps module, takes a full-page screenshot and prints a JSON report: `status`, `finalUrl`, `consoleErrors`, `pageErrors`, `failedRequests`, `badResponses` (HTTP 400 and up), `inAppErrors` and `ignored`. It exits 1 if anything outside `ignored` was recorded. Known noise on a keyless instance is ignored by default: `/favicon.ico` 404 and `/api/stt/token` 503 (no Deepgram key). Add more with `--ignore REGEX`.

Put the real interaction in a steps module, not just a page load. Keep it outside the repo (for example in `$SCRATCH`):

```js
// steps.mjs: open Settings from the sidebar and wait for its content
export default async (page, route) => {
	if (route !== "/") return;
	await page.locator("::-p-text(Settings)").click();
	await page.waitForSelector('[role="dialog"]', { visible: true });
	await page.waitForFunction(() => !document.body.innerText.includes("Loading keys"));
	await new Promise((r) => setTimeout(r, 400)); // let the open transition finish
};
```

What to check:

- Open every screenshot and look at it. `check.mjs` also scans the page body for "Plugin Error" and reports each hit in `inAppErrors`, naming the plugin, mode and test id. Other in-app error text is not scanned, so the screenshot still matters.
- `finalUrl`: some routes redirect. `/settings` redirects to `/chat/new`; Settings is a dialog opened from the sidebar or `mod+,`.
- Wait for the end state (text present, spinner gone), not just for an element to exist, or you screenshot a loading or half-faded frame.
- The Next dev badge ("Compiling...") can sit over the bottom-left sidebar on first visits; reload or wait if it hides what you need.
- `server.log` in `SCRATCH` holds the server side: API status codes and stack traces.
- Routes: `/`, `/chat/new`, `/chat/<id>`, `/activities`, `/archive`, `/workspaces/<id>`, `/plugins/<pluginId>/<viewId>` (see `app/`).

If your harness has its own browser tools (for example a preview browser), you can point them at `URL` instead of `ab.sh`; the isolation rules still apply.

## Stop and clean up

```sh
bash .claude/skills/run/scripts/instance.sh stop "$SCRATCH"
```

It closes the `AB_SESSION` browser, sends SIGTERM to the server's process group (npm, next, next-server), escalates to SIGKILL after 10 s, and deletes `SCRATCH`, screenshots included; copy any screenshot you want to keep first. Confirm the port is free (`curl -fs http://localhost:$PORT/` fails). Do this even when verification failed.

## Models and credentials

No key is needed to open the UI, navigate, open Settings, browse Activities or exercise purely client-side behavior. The scratch profile has no keys, connections or Strong/Cheap/Vision models, so agent turns (teaching, practice, extraction, research, widget builds) cannot run. Do not add real keys to make them run. Without credentials you can verify layout, navigation, dialogs, empty/zero-key states, client-side validation, and anything served from local data. You cannot verify model output, streaming turns, or provider/subscription sign-in. Say so explicitly in your report instead of claiming it works; cover model-driven paths with the fake-transport tests (`npm test`).

## Desktop (Electron)

Only for changes under `electron/`; read `docs/electron-security.md` first. `npm run desktop:dev` is not isolated: it runs the server on port 3000 with the repo `data/`, and Electron's userData is the real `~/.config/LearnHarness-forked-dev` (macOS: `~/Library/Application Support/...`). Instead, start an isolated instance and attach Electron to it with a scratch config home:

```sh
bash .claude/skills/run/scripts/instance.sh start   # note PORT and SCRATCH
XDG_CONFIG_HOME="$SCRATCH/xdg" LH_DEV_URL="http://localhost:$PORT" npx electron .
```

`XDG_CONFIG_HOME` relocates userData on Linux only; on macOS, set `HOME` to a scratch directory instead. This opens a visible window on the user's display (no headless mode), and the first run may download the Electron binary. Stop Electron, then `instance.sh stop`. Packaged-app behavior (spawned standalone server, credential transport) is not exercised in dev mode; see `docs/desktop-release.md`.

## Pitfalls

- Port in use: `start` refuses a busy `--port` and otherwise picks the next free port from 3105. It probes IPv4 and IPv6 because `next dev -H localhost` may bind only `::1`.
- Raw `next dev` (or `npx next dev`) skips core-plugin staging, so `core-plugins/` is missing or stale. Always go through `npm run dev`.
- Ambient keys win over saved keys. Without `LH_IGNORE_ENV_KEYS=1` a "fresh" instance silently uses the developer's keys from the shell or `.env.local`.
- Stale server after plugin edits: there is no plugin hot reload. Restart.
- `next dev` rewrites `next-env.d.ts` (`.next/types` becomes `.next/dev/types`). `instance.sh stop` (and `start` failure cleanup) restores it automatically, but only if it still holds what Next wrote during your run (a concurrent session's change is left alone); if running `next dev` manually, restore it with `git restore next-env.d.ts` before committing unless your change is about it.
- Other external effects are not isolated by the scratch dir: file tools can read anything the user can, and Claude Code uses its native profile. Use synthetic fixtures, never personal files.
