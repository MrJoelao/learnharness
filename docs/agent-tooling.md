# Agent tooling, hooks, and verification internals

Reference for the local verification runner, test memory guards, automatic agent hooks, ratchet, and plugin checks. For everyday commands and hard rules, see [`../AGENTS.md`](../AGENTS.md).

## `npm run verify` details

`npm run verify` runs six steps in order: `typecheck`, `lint`, `generated` (`check:generated`), `ratchet` (`check:ratchet`), `plugins` (`check:plugins`), and `tests` (`test:changed`). It keeps going after a failure and prints the tail of each failing step.

- `npm run verify -- --failures-only` prints only the error lines of each failing step (tsc errors, ESLint problems, failing tests) and falls back to the raw tail when it finds none. The Stop hook uses it.
- `npm run verify -- --full` runs the whole `npm test` in the `tests` step instead of `test:changed`. CI runs this, with `--stream`.
- `--stream` pipes each step's output live, prefixed with `[<step>]` (or grouped with `::group::` when `GITHUB_ACTIONS` is set), so a hanging step is visible. It is on by default when `CI` is set; `--no-stream` turns it off. The Stop hook never streams.
- `--skip=<step>[,<step>]` skips named steps.
- Exit codes: `0` all steps passed, `1` a step failed, `2` bad argument or lock/IO error (verify did not run), `3` lock wait timed out, `130`/`143`/`129` interrupted by SIGINT/SIGTERM/SIGHUP. On interrupt, verify stops the running step's whole process tree before it releases the lock.
- One verify run per checkout at a time. A lock file in the git dir (`lh-verify.lock`) makes a second run print `[verify] waiting for lock held by pid N` and wait. It gives up after 10 minutes with exit code 3; set `LH_VERIFY_LOCK_TIMEOUT_MS` to change that. The Stop hook waits only 5 seconds, then warns that another verify holds the lock (pid N) and does not block. A lock whose holder is dead, or older than 30 minutes, is taken over.
- `test:changed` (`scripts/test-changed.mjs`) picks tests by file name. When any changed source file has no matching test, or a changed file is shared infrastructure (`package.json`, lockfile, tsconfig, `scripts/lib/**`, `src/**/lib/**`, index files, test helpers) or runtime documentation (`AGENTS.md`, `CLAUDE.md`, `README.md`, `skills/**`, `docs/plugin-*` and similar), or no comparison base resolves, it runs the full suite and prints why. `--list` prints the decision without running.

## Test runner guards

`npm test` and the `test:*` scripts (except `test:e2e`) run through `scripts/run-tests.mjs`, which adds two guards. A failing assertion on a DOM node once used about 50 GB and froze the machine (2026-12-10).

- **Memory cap.** On Linux with a systemd user manager, the run goes into a transient user scope with no swap and `MemoryMax=max(8G, 3G per worker)`. Workers come from `--test-concurrency` or `TEST_CONCURRENCY` (default 2). `TEST_MEMORY_MAX` sets another cap, `off` or `0` disables it, and values under 256M are rejected with a note and the default is used. OOM kills the whole scope. Only a real cap OOM prints one `run-tests: killed by the ... memory cap` line and exits 137. Ctrl-C and SIGTERM stop the scope. macOS, Windows, and Linux without a user manager run uncapped, and Linux prints one stderr note.
- **DOM-safe asserts.** `tests/support/dom-safe-assert.ts` is preloaded with `--import`. It covers `equal`, `strictEqual`, `deepEqual`, `deepStrictEqual`, `partialDeepStrictEqual`, their `not*` forms, and `match`/`doesNotMatch` with a node. Nodes anywhere in the operands (any depth, class instances, symbol keys, Maps, Sets) are found by a fail-safe walk, and Node's own pass/fail logic then runs with a sentinel Error message so no diff is built; a short message replaces it. Other failures keep Node's diff. Nodes hidden behind getters are not seen. Still assert on plain values: `menu() === null`, text content, attributes.

Bypasses: `tsx --test` run directly, `test:e2e`, and the CI `npx electron --import tsx --test ...` steps in `.github/workflows/ci.yml` and `release.yml` skip both guards. Run single files with `node scripts/run-tests.mjs tests/<name>.test.ts`.

## Automatic checks

Claude Code, Codex and Antigravity run the same two hooks. After an edit, this checkout's ESLint checks each edited `.ts`/`.tsx`/`.js`/`.mjs`/`.jsx` file inside it; files in other repos are skipped. When the agent tries to stop with changed code files or new commits since session start, the Stop hook runs `npm run verify -- --failures-only` and sends the failures back, each failing step with its own tail. It blocks at most 3 times in a row on unchanged code, then lets the agent stop with a warning. Exit codes 2, 3 and 129/130/143 only warn: they mean verify could not start, the lock is held, or something other than the hook's own timeout interrupted verify, which the agent cannot fix by editing code, so the hook never blocks on them. If `git status` or `git diff HEAD` fails, the hook prints one `[stop-gate]` line on stderr and allows the stop.

