# Agent UI testing

Single source for checking a UI change in a real browser on an isolated LearnHarness instance. The skills `ui-review` and `run` point here.

## Prerequisites (fresh clone)

- Node 26 (`engines.node` in `package.json`; `ui:doctor` reports a mismatch).
- `npm ci`
- `npm run plugins:setup`
- `npm run ui:doctor`: read-only check of Node, `node_modules`, plugins, Chrome and the local `agent-browser`. Exit 1 when a required check fails.
- Optional: `npm run ui:browser:setup`. It reuses a detected Chrome and prints the `AGENT_BROWSER_EXECUTABLE_PATH` export. If no Chrome is found it runs `agent-browser install`, which downloads a browser into `~/.agent-browser`.
- Linux only, when Chrome cannot start its sandbox (restricted unprivileged user namespaces): `export AGENT_BROWSER_ARGS=--no-sandbox`. `ui:check` already passes `--no-sandbox` on Linux.

## Scenarios

`npm run ui:dev -- --scenario <name>` (or `node scripts/ui/cli.mjs dev|start --scenario <name>`) picks the data and, for some, a scripted AI provider. `--profile <name>` is an alias. The scenario name is printed (`SCENARIO=`), added to `--json` as `scenario`, and recorded in `<scratch>/scenario.json`.

| Scenario | Data | Test provider |
| --- | --- | --- |
| `empty` (default) | none | no |
| `demo` | chat "Learning about plants", workspace "Plant study", topic "Plants", two graph nodes and a chain | no |
| `populated` | 40 chats of 12 messages, 120 graph nodes with chains, 12 topics, 5 workspaces | no |
| `long-content` | huge messages and code lines, unbroken tokens, very long chat/topic/workspace titles and graph labels (overflow checks) | no |
| `streaming` | demo data | slow progressive long markdown reply (about 60 tokens/s) |
| `error` | none | first turn fails with `rate_limit`, the next answers "Recovered after the scripted error." |

All scenarios use a scratch directory, an empty auth file and no provider keys. Without a test provider, agent turns cannot run. Scenarios with a test provider run turns against `lh-test/scripted` (see `docs/test-provider.md`); `--test-provider-script <file>` replaces their script. The launcher enables the provider only for those scenarios and writes the model slots into the scratch settings, never the real data dir; `LH_ENABLE_TEST_PROVIDER` and `LH_TEST_PROVIDER_SCRIPT` from the parent shell are stripped. `restart` keeps the scenario's env.

Driving a turn over HTTP (new chat, send, read the stream):

```sh
C=$(curl -s -X POST $URL/api/chats -H 'content-type: application/json' -d '{"title":"t"}' | jq -r .id)
curl -s -X POST $URL/api/chat -H 'content-type: application/json' -d "{\"chatId\":\"$C\",\"input\":{\"type\":\"text\",\"text\":\"hi\"}}"   # {"ok":true}, the turn runs in the background
curl -sN $URL/api/chats/$C/stream    # SSE: message_update events grow the text, then message_end and [DONE]
curl -s $URL/api/chats/$C            # final record; turnInFlight false when done
```

Script progress is per chat: each new chat starts the script over.

### Adding a scenario

Drop `scripts/ui/scenarios/<name>.mjs` (name = file name; discovery is a readdir, the launcher is not edited). Default export:

```ts
{
  name: string; description: string;
  seed?(ctx): void | Promise<void>;       // before boot: fill ctx.dataDir (use runSeedScript(file, ctx) with a tsx script in scripts/ui/seeds/ to write through the real stores)
  env?(ctx): Record<string, string>;      // extra dev-server env (isolation and test-provider vars are refused)
  testProvider?: { script: string | object };  // path (relative to scenarios/) or inline script; enables lh-test
  setup?(ctx): void | Promise<void>;      // after boot
  teardown?(ctx): void | Promise<void>;   // on stop, server still up, best effort
}
// ctx = { name, scratch, dataDir, env, log, baseUrl?, api? }; api = { get, post, put, del } limited to same-origin /api/*
```

