# QA concurrency acceptance report

What was tested: the QA kit's per-checkout lock and scratch isolation with several git worktrees of the same repository running at once, plus one agent end-to-end flow. Commands are shown in generic form (`<worktree>` is a checkout directory, `<url>` the instance URL printed by `start`).

## Part 1: flaky `HTTP 400: /api/study` in e2e

Cause: `components/study-tracker.ts` sends its first `active` ping as soon as the page treats the chat as started. That can precede the server persisting the first message, so `src/server/study.ts` answers `400 chat_not_started`. The tracker retries on the next ping tick (the 200 that follows), so no study time is lost and there is no client race to fix. The server contract stays unchanged; the harness lists the response as expected instead: `tests/e2e/harness.ts` `EXPECTED_HTTP_FAILURES` has `{ status: 400, pathname: "/api/study" }` (KUI-6 in `docs/known-ui-issues.md`).

Verification: `npx tsx --test --test-concurrency=1 tests/e2e/chat-ai.e2e.ts`, three runs, each exit 0 with 4 passing tests (83 to 102 s).

## Part 2: concurrency

Setup: the primary checkout plus three extra worktrees on the same commit, each with `npm ci && npm run plugins:setup`.

### a) Three instances at once (pass)

In each worktree, in parallel: `node scripts/ui/cli.mjs start --scenario streaming --json`. All exit 0 (143 to 164 s wall time, three cold `next dev` compiles in parallel). Each got its own port, its own scratch and its own lock token; all locks were `ready`.

A chat turn run in parallel on all three (`POST /api/chats`, `POST /api/chat`, poll until `turnInFlight` is false) finished in 13 s each with the scripted reply. Browser per worktree: `npm run ui:browser -- open <url>`, `snapshot -i`, `screenshot artifacts/ui/<name>.png`, `close`, all exit 0. `ui:browser` rejects `--session`: the wrapper assigns one session per instance (`lh-<scratch name>`), which keeps the browsers apart.

### b) Restart and stop isolation (pass)

While a turn was running on instance 3, at the same moment: `cli.mjs restart <scratch-1> --json` on instance 1 and `cli.mjs stop <scratch-2>` on instance 2.

| Event | Result |
| --- | --- |
| stop of instance 2 | exit 0 after 0.6 s; scratch and lock removed, port refuses connections (curl exit 7), doctor shows `no lock` |
| turn on instance 3 | finished after 12.6 s, unaffected |
| restart of instance 1 | exit 0 after 35 s, same port, new pid; serves a fresh turn |

### c) Same-checkout race (pass)

Five simultaneous `node scripts/ui/cli.mjs start --json` in one checkout: one winner (exit 0, 28.5 s), four losers exit 1 after 0.22 to 0.27 s with `an isolated instance is already running in this checkout (pid ... on port ...); stop it first`. `ui:doctor` showed a single owner. `stop` exit 0, doctor then `no lock`.

### d) Stale lock takeover after `kill -9` (pass)

`kill -9 -- -<pgid>` of the whole server group. Doctor: `stale lock (owner pid ... dead or reused); next start replaces it`. The next `cli.mjs start` exited 0 and took over the lock with a new token and port. The dead instance's scratch was swept by that `start` when it had never been restarted.

Finding, fixed: a scratch that had been restarted was not swept after the crash. `restartInstance` wrote a `kept` marker before every restart and never removed it, and the sweeper skips scratches with it. The marker is now removed once the restarted server is up, and stays only after a failed restart (`tests/ui-instance.test.ts` covers the sweeper side: a restarted scratch without the marker is swept, one with it survives; the real start → restart → `kill -9` → start sequence was re-run and the scratch was swept).

### Cleanup (pass)

All instances stopped; `ui:doctor` in every checkout reported `no lock`.

## Agent verification: Claude Code (pass)

Followed the agent procedure in `docs/agent-ui-testing.md` with the `streaming` scenario: `ui:doctor`, `start`, `ui:browser open/snapshot/fill/click`, then progressive streaming observed as the length of `main` innerText growing over successive samples (167, 1451, 2411, 3089 characters at 4 s intervals) until the Stop button disappeared and the scripted reply was complete. A second message in the same chat got `[lh-test] script exhausted`, as documented. Then `ui:browser close`, `stop`, doctor `no lock`. `tests/e2e/chat-ai.e2e.ts`: exit 0, 4 of 4 passing.

## Pending

Agent verification with Codex and Antigravity has not been run yet.

## Review follow-up: restart of a foreground instance, lock updates, identity, hooks

- Foreground `ui:dev` plus `restart` from another shell (reproduced): the monitor watched the first server pid, saw it die during the restart, deleted the scratch and exited 1; the restart then failed with `server exited before ready`. The monitor now follows the lock (`foregroundVerdict`), so a restart is invisible to it; `stop` from another shell still ends it. Re-run: restart exit 0, same port, new pid, foreground alive; `stop` exit 0, no leftover process, scratch or lock.
- `updateLock` read and rewrote the lock outside the mutex (reproduced: 4 processes x 30 updates kept 33 of 120 fields). It now runs inside the mutex, and `stopping` is terminal, so a restart racing a stop errors instead of reviving the instance.
- Readiness checks the `x-lh-instance` header against the lock token, not just `GET /` returning 200.
- Scenario teardown runs once per instance from `stopInstance`, with the port saved in that instance's scratch.
