# QA kit contract

`scripts/ui/qa-kit.mjs` is the stable surface of the host's QA tooling. External consumers (today: the plugin harness) import it by absolute path instead of reaching into individual modules. The old module paths (`scripts/ui/instance.mjs`, `check.mjs`, `target-guard.mjs`, `scripts/isolated-env.mjs`) keep working; qa-kit is additive.

```js
const kit = await import(pathToFileURL(path.join(hostRoot, "scripts/ui/qa-kit.mjs")).href);
if (kit.QA_KIT_VERSION !== 1) throw new Error(`unsupported host QA kit ${kit.QA_KIT_VERSION}`);
```

## Versioning

- `QA_KIT_VERSION` is an integer. It is bumped on a breaking change to anything exported from qa-kit: an export removed or renamed, a changed signature, a changed returned shape, a changed CLI flag, `--json` field or exit code, or a new `EVIDENCE_SCHEMA_VERSION`.
- Additive changes (a new export, a new optional field or option, a new scenario) do not bump it.
- A consumer pins the version it was written for and fails fast on a mismatch.
- Stable: everything listed below, the CLI contract, and the evidence schema. Internal: everything else in `scripts/ui/` (lock mutex, scratch markers, port picking, seeds, `scripts/ui/scenarios/*`, `local-plugins.mjs`, `doctor.mjs`). Internal modules may change without a bump.

## Exports

| Group | Exports |
| --- | --- |
| Version | `QA_KIT_VERSION` |
| Lifecycle | `startInstance`, `restartInstance`, `stopInstance`, `readLock`, `lockPath`, `releaseLock`, `isPidAlive`, `isLockOwnerAlive`, `sweepStaleScratches` |
| Scenarios | `DEFAULT_SCENARIO`, `scenarioNames`, `loadScenario`, `loadAllScenarios` |
| Env | `isolatedEnv`, `AMBIENT_SECRET_ENV` |
| Browser | `resolveChrome`, `findChrome`, `needsNoSandbox`, `runAgentBrowser`, `closeAgentBrowserSession`, `checkBrowserArgs`, `sessionName`, `buildAgentEnv` |
| Guards | `assertAllowedTarget`, `assertLoopbackUrl`, `assertQaInstance` |
| Page checks | `collectPageIssues`, `findInAppErrors`, `describeInAppError`, `IN_APP_ERROR_TEXT`, `KNOWN_NOISE` |
| Axe | `runAxe` |

`collectPageIssues` differs on purpose from the e2e harness collector (`openWatchedPage` in `tests/e2e/harness.ts`). The harness one has an expected-failure allowlist (status plus path), records only same-origin `requestfailed`, tracks pending requests and filters the generic "Failed to load resource" console line. `collectPageIssues` also records off-origin failures. Use `collectPageIssues` for ad-hoc checks and from the plugin harness; use `openWatchedPage` inside `tests/e2e/` files.