The hook names and ctx fields follow the plugin harness scenarios (`setup`, `teardown`, `ctx.api`, `ctx.baseUrl`, `ctx.scratch`, `ctx.dataDir`). Modules are validated when loaded; `tests/ui-scenarios.test.ts` covers the shipped list.

`--sample-modes` (on `dev` and `start`) adds four example study modes. Use it for Activities or plugin-view work.

## The loop

1. Doctor: `npm run ui:doctor`.
2. Start the instance in the foreground: `npm run ui:dev -- --scenario demo`. Wait for the line `UI ready: http://localhost:PORT`. Keep this process running.
3. Choose the browser:
   - If the T3 Code preview tools are available in the session, open the printed URL: `preview_status`, then `preview_open` (or `preview_navigate`), then `preview_snapshot`.
   - Otherwise use the local CLI: `npx --no-install agent-browser --session <name>`. Use a session name unique to this worktree or thread, for example `lh-<worktree>`. Run `agent-browser skills get core` first. For UX audits, also run `agent-browser skills get dogfood`.
4. Reproduce the bug or the new state. Take screenshots and read them.
5. Fix the code. App code under `app/`, `components/` and `src/` hot-reloads. Plugin code does not: stop and start the instance again after editing `plugins/` or `examples/plugins/`.
6. Re-check the same steps. Confirm the end state (text present, spinner gone), not a loading frame.
7. While the instance is still up, run the headless route check: `npm run ui:check -- --url http://localhost:PORT --out "$OUT" / /activities`. It writes `artifacts/ui/<timestamp>-<id>/` (git-ignored) unless `--out` is given, with the screenshots and one `<route>/evidence.json` per route, and exits 1 on any recorded error outside the known noise. Add `--steps <file>` to drive an interaction first, or `--ignore REGEX` for known noise.
8. Stop your instance with Ctrl-C in its terminal. This stops only that instance.
9. Run the remaining checks:
   - `npm run test:ui:a11y`: axe-core regression gate in light and dark theme; fails only on violations not in `tests/e2e/a11y-baseline.json`. Read `artifacts/ui/a11y/<run-id>/summary.md` first; standard evidence at `evidence.json` (`axe.newViolations`), full data in `axe.json`. Baseline update and the list of pre-existing issues: [`a11y.md`](a11y.md).
   - `npm run test:e2e` only after stopping your instance: e2e boots through the same launcher and takes the per-checkout lock, so a running `ui:dev` makes it fail at once with the lock message. It needs Chrome; set `CHROME_PATH` if it is not found. The first run compiles, so use a long timeout. E2E failure evidence goes to `artifacts/ui/e2e/<run-id>/<test>/` (`evidence.json`, screenshot, a11y snapshot, `server.log`, `scenario.json`); a failed boot writes `artifacts/ui/e2e/<run-id>/boot-failure-<scenario>/`. It is not part of `verify`.
   - `npm run verify`: the definition of done for the code change.

