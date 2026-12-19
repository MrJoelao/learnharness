# QA concurrency acceptance report

Run on 2026-12-19 at commit 955d5456 (branch `feat/qa-consolidation`) plus the KUI-6 harness change. Checkouts: `/home/joel/lh-qa` (primary) and the worktrees `lh-qa-a11y`, `lh-qa-visual`, `lh-qa-e2e` (same commit, `npm ci && npm run plugins:setup` run in each). Host Node is v24.24.0, so `ui:doctor` reports the required check `Node: v24.24.0 (engines >=26)` as failed; every other check passed and all commands below still ran.

## Part 1: flaky `HTTP 400: /api/study`

Cause: `components/study-tracker.ts` sends its first `active` as soon as the page treats the chat as started. That can precede the server persisting the first message, so `src/server/study.ts` answers `400 chat_not_started`. The tracker handles this by design (`retry = true`, resend on the next ping tick), which is the 200 that follows in the log. No study time is lost, so there is no client race to fix. Changing the server to a 200 no-op would change the documented `/api/study` contract, so the harness lists the expected response instead: `tests/e2e/harness.ts` `EXPECTED_HTTP_FAILURES` gets `{ status: 400, pathname: "/api/study" }`, documented as KUI-6 in `docs/known-ui-issues.md`.

Verification, `npx tsx --test --test-concurrency=1 tests/e2e/chat-ai.e2e.ts`, three runs: exit 0 / 4 pass / 83 s, exit 0 / 4 pass / 88 s, exit 0 / 4 pass / 102 s.

## Part 2: concurrency

### a) Three instances at once

Commands, run in parallel from each worktree: `node scripts/ui/cli.mjs start --scenario streaming --json`. All exit 0; wall time 164 s, 143 s, 164 s (three cold `next dev` compiles in parallel).

| Worktree | Port | Scratch | Lock token (prefix) | Lock state |
| --- | --- | --- | --- | --- |
| lh-qa-a11y | 3686 | /tmp/lh-run.z234c6 | c241ef99 | ready |
| lh-qa-visual | 3599 | /tmp/lh-run.0V7Uxg | 9f3a8505 | ready |
| lh-qa-e2e | 4008 | /tmp/lh-run.ld9pxy | b867bb51 | ready |

Chat turn on each, in parallel (`POST /api/chats`, `POST /api/chat`, poll `GET /api/chats/<id>` until `turnInFlight` false): `{"ok":true}`, finished in 13 s on all three, 2 messages, final text starts `## Ember lantern juniper alpha island delta juniper signal willow...` (the scripted text).

Browser, from each worktree: `npm run ui:browser -- open <url>` (exit 0, title "Learning Harness", own port), `snapshot -i` (same sidebar tree), `screenshot artifacts/ui/concurrency-<wt>.png` (exit 0), `close` (exit 0). Screenshots: `/home/joel/lh-qa-a11y/artifacts/ui/concurrency-a11y.png`, `/home/joel/lh-qa-visual/artifacts/ui/concurrency-visual.png`, `/home/joel/lh-qa-e2e/artifacts/ui/concurrency-e2e.png` (about 32 KB each, git-ignored). Note: `ui:browser` rejects `--session`; the wrapper assigns one session per instance (`lh-<scratch name>`), which is what kept the three browsers apart.

### b) Restart #1 and stop #2 while #3 is mid turn