| Evidence | `writeEvidence`, `redact`, `EVIDENCE_SCHEMA_VERSION` |
| Visual (optional, additive; see [`visual-regression.md`](visual-regression.md)) | `captureStable`, `prepareStablePage`, `compareToBaseline`, `visualFailed`, `visualEvidence`, `platformKey`, `baselineStem` |
| Layout (additive; see [Layout checks](#layout-checks)) | `runLayoutChecks`, `findHorizontalOverflow`, `findClippedText`, `findOverlappingControls`, `findUnreachableControls`, `layoutKey`, `LAYOUT_KINDS` |

`runAxe(page, { include?, exclude?, tags? })` injects axe-core from the host's `node_modules` (once per page) and returns `{ violations, incompleteCount, passesCount }`. `violations` has one entry per offending node: `{ id, impact, target: string[], html (at most 200 chars), help }`; `impact` is `critical|serious|moderate|minor|unknown`.

## Lock record (v2)

`readLock(lockPath())` returns `{ version, token, createdAt, pid, owner: { pid, start }, state, scratch, port }` or `null`; an unreadable file yields `{ corrupt: true }`. `state` is `booting|ready|restarting|stopping`. Use `isLockOwnerAlive(lock)` for liveness: it compares the owner's process start id, so a reused pid is not mistaken for a live owner.

## CLI contract

```
node scripts/ui/cli.mjs dev   [--scenario NAME|--profile NAME] [--test-provider-script FILE] [--port N] [--sample-modes] [--plugin DIR]... [--open MODE]... [--json]
node scripts/ui/cli.mjs start [same flags]            # detached: prints and returns once ready
node scripts/ui/cli.mjs restart SCRATCH [--plugin DIR]... [--json]
node scripts/ui/cli.mjs stop SCRATCH [--force]
```

- `dev` stays in the foreground until SIGINT/SIGTERM/SIGHUP, then stops the whole owned tree. `start` returns after readiness.
- With `--json`, stdout ends with one JSON line: `{ "url", "port", "scratch", "pid", "scenario", "plugins": [{ "id", "status", "error"?, "modes": [{ "modeId", "name" }], "workspaces": [{ "modeId", "id", "url" }] }] }`. Without it, `start` prints `PORT=`, `URL=`, `SCRATCH=`, `SCENARIO=` and `WORKSPACE=<plugin>/<mode> <url>` lines. Progress and errors go to stderr.
- `restart` keeps the scratch and the scenario env; it takes only `--plugin` and `--json`.
- `stop` stops that instance only and deletes its scratch.
- Exit codes: `0` ok; `1` boot failure; `2` usage error (also: `stop` refused because another live process holds the lock in `booting` or `restarting`; `--force` overrides); `3` invalid plugin bundle or install; `4` plugin activation error; `5` plugins not active before the timeout. Signals: 129 (SIGHUP), 130 (SIGINT), 143 (SIGTERM) when interrupted during startup or while waiting for plugins.
- After a failure (1, 4, 5) the instance is cleaned up and a `boot-failure` evidence record is written to `artifacts/ui/launcher/<timestamp>/` (also announced on stderr as `failure report: <dir>`, followed by one JSON line).
- Environment: `CHROME_PATH` (Chrome binary; else a system install, else `.cache/ui-browser`), `AGENT_BROWSER_*` (set by `buildAgentEnv`; inherited ones are stripped for the agent-browser child). `LH_ENABLE_TEST_PROVIDER` and `LH_TEST_PROVIDER_SCRIPT` from the parent shell are stripped; ambient variables matching `AMBIENT_SECRET_ENV` are never forwarded to the instance.

## Evidence schema (version 1)

Every evidence dir holds one `evidence.json`, written with `writeEvidence(dir, record)`: validated, string values redacted, keys sorted (the same record serializes to the same bytes). Redaction replaces the values of `AMBIENT_SECRET_ENV` variables present in `process.env`, bearer tokens, `sk-...` keys and `api_key=`/`secret:`-style pairs with `[REDACTED]`, and the home dir with `~`. Env dumps are never written. The copied `server.log` and `scenario.json` are redacted too.

```
{ schema: 1,
  kind: "e2e-test" | "ui-check" | "boot-failure" | "a11y" | "visual" | "interaction",
  name, status: "passed" | "failed" | "skipped", startedAt, finishedAt,       // ISO 8601
  app: { version, commit (short sha), dirty },
  platform: { os, arch, release, node },
  scenario: { name, testProvider } | null,
  theme: "light" | "dark" | null,
  viewport: { width, height } | null,
  lifecycle: { state, port, scratchName },       // scratchName is a basename, never a path
  files: { screenshots: [], a11ySnapshot?, serverLog?, axe?, visualDiff? },   // relative to the evidence dir
  console: [], httpErrors: [], jsErrors: [], inAppErrors: [],
  interactions: [{ step, ok, detail }],
  axe: { violations, byImpact, newViolations? } | null,
  visual: { ... } | null,
  notes: [] }
```

Writers in the host: e2e failures (`artifacts/ui/e2e/<run-id>/<test>/`, kind `e2e-test`), e2e boot failures (kind `boot-failure`), `ui:check` (`<out>/<route>/`, kind `ui-check`), the launcher failure report (kind `boot-failure`), the a11y run (`artifacts/ui/a11y/<run-id>/`, kind `a11y`). `buildEvidence(partial)` in `scripts/ui/evidence.mjs` fills the defaults; it is not part of the stable surface, so external writers should fill every field themselves.

## Layout checks

`runLayoutChecks(page, { limit })` returns heuristic findings for horizontal overflow, clipped text in controls and headings, overlapping controls, and unreachable controls. Individual detectors are `findHorizontalOverflow`, `findClippedText`, `findOverlappingControls`, and `findUnreachableControls`; each takes a Puppeteer page and an optional maximum finding count. `LAYOUT_KINDS` lists the kinds. `layoutKey(surface, viewport, finding)` builds a stable key for an allowlist. Findings contain `kind`, `label`, and `detail`; inspect them in context before treating them as product defects. Known findings: [`known-ui-issues.md`](known-ui-issues.md).

## Plugin harness migration

Once the plugin harness imports qa-kit, these helpers can be deleted and replaced:

| Plugin harness helper | Replace with |
| --- | --- |
| `launcher.mjs` `agentBrowserBin`, `agentBrowserConfig`, `cleanAgentEnv`, `sessionName`, `closeBrowserSession` and any agent-browser spawn wrapper | `runAgentBrowser`, `closeAgentBrowserSession`, `checkBrowserArgs`, `sessionName`, `buildAgentEnv` |
| `host.mjs` `findChrome(hostDir)` and its own sandbox detection | `resolveChrome()` / `findChrome()` and `needsNoSandbox()` |
| `lifecycle.mjs` / `lifecycle-pure.mjs` owner layer (its own `owner` record and classifier) | Read the lock v2 fields directly: `state` (`booting`/`ready`/`restarting`/`stopping`), `token`, `owner` plus `isLockOwnerAlive(lock)`; classify stale/live/foreign from those and call `sweepStaleScratches()` instead of reaping by hand |
| `launcher.mjs` `readLock`, `host.mjs` lock probing | `readLock(lockPath())`, `isPidAlive`, `releaseLock` |
| `plugin.mjs` secret scrubbing via `AMBIENT_SECRET_ENV` | `redact()` for every string written to evidence |
| `ui-checks.mjs` / `test-ui.mjs` axe wrapper and its violation shape | `runAxe(page, { include, exclude, tags })` |
| `browser.mjs` `watchPage`, `inAppErrors`; `test-ui.mjs` use of host `check.mjs` through `hostModule` | `collectPageIssues`, `findInAppErrors`, `describeInAppError`, `IN_APP_ERROR_TEXT`, `KNOWN_NOISE` |
| `host.mjs` `hostModule(host, "scripts/ui/instance.mjs" \| "scripts/isolated-env.mjs" \| "scripts/ui/check.mjs")` | One `import(<hostRoot>/scripts/ui/qa-kit.mjs)` plus a `QA_KIT_VERSION` check |
| `test-ui.mjs` ad-hoc `report.json` layout | One `evidence.json` per evidence dir (schema above, `writeEvidence`); keep extra files (screenshots, `axe.json`, `server.log`) and list them under `files` |

The CLI stays the way to start and stop instances (`start`/`restart`/`stop --json`); `startInstance` etc. are for in-process callers such as the host's e2e harness.