Keep `--steps` modules in the scratch directory or `$OUT`, not in the repo, so they are never committed. Routes must be same-origin as `--url`. `--allow-unregistered` skips the lock check; do not use it to target an instance you did not start.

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
- Readiness: after the server answers, `GET /api/plugins` is polled until every requested plugin is `active`.
- Exit codes: `0` ok, `1` boot failure, `2` usage, `3` invalid bundle or install (before boot), `4` plugin activation error (the host's error text is in the message), `5` plugins not active before the timeout (60s after the server is up).
- After a failure past boot (4, 5), the instance is stopped and the scratch deleted. A standard evidence record (`evidence.json`, kind `boot-failure`, with the server log tail in `notes`, plus `server.log`) is written to `artifacts/ui/launcher/<timestamp>/` (git-ignored) and printed to stderr.
- Rebuilt a plugin? There is no hot reload. `restart SCRATCH --plugin DIR` stops only the owned server, keeps the scratch (workspaces, plugin storage), re-validates and re-trusts the bundles (the revision changes after a rebuild) and boots again on the same port. It uses the same lock and ownership checks as `stop`. `--json` lists the plugins' existing workspaces. If the restart fails, the server is stopped and the scratch is kept; fix and run `restart` again, or `stop`. `stop` still deletes the scratch.
- Proof: `npm run test:ui:plugin-launcher` (starts with a bundle, opens a workspace, loads it in Chrome, restarts, checks persistence, stops).

Security: plugins are trusted local code, not a sandbox. The scratch dir isolates app data only; a loaded plugin can still reach the filesystem and network like any process of yours. Load only bundles you built or reviewed.

## Stable contract for other tools

The plugin harness and other external consumers import `scripts/ui/qa-kit.mjs` and read the evidence schema; see [`docs/qa-kit.md`](qa-kit.md).

Optional screenshot regression (`npm run test:ui:visual`): [`docs/visual-regression.md`](visual-regression.md).

## Safety rules

- Loopback only (`localhost`, `127.0.0.1`, `[::1]`). `target-guard.mjs` refuses other hosts and any port other than the instance recorded in the lock.
- Never use a personal Chrome profile, cookies or logins, and never auto-connect to a running browser. Use a fresh browser session.
- Ports 3000–3004 are reserved for the user's standing instances. The helper starts at 3105.
- Never kill processes you did not start. Do not `pkill next` and do not kill by port. Stop with Ctrl-C or `node scripts/ui/cli.mjs stop SCRATCH`; `stop` refuses a scratch that this checkout's lock does not record, and cleans up one whose server already died.
- Plugin code has no hot reload: restart after plugin edits (`restart SCRATCH --plugin DIR` keeps the data).
- Wait on ready conditions (a visible element, a text, an end state), not fixed sleeps.
- `/api/events` is a persistent SSE stream. A browser that waits for zero open connections never sees the page go idle; wait for a ready element instead.
- Use synthetic data only. Never import real chats, notes or keys into an instance.

## Parallel use

- One instance per checkout. A second `ui:dev` in the same checkout is refused by the lock.
- The lock (`lh-ui-instance.json` in the git dir) is a v2 record: `token`, `createdAt`, `pid`/`owner` (pid plus its process start id, so a reused pid does not keep a dead lock alive or get signalled), `state` (`booting`, `ready`, `restarting`, `stopping`), `scratch`, `port`. Acquire and stale takeover run under a `mkdir` mutex (`<lock>.d`); updates are write-temp-then-rename. An unparseable lock is never treated as free. `ui:doctor` shows state, token prefix and owner liveness.
- `stop` is refused (exit 2) while another live process holds the lock in `booting` or `restarting`; `stop SCRATCH --force` overrides.
- Every scratch gets an `lh-owner.json` marker. On start, scratches of this checkout whose creator and server are dead (for example a launcher killed with SIGKILL) are swept; other checkouts, live owners and restarted (`kept`) scratches are never touched. A kept scratch can still be stopped after another `start` replaced the lock.
- Separate git worktrees get separate ports, so they can run side by side.
- Give each browser session its own `--session` name.

## T3 Code setup

- Settings → Browser → Agent browser access: enable it and use a fresh session. Do not import personal cookies or sign-ins.
- The `t3.json` actions at the repo root (Setup, Start isolated UI, UI smoke tests, UI accessibility, Verify) appear in the T3 scripts menu. Import them in T3 so they are recognised.

## Web preview vs Electron

- The web preview runs the Next dev server in a browser. Use it for almost all UI work.
- The Electron app is needed only for changes under `electron/` (see `docs/electron-security.md`). Attach it to an isolated instance with `LH_DEV_URL`; see `.claude/skills/run/SKILL.md`.

## Platforms

- Linux: verified.
- macOS and Windows: not tested. The launcher is Node-first. Native Windows is not verified.

## Evidence in reports

Attach or cite (all evidence is `evidence.json`, schema in `docs/qa-kit.md`; strings are redacted of secrets and the home dir):

- screenshot paths (under `artifacts/ui/` or the scratch directory);
- the a11y report path;
- each command run, with its exit code.

Never claim a check you did not run. If the browser tools were unavailable, say the UI was not visually verified.
