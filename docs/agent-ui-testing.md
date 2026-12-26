# Agent UI testing

Single entry point for checking a UI change in a real browser on an isolated LearnHarness instance. The skills `ui-review` and `run` point to the [Agent procedure](#agent-procedure) below. T3 Code actions for the same steps are in `t3.json` (Setup, Doctor, Preview empty/demo/streaming AI, UI tests, Accessibility, Visual regression, Verify).

## Prerequisites (fresh clone)

- Node 26 (`engines.node`; `ui:doctor` reports a mismatch), then `npm ci` and `npm run plugins:setup`.
- `npm run ui:browser:setup`: finds Chrome (system install, else the project cache `.cache/ui-browser`) or downloads Chrome for Testing there. `ui:doctor`, `ui:check`, `agent-browser` and `test:e2e` all resolve it the same way; no manual export is needed. `CHROME_PATH` overrides it.
- `npm run ui:doctor`: read-only check of Node, `node_modules`, plugins, Chrome, agent-browser and the instance lock. Exit 1 when a required check fails.
- Linux, when Chrome cannot start its sandbox: `AGENT_BROWSER_ARGS=--no-sandbox` (the launcher already passes `--no-sandbox` where needed).

Platforms: Linux is verified; macOS and Linux arm64 are pending CI. See [`platform-support.md`](platform-support.md).

## Agent procedure

1. Prerequisites: `npm run ui:doctor`; fix required failures first.
2. Pick a scenario (table below). Default `empty`; use `streaming` or `error` for AI flows, `long-content` or `populated` for layout work.
3. Start the isolated instance and read the real URL from the JSON, never assume a port:
   `node scripts/ui/cli.mjs start --scenario <name> --json` (stdout ends with `{"url","port","scratch","pid","scenario",...}`). Keep `scratch`. For a foreground instance use `npm run ui:dev -- --scenario <name>` and wait for `UI ready: <url>`.
4. Navigate and reproduce, with the first browser available:
   - T3 browser preview tools: `preview_status`, `preview_open` or `preview_navigate`, `preview_snapshot`. Close tabs you opened.
   - agent-browser from a terminal: `npm run ui:browser -- open <url>`, `snapshot -i`, `screenshot artifacts/ui/<name>.png`, `close` ([`agent-browser.md`](agent-browser.md)). The wrapper assigns one session per instance; do not pass `--session` (it is refused).
   - Puppeteer for automated tests (`npm run ui:check`, `tests/e2e/`).
   - Clicks can fail with "covered by <div>": the Next.js dev indicator (`<nextjs-portal>`, bottom left) sits over bottom-left controls such as the sidebar Settings button in the wrapper's default 1280x577 viewport. This is the dev overlay, not a product overlap. Workaround: `npm run ui:browser -- eval 'document.querySelectorAll("nextjs-portal").forEach(n => n.remove()); "ok"'`, then click again (the overlay returns on reload).
   - Streaming replies: the first request compiles the route, so warm up first (open the page and wait for the composer) before sending. Then poll the assistant text every 1 to 2 s, e.g. `npm run ui:browser -- eval 'document.querySelector("main").innerText.length'`, and record at least two growing lengths before the Stop button disappears. The `streaming` scenario paces its reply over about 12 s. `ui:browser -- eval` shares one global scope across calls, so wrap each expression in an IIFE, `(() => ...)()`, to avoid redeclaration errors; string results come back JSON-encoded (with quotes).
   - Next.js compiles each route on its first visit in `next dev`. Visit every route you plan to inspect once and wait for it to finish loading before taking screenshots or timing interactions; the first visit includes compilation time.
5. Capture initial evidence (screenshot or `ui:check` output) before editing.
6. Edit the code. `app/`, `components/` and `src/` hot-reload; plugin code does not (`restart <scratch> --plugin DIR`).
7. Re-run the same steps in the running app and confirm the end state (text present, spinner gone). For transitions or animations, verify mid-flight deterministically: record a DOM node reference before triggering, then pause active animations via `document.getAnimations()` (or `el.getAnimations()`), set `anim.currentTime` to ~30–50% of `effect.getTiming().duration` for both open and close, confirm the same DOM node is still mounted with no duplicate text, abrupt pop-in, or clipped scrim, and exercise rapid reversal and `Escape`. Run `npm run ui:check -- --url <url> --out <dir> / /activities` for console, network and in-app errors.
8. Run the relevant tests:
   - **During active UI iteration** (waiting on visual feedback from the user): run the relevant area script from `AGENTS.md` plus browser verification. Note that the Stop hook still runs `npm run verify -- --failures-only` automatically when code files changed ([`agent-tooling.md`](agent-tooling.md#automatic-checks)).
   - **Before finishing / marking a PR ready**: run `npm run test:ui:a11y` ([`a11y.md`](a11y.md)), `npm run test:ui:visual` for visual changes ([`visual-regression.md`](visual-regression.md)), and `npm run test:e2e` for routing, layout, or flow changes (E2E boots its own instance and takes the checkout lock, so stop yours first).
9. Stop everything you started: `node scripts/ui/cli.mjs stop <scratch>` (or Ctrl-C for `dev`; `stop` also closes the instance's browser session, and `ui:browser -- close` with no running instance is a harmless no-op), then `npm run ui:doctor` must show no lock.
10. `npm run verify` is the definition of done before final sign-off.
11. Report: screenshot and report paths, each command with its exit code, and what you could not check. Never claim a check you did not run; without a browser say the UI was not visually verified.

Driving a chat turn over HTTP (scenarios with a test provider; `$URL` from step 3):

```sh
C=$(curl -s -X POST $URL/api/chats -H 'content-type: application/json' -d '{"title":"t"}' | jq -r .id)
curl -s -X POST $URL/api/chat -H 'content-type: application/json' -d "{\"chatId\":\"$C\",\"input\":{\"type\":\"text\",\"text\":\"hi\"}}"   # {"ok":true}, the turn runs in the background
curl -sN $URL/api/chats/$C/stream    # SSE: message_update events grow the text, then message_end and [DONE]
curl -s $URL/api/chats/$C            # final record; turnInFlight false when done
```

Script progress is per chat: each new chat starts the script over.

## Scenarios

`--scenario <name>` picks the data and, for some, a scripted AI provider. `--profile` is a legacy alias. The name is printed (`SCENARIO=`), added to `--json` as `scenario` and recorded in `<scratch>/scenario.json`.

| Scenario | Data | Test provider |
| --- | --- | --- |
| `empty` (default) | none | no |
| `demo` | chat "Learning about plants", workspace "Plant study", topic "Plants", two graph nodes and a chain | no |
| `populated` | 40 chats of 12 messages, 120 graph nodes with chains, 12 topics, 5 workspaces | no |
| `long-content` | huge messages and code lines, unbroken tokens, very long titles and graph labels (overflow checks) | no |
| `streaming` | demo data | slow progressive long markdown reply (about 60 tokens/s) |
| `error` | none | first turn fails with `rate_limit`, the next answers "Recovered after the scripted error." |

Every scenario uses a scratch directory, an empty auth file and no provider keys. Scenarios with a test provider run AI turns against `lh-test/scripted` ([`test-provider.md`](test-provider.md)); `--test-provider-script <file>` replaces the script. The provider is enabled only for those scenarios, with model slots written to the scratch settings; `LH_ENABLE_TEST_PROVIDER` and `LH_TEST_PROVIDER_SCRIPT` from the parent shell are stripped. Without a test provider, AI turns cannot run. `restart` keeps the scenario's env. `--sample-modes` adds four example study modes.

Adding a scenario: drop `scripts/ui/scenarios/<name>.mjs` (discovery is a readdir). Default export:

```ts
{
  name: string; description: string;
  seed?(ctx): void | Promise<void>;       // before boot: fill ctx.dataDir (runSeedScript(file, ctx) writes through the real stores)
  env?(ctx): Record<string, string>;      // extra dev-server env (isolation and test-provider vars are refused)
  testProvider?: { script: string | object };  // path (relative to scenarios/) or inline script; enables lh-test
  setup?(ctx): void | Promise<void>;      // after boot
  teardown?(ctx): void | Promise<void>;   // once per instance, when it ends (stop, foreground exit, harness teardown), best effort
}
// ctx = { name, scratch, dataDir, env, log, baseUrl?, api? }; api = { get, post, put, del } limited to same-origin /api/*
```

Hooks and ctx follow the plugin harness scenarios. `tests/ui-scenarios.test.ts` covers the shipped list.

## Evidence and checks

All evidence is one `evidence.json` per directory (schema v1, [`qa-kit.md`](qa-kit.md)), with strings redacted of secrets and the home dir.

| Check | Command | Evidence |
| --- | --- | --- |
| Route check | `npm run ui:check` | `artifacts/ui/<timestamp>-<id>/<route>/` (kind `ui-check`) |
| Accessibility | `npm run test:ui:a11y` | `artifacts/ui/a11y/<run-id>/summary.md`; fails only on violations not in `tests/e2e/a11y-baseline.json` |
| Visual (opt-in) | `npm run test:ui:visual` | `artifacts/ui/visual/<run-id>/` |
| Layout (in e2e) | `npm run test:e2e` | `artifacts/ui/e2e/<run-id>/layout/`; pre-existing findings in [`known-ui-issues.md`](known-ui-issues.md) |
| E2E failures | `npm run test:e2e` | `artifacts/ui/e2e/<run-id>/<test>/` (`evidence.json`, screenshot, a11y snapshot, `server.log`, `scenario.json`); boot failures in `boot-failure-<scenario>/` |
| Launcher failures | `cli.mjs start` | `artifacts/ui/launcher/<timestamp>/` |

`test:e2e` needs Chrome, compiles on first run (use a long timeout) and is not part of `verify`. `LH_E2E_TIMEOUT_SCALE` (number, default 1) multiplies every e2e timeout (`scaled()` and `openPage()` in `tests/e2e/harness.ts`); set it on slow machines instead of editing waits. Keep `--steps` modules for `ui:check` outside the repo; routes must be same-origin as `--url`. `--allow-unregistered` skips the lock check; never use it to target an instance you did not start.

## Loading external plugin bundles

Load built plugin bundles from outside this repo into the isolated instance. They go through the host's real loader, validation, trust and activation. Nothing is hardcoded per plugin.

```
node scripts/ui/cli.mjs dev|start --plugin /abs/path/to/plugin[/dist] [--plugin ...] [--open MODE_ID ...] [--json]
node scripts/ui/cli.mjs restart SCRATCH [--plugin /abs/path ...] [--json]
```

- `--plugin DIR` (repeatable): a plugin root containing `dist/`, or the `dist` dir itself. Only `dist` is copied, to `<scratch>/data/plugins/<id>/dist`. Symlinks anywhere in the bundle, `..` in the path, a missing `dist/manifest.json`, an invalid or duplicate id, and a collision with a core plugin id are rejected. The manifest is validated by the host's own `snapshot()`/`parsePluginManifest`. The plugin is then enabled (`communityEnabled` and `enabled[id]`) and trusted at its current revision.
- `--open MODE_ID` (repeatable, needs `--plugin`): after readiness, create a workspace with the real `POST /api/workspaces`. The mode id must belong to exactly one requested plugin.
- `--json`: print one JSON line on stdout when ready (human output is unchanged without it):
  `{"url","port","scratch","pid","plugins":[{"id","status","error"?,"modes":[{"modeId","name"}],"workspaces":[{"modeId","id","url"}]}]}`
- Readiness: the server counts as up only when `GET /` answers with the `x-lh-instance` header equal to this instance's lock token (passed to the server as `LH_INSTANCE_ID`), so another server on the same port is never mistaken for it. Then `GET /api/plugins` is polled until every requested plugin is `active`.
- Exit codes: `0` ok, `1` boot failure, `2` usage, `3` invalid bundle or install (before boot), `4` plugin activation error (the host's error text is in the message), `5` plugins not active before the timeout (60s after the server is up).
- After a failure past boot (4, 5), the instance is stopped and the scratch deleted. A standard evidence record (`evidence.json`, kind `boot-failure`, with the server log tail in `notes`, plus `server.log`) is written to `artifacts/ui/launcher/<timestamp>/` (git-ignored) and printed to stderr.
- Rebuilt a plugin? There is no hot reload. `restart SCRATCH --plugin DIR` stops only the owned server, keeps the scratch (workspaces, plugin storage), re-validates and re-trusts the bundles (the revision changes after a rebuild) and boots again on the same port. It uses the same lock and ownership checks as `stop`. A foreground `npm run ui:dev` keeps running through a `restart` from another shell: it follows the lock, not the first server pid, and only cleans up when the lock's holder is gone. `--json` lists the plugins' existing workspaces. If the restart fails, the server is stopped and the scratch is kept (a foreground `ui:dev` then exits with a message instead of deleting it); fix and run `restart` again, or `stop`. `stop` still deletes the scratch.
- Proof: `npm run test:ui:plugin-launcher` (starts with a bundle, opens a workspace, loads it in Chrome, restarts, checks persistence, stops).

Security: plugins are trusted local code, not a sandbox. The scratch dir isolates app data only; a loaded plugin can still reach the filesystem and network like any process of yours. Load only bundles you built or reviewed.

## Stable contract for other tools

The plugin harness and other external consumers import `scripts/ui/qa-kit.mjs` and read the evidence schema; see [`qa-kit.md`](qa-kit.md) (exports, CLI and `--json` contract, lock record, migration table). The harness should reuse the host launcher, lock, scenarios and evidence instead of keeping its own.

## Safety rules

- Loopback only (`localhost`, `127.0.0.1`, `[::1]`). `target-guard.mjs` refuses other hosts and any port other than the instance recorded in the lock.
- Never use a personal Chrome profile, cookies or logins, and never auto-connect to a running browser. Use a fresh browser session.
- Ports 3000-3004 are reserved for the user's standing instances. The helper starts at 3105.
- Never kill processes you did not start. Do not `pkill next` and do not kill by port. `stop` refuses a scratch that this checkout's lock does not record, and cleans up one whose server already died.
- Wait on ready conditions (a visible element, a text, an end state), not fixed sleeps. `/api/events` is a persistent SSE stream, so waiting for zero open connections never finishes.
- Use synthetic data only. Never import real chats, notes or keys.

## Parallel use and lifecycle

- One instance per checkout; a second `ui:dev` is refused by the lock. Separate git worktrees get separate ports. Each instance gets its own browser session from the wrapper; never pass `--session`.
- The lock (`lh-ui-instance.json` in the git dir) is a v2 record: `token`, `createdAt`, `pid`/`owner` (pid plus process start id, so a reused pid is not mistaken for a live owner), `state` (`booting`, `ready`, `restarting`, `stopping`), `scratch`, `port`. Acquire and stale takeover run under a `mkdir` mutex; updates are write-temp-then-rename; an unparseable lock is never treated as free. `ui:doctor` shows state, token prefix and owner liveness.
- `stop` is refused (exit 2) while another live process holds the lock in `booting` or `restarting`; `stop SCRATCH --force` overrides. Once `stop` has marked the lock `stopping`, no other update can change it, so a racing `restart` fails instead of reviving the instance; lock updates are read-modify-write under the same mutex.
- Scenario `teardown` runs once per instance, from `stopInstance` (so from `stop`, a foreground exit, the harness and failed-boot cleanup), against the port saved in that instance's own scratch (`server.port`). It is skipped when `setup` never completed or the server is already gone (crash, stale sweep). `restart` is not an instance end and does not run it.
- Every scratch has an `lh-owner.json` marker. On start, scratches of this checkout whose creator and server are dead are swept; other checkouts, live owners and `kept` (restarted) scratches are never touched.

## T3 Code and Electron

- T3 Code: Settings, Browser, Agent browser access: enable it and use a fresh session; do not import personal cookies. Import `t3.json` so its actions appear in the scripts menu.
- The web preview covers almost all UI work. Electron is needed only for changes under `electron/` (see `docs/electron-security.md`); attach it to an isolated instance with `LH_DEV_URL` as described in `.claude/skills/run/SKILL.md`.
