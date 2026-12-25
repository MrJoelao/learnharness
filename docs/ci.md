# CI tiers

`.github/workflows/ci.yml` runs progressively: a `plan` job (`scripts/ci/plan.mjs`) picks a tier and which jobs run, and a final `verdict` job (`scripts/ci/verdict.mjs`) reports one status per check. Heavy jobs are gated with job-level `if`, never with workflow `paths` filters, so no check is left pending.

## Tiers

| Trigger | Tier | quality (verify) | qa-platforms (linux, macOS) | standalone (mac, win, linux) | windows-scripts |
| --- | --- | --- | --- | --- | --- |
| Draft PR | fast | yes | no | no | no |
| Ready PR | standard | yes | yes | no | no |
| PR with label `ci:deep` | deep | yes | yes | yes | yes |
| Push to `main` or `dev` | deep | yes | yes | yes | yes |
| Release (`workflow_call`, input `tier` defaults to `deep`) | deep | yes | yes | yes | yes |
| Manual dispatch (input `tier`, default `deep`) | as chosen | yes | standard, deep | deep | deep |

Request the deep tier on a PR with the `ci:deep` label (it also overrides draft and docs-only), or run the workflow manually and choose `tier`. The label is read by `plan` on every pull request run (opened, synchronize, reopened, ready for review), so it applies from the next push; adding a label does not start a run. For an immediate deep run use `workflow_dispatch` with `tier=deep` on the branch.

`quality` always typechecks, so `qa-platforms` no longer repeats `npm run typecheck`.

## Docs-only pull requests

A PR is `docs` only when every changed file is documentation and none is read by the build, tests, packaging or agents. The rule is deliberately conservative: an empty or unreadable file list is `code`.

- The changed-file list is taken without rename detection, so moving a protected file into `docs/` lists the old path too and is code.
- Docs allowlist: top-level `*.md`, `LICENSE*`, `docs/**` markdown and images (png, jpg, gif, svg, webp).
- Never docs (denylist, wins over the allowlist): `src/**`, `skills/**`, `tests/**`, `scripts/**`, `.github/**`, `.claude/**`, `.agents/**`, `docs/plugin-*`, `docs/plugin-api/**`, `docs/dialog-overlay-contract.md`, `docs/pill-buttons.md`, `docs/compaction-accounting.md` and `docs/parakeet-model.md` (shipped by electron-builder), `docs/licenses/**`, `README.md` and `THIRD-PARTY.md` (copied into the plugin authoring bundle), `AGENTS.md`, `CLAUDE.md`, `t3.json`, any `package*.json`. Markdown below a subdirectory outside `docs/` (for example `examples/`) is not docs either.

For a docs PR, `quality` runs with `--skip=tests` (typecheck, lint, generated, ratchet and plugins still run) and the other jobs are skipped as `docs-only`. Pushes, dispatch, release calls and `ci:deep` ignore this classification.

## Verdict

The `verdict` job runs with `always()` and writes a table to the step summary. Statuses:

| Status | Meaning |
| --- | --- |
| PASS | The check ran and succeeded. |
| FAIL | The check failed or timed out. |
| SKIPPED | Explicitly not required by the tier (`run_*=false`); a missing planner flag counts as required; the reason is shown (`tier=fast`, `docs-only`). |
| NOT_RUN | Required but did not run: cancelled after starting, skipped because a dependency failed, or `plan` failed. |
| BLOCKED | Required but cancelled with no executed step and no runner (GitHub could not provide a hosted runner). Found through `GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs`; the job has `actions: read`. |
| REUSED | The check was not run again: its result comes from the release run that verified the identical commit (see Release dedup). The reason names the attestation and the run attempt. |