Timeline (seconds from T0, the moment the turn on #3 was posted):

| t | Event |
| --- | --- |
| 1.6 | #3 turn started (`inflight=true` at 2.0, 2 chars) |
| 1.6 | `cli.mjs restart /tmp/lh-run.z234c6 --json` on #1 begins |
| 1.6 | `cli.mjs stop /tmp/lh-run.0V7Uxg` on #2 begins |
| 2.2 | stop #2 exit 0, `stopped; removed /tmp/lh-run.0V7Uxg` |
| 14.2 | #3 turn finished: `inflight=false`, last message 3027 chars (unaffected) |
| 37.0 | restart #1 exit 0, same port 3686, new pid 1118766 |

After: #1 serves a fresh turn (13 s, scripted text present); #2: scratch gone, `lh-ui-instance.json` gone, `ui:doctor` in lh-qa-visual says `no lock`, port 3599 refuses connections (curl exit 7); #3 serves another turn.

### c) Same-checkout race in lh-qa-e2e

After `stop` of #3, five simultaneous `node scripts/ui/cli.mjs start --json`: one winner (exit 0 at 28.5 s, port 3165, scratch /tmp/lh-run.4YQuQY, token 3dee4400), four losers exit 1 after 0.22 to 0.27 s with `error: an isolated instance is already running in this checkout (pid 1120681 on port 3165, /tmp/lh-run.4YQuQY); stop it first`. `ui:doctor` shows one owner: `QA instance running ... pid 1120681, port 3165 (v2 state=ready token=3dee4400, owner alive)`. `stop` exit 0, doctor then `no lock`.

### d) Stale lock

1. `kill -9 -- -<pgid>` of the whole group of #1 (npm, sh, next dev, next-server). Doctor: `stale lock (owner pid 1118766 dead or reused; v2 state=ready token=c241ef99); next start replaces it`. `cli.mjs start` exited 0 and took over (new token 7638af80, port 3284).
2. Finding: the old scratch `/tmp/lh-run.z234c6` was NOT swept in that run. It had been restarted in b), and `restart` writes a `kept` marker that the sweeper (`sweepStaleScratches`, `scripts/ui/instance.mjs`) never removes, even after the restart succeeded. A kill -9 after a restart therefore leaks one scratch. I removed it by hand. This is by design today (kept scratches survive failed restarts so they can be fixed), so I did not change it; clearing the marker after a successful restart would fix the leak.
3. Sweep proof with a never-restarted instance: killed the group of the 7638af80 instance (scratch /tmp/lh-run.lMDYGH, no `kept`), ran `start` again (exit 0, token 69de46d8, port 3537). `/tmp/lh-run.lMDYGH` no longer exists after the start.

### Cleanup

All instances stopped. `ui:doctor` in `lh-qa`, `lh-qa-a11y`, `lh-qa-visual`, `lh-qa-e2e`: `QA instance lock: no lock`. The remaining `/tmp/lh-run.*` directories (8CJg8n, oHHlcJ) carry `harness-session.json` and no `lh-owner.json`: they belong to the separate plugins harness, not these checkouts.

## Agent verification: Claude Code

Agent: Claude Code (Sonnet 5.5), `/home/joel/lh-qa`, scenario `streaming`, following the Agent procedure in `docs/agent-ui-testing.md`.

1. `npm run ui:doctor`: all checks ok except Node (v24.24.0, engines >=26), see above.
2. `node scripts/ui/cli.mjs start --scenario streaming --json`: exit 0, `http://localhost:3362`, scratch /tmp/lh-run.JZ3FKS.
3. `npm run ui:browser -- open http://localhost:3362`, `snapshot -i` (composer `textbox "What do you want to learn?"`).
4. `fill` the composer with "Explain how plants grow", `click` "Start session": navigated to `/chat/chat_...`, composer shows `Stop`.
5. Progressive streaming, measured as the length of `main` innerText: 167, 1451, 2411, 3089 chars at 4 s intervals (then stable, Stop gone). Screenshots taken mid-generation on a second chat: `p3-streaming-a.png` at 949 chars, `p3-streaming-b.png` at 1867 chars (Stop button present), then `p3-final.png` at 3089 chars.
6. Final check: main text contains the scripted "Ember lantern ..." reply, Stop button gone. A second message in the same chat got `[lh-test] script exhausted`, as documented (script progress is per chat).
7. Evidence (git-ignored): `/home/joel/lh-qa/artifacts/ui/p3-streaming-a.png`, `p3-streaming-b.png`, `p3-final.png` (also `p3-stream-1.png`, `p3-stream-2.png`, `p3-stream-mid-1.png`, `p3-stream-mid-2.png` from the first attempt, taken before the text grew).
8. `npm run ui:browser -- close`, `cli.mjs stop /tmp/lh-run.JZ3FKS` (exit 0), doctor: no lock.
9. `npx tsx --test --test-concurrency=1 tests/e2e/chat-ai.e2e.ts`: exit 0, 4 tests, 4 pass, 0 fail, 103 s.

Codex and Antigravity verification were not run in this session (the user's ChatGPT quota is exhausted and the instruction was to use only Claude), so they remain pending.