| Agent | Config | Per-file lint | Stop gate | Notes |
| --- | --- | --- | --- | --- |
| Claude Code | `.claude/settings.json` | `Edit`, `Write`, `MultiEdit`. Errors go back to the model | `decision: block` | Cap warning via `systemMessage` |
| Codex | `.codex/hooks.json` | `apply_patch`. Errors arrive as `additionalContext`, the edit stands | `decision: block` | Shell edits are not linted, the Stop gate catches them |
| Antigravity | `.agents/hooks.json` | `write_file`, `edit_file`. Errors replace the tool result, which says the edit was applied | `decision: continue` | Cap warning on stderr only. Verified via `hooks:doctor` |

- Codex ignores project config until the project is trusted, then asks you to approve each hook. Review them with `/hooks`. For `codex exec`, pass `--trust`, plus `--dangerously-bypass-hook-trust` if the hooks were never approved. Editing a hook voids its approval.
- Codex hooks did not fire in an untrusted linked worktree (`git worktree add`). Trusting the worktree may fix this, nobody has checked. If no hook runs, run `npm run verify` yourself.
- The Codex and Antigravity hook commands run through POSIX `sh` (Linux, macOS, WSL or Git Bash). Claude Code's hooks call `node` directly.
- Without `node_modules`, per-file lint is skipped and the Stop hook warns instead of blocking. Run `npm ci`.
- If verify hits the Stop hook's 280 s limit, the hook warns and names the step that was running, so run that step yourself.
- The Stop hook keeps its per-session state in `lh-stop-verify-<hash>.json` in the OS temp dir. The name is a hash of the session id. Files older than 7 days are deleted at session start.
- Known limitations, not covered by tests against the real agents: Antigravity's `overwriteResult` (the per-file lint reply) has not been checked live; Codex hooks need a trusted project (`--trust` for `codex exec`) and per-file lint covers only `apply_patch`; both configs run through POSIX `sh -c`, so they do not run on native Windows.
- `npm run hooks:doctor` checks that hooks can run in this checkout: git and a work tree, the Node version against `engines.node`, POSIX `sh`, `node_modules/.bin`, ESLint, that each agent config parses and points at existing adapters, and a session-start dry run per adapter. It is read-only and exits 1 when a required check fails. Run it when a hook seems silent.
- Hook logic lives in `scripts/hooks/core/` (`lint-file.mjs`, `stop-gate.mjs`). The files in `scripts/hooks/adapters/` only translate each agent's payloads, so change behavior in core.

## Lint baseline, ratchet, and plugin checks

ESLint (`eslint.config.mjs`, local rules in `eslint-rules/`) enforces the import law, React hooks rules, `lh/pill-class`, `lh/theme-tokens`, and `lh/surface-roles`. Existing violations are frozen in `eslint-suppressions.json`. `reportUnusedDisableDirectives` is an error, so a stale `eslint-disable` fails lint.

`npm run check:ratchet` (`scripts/check-ratchet.mjs`, the `ratchet` verify step) fails when a debt marker count grows in any file that differs from the shared base. It counts per file:

- entries in `eslint-suppressions.json`
- `eslint-disable` comments that name `lh/*` or `react-hooks/*`, or name no rule
- `@ts-expect-error` and `@ts-ignore`
- skipped and todo tests
- `any` types, found with the TypeScript AST (markers inside strings do not count)

`check:ratchet`, `check:plugins` and `test:changed` share one base (`scripts/lib/base-ref.mjs`): the merge-base of `HEAD` with `--base <ref>` (not available on `test:changed`), else `LH_RATCHET_BASE`, else `origin/dev`, else `dev`. With no default base they warn and skip (exit 0). An explicit ref that does not resolve exits 2. Exit 1 means a count grew, exit 2 means a bad argument, an unresolvable explicit base or no git repo.

`npm run check:plugins` (`scripts/check-plugins.mjs`, the `plugins` verify step) validates plugins under `plugins/` and `examples/plugins/` that differ from the shared base (`--all` validates every plugin; `--base <ref>` overrides the base). Before validating, it runs `plugins:build-core` when a `plugins/*` plugin is in scope, and `npm run build` in each non-core `plugins/*` package that has a `build` script. If a `plugins/*` package declares missing dependencies, run `npm run plugins:setup` first.