`needs.<job>.result` decides pass or fail: a job that did not succeed there is never PASS, whatever the API rows say. The jobs API only refines it (BLOCKED, which matrix leg failed). The job fails on any FAIL, NOT_RUN or BLOCKED. PASS, SKIPPED and REUSED are green. Unless the run was cancelled, it uploads the `ci-verdict` artifact (14 days) with `{sha, tier, change_class, reused_from, workflow_sha, ratchet_base, checks: [{name, status, reason}], run_id, run_attempt}`. `workflow_sha` is the blob sha of `.github/workflows/ci.yml` at `github.workflow_sha`, the commit whose workflow file actually ran (for a called run that is the caller's commit, not the checked-out release ref) and `ratchet_base` is the base `quality` compared against.

The repository has no branch protection today. If it is added, require only `CI verdict`: it already accounts for every tier.

## Release dedup

Prepare release runs `ci.yml` on the release commit, then pushes that same commit to `main` (`promote`) and usually to `dev` (`sync-dev`) with `RELEASE_TOKEN`, which starts the push CI twice more for an identical SHA. Those push runs reuse the release run's result instead.

How it works:

1. `attest` in `prepare-release.yml` runs only when the called `ci` job (which includes `CI verdict`) succeeded, and before `promote`. A local `uses: ./.github/workflows/ci.yml` runs the `ci.yml` of the commit the release run started on (`GITHUB_SHA`), so `attest` compares the blob of `ci.yml` there with the blob at the release SHA; when they differ it posts nothing, says so in the step summary and the job still succeeds. Otherwise, with `GITHUB_TOKEN` (`statuses: write`) it posts a `success` commit status on the release SHA: context `learnharness/ci-attested/deep/<git blob sha of .github/workflows/ci.yml at that SHA>`, target URL `.../actions/runs/<id>/attempts/<n>`. It never posts anything else.
2. On a push to `main` or `dev`, `plan` runs `scripts/ci/reuse.mjs`. It reuses only if all of these hold: the newest status of that exact context is `success`; its creator is `github-actions[bot]`; its target URL is a run attempt of this repository; that run's workflow path is `.github/workflows/prepare-release.yml`; that attempt's jobs include `<caller job> / CI verdict` with conclusion `success`; and that run's `ci-verdict` artifact has `sha` equal to the pushed SHA, `tier` `deep`, `workflow_sha` equal to the `ci.yml` blob this push runs, the same `run_id` and `run_attempt` as the status target, and no FAIL, NOT_RUN or BLOCKED row. Any API error or missing item means no reuse: CI runs normally.
3. The same SHA has the same code and workflow files; the `ci.yml` blob in the context guards against tier or config drift; the context carries `deep` because push CI is deep.
4. Reused: `qa-platforms`, `standalone` and `windows-scripts` do not run, and `quality` skips everything but the ratchet and plugin validation. All are reported `REUSED` with the run attempt, and count as passing.

The ratchet and `check:plugins` (`npm run verify -- --skip=typecheck,lint,generated,tests`, after `npm ci` and `plugins:setup`) are recomputed because both select against a base that is not guaranteed to match: the release run compares against the merged ref's tip, while a push to `main` compares against `origin/dev` as it is then, and a push to `dev` against the commit before the push. In the common case these merge-bases are identical, but dev can move during the release (a fast-forwarded dev makes the diff empty). They are reported as one normal `PASS` or `FAIL` row.

Never reused: pull requests, `workflow_dispatch`, called runs, other branches, and any commit without the attestation. The dev sync that creates a merge commit has a new SHA, so it gets a full CI run.

Force a full run: start CI manually with `workflow_dispatch` and `tier=deep` (dispatch never reuses), or re-run after changing `ci.yml` (the blob no longer matches).

## Concurrency

- Called runs (release): group `ci-call-<ref>`, never cancelled.
- Pull requests: group `ci-pr-<number>`, new pushes cancel the old run.
- Manual runs: `ci-dispatch-<ref>-<tier>`, an overlapping run of the same ref and tier replaces the older one.
- Pushes: `ci-<ref>`.

There is no `max-parallel`: `qa-platforms` shards E2E across 3 legs on Linux (`a11y`, `chat`, `flows`) while macOS stays one leg so it does not queue behind GitHub's macOS runner concurrency limit.

## Caching

Cache misses never fail a job. Chrome for Testing is not cached: hosted runners use the system Chrome first.

| Cache | Jobs | Key |
| --- | --- | --- |
| `.next/cache` (restored on every run, saved only after a push to `dev` or `main`, so pull requests never fill the 10 GB repository cache) | qa-platforms, standalone | `<os>-<arch>-node<version>-next-<hash package-lock.json>-<hash next.config.*, src/**/*.ts(x)>`, restoring by the prefix up to the lockfile |
| Electron download (`~/.cache/electron`, `~/Library/Caches/electron`, `~/AppData/Local/electron/Cache`) | all jobs that run `npm ci` | `electron-<os>-<arch>-<electron version from package-lock.json>` |

`node_modules` and native build output are not cached across OS or architecture.

## Windows coverage

Product compatibility on Windows is checked by `standalone` (windows-x64) and `windows-scripts`, both in the deep tier: pushes to `dev` and `main`, and releases. The development platforms are Linux and macOS, which the standard tier covers on pull requests.
