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

Request the deep tier on a PR with the `ci:deep` label (it also overrides draft and docs-only), or run the workflow manually and choose `tier`. A `labeled` event for any other label is a no-op: it gets its own concurrency group so it cannot cancel the run in progress, every check is reported as `SKIPPED: label event not ci:deep`, and no `ci-verdict` artifact is uploaded.

`quality` always typechecks, so `qa-platforms` no longer repeats `npm run typecheck`.

## Docs-only pull requests

A PR is `docs` only when every changed file is documentation and none is read by the build, tests, packaging or agents. The rule is deliberately conservative: an empty or unreadable file list is `code`.

- Docs allowlist: top-level `*.md`, `LICENSE*`, `docs/**` markdown and images (png, jpg, gif, svg, webp).
- Never docs (denylist, wins over the allowlist): `src/**`, `skills/**`, `tests/**`, `scripts/**`, `.github/**`, `.claude/**`, `.agents/**`, `docs/plugin-*`, `docs/plugin-api/**`, `docs/dialog-overlay-contract.md`, `docs/pill-buttons.md`, `docs/compaction-accounting.md` and `docs/parakeet-model.md` (shipped by electron-builder), `docs/licenses/**`, `README.md` and `THIRD-PARTY.md` (copied into the plugin authoring bundle), `AGENTS.md`, `CLAUDE.md`, `t3.json`, any `package*.json`. Markdown below a subdirectory outside `docs/` (for example `examples/`) is not docs either.

For a docs PR, `quality` runs with `--skip=tests` (typecheck, lint, generated, ratchet and plugins still run) and the other jobs are skipped as `docs-only`. Pushes, dispatch, release calls and `ci:deep` ignore this classification.

## Verdict

The `verdict` job runs with `always()` and writes a table to the step summary. Statuses:

| Status | Meaning |
| --- | --- |
| PASS | The check ran and succeeded. |
| FAIL | The check failed or timed out. |
| SKIPPED | Not required by the tier; the reason is shown (`tier=fast`, `docs-only`, `label event not ci:deep`). |
| NOT_RUN | Required but did not run: cancelled after starting, skipped because a dependency failed, or `plan` failed. |
| BLOCKED | Required but cancelled with no executed step and no runner (GitHub could not provide a hosted runner). Found through `GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs`; the job has `actions: read`. |
| REUSED | The check was not run again: its result comes from the release run that verified the identical commit (see Release dedup). The reason names the attestation and the run attempt. |

The job fails on any FAIL, NOT_RUN or BLOCKED. PASS, SKIPPED and REUSED are green. Unless the run was cancelled or was a no-op, it uploads the `ci-verdict` artifact (14 days) with `{sha, tier, change_class, reused_from, workflow_sha, ratchet_base, checks: [{name, status, reason}], run_id, run_attempt}`. `workflow_sha` is `git hash-object .github/workflows/ci.yml` at the checked-out ref and `ratchet_base` is the base `quality` compared against.

The repository has no branch protection today. If it is added, require only `CI verdict`: it already accounts for every tier.

## Release dedup

Prepare release runs `ci.yml` on the release commit, then pushes that same commit to `main` (`promote`) and usually to `dev` (`sync-dev`) with `RELEASE_TOKEN`, which starts the push CI twice more for an identical SHA. Those push runs reuse the release run's result instead.

How it works:

1. `attest` in `prepare-release.yml` runs only when the called `ci` job (which includes `CI verdict`) succeeded, and before `promote`. With `GITHUB_TOKEN` (`statuses: write`) it posts a `success` commit status on the release SHA: context `learnharness/ci-attested/deep/<git blob sha of .github/workflows/ci.yml at that SHA>`, target URL `.../actions/runs/<id>/attempts/<n>`. It never posts anything else.
2. On a push to `main` or `dev`, `plan` runs `scripts/ci/reuse.mjs`. It reuses only if all of these hold: the newest status of that exact context is `success`; its creator is `github-actions[bot]`; its target URL is a run attempt of this repository; that run's workflow path is `.github/workflows/prepare-release.yml`; and that attempt's jobs include `<caller job> / CI verdict` with conclusion `success`. Any API error or missing item means no reuse: CI runs normally.
3. The same SHA has the same code and workflow files; the `ci.yml` blob in the context guards against tier or config drift; the context carries `deep` because push CI is deep.
4. Reused: `qa-platforms`, `standalone` and `windows-scripts` do not run, and `quality` skips everything but the ratchet. All are reported `REUSED` with the run attempt, and count as passing.

The ratchet is recomputed because its base is not guaranteed to match: the release run compares against the merged ref's tip, while a push to `main` compares against `origin/dev` as it is then, and a push to `dev` against the commit before the push. In the common case these merge-bases are identical, but dev can move during the release (a fast-forwarded dev makes the diff empty). It needs `npm ci` (TypeScript parser) and nothing else, so it stays cheap and is reported as a normal `PASS` or `FAIL` row.

Never reused: pull requests, `workflow_dispatch`, called runs, other branches, and any commit without the attestation. The dev sync that creates a merge commit has a new SHA, so it gets a full CI run.

Force a full run: start CI manually with `workflow_dispatch` and `tier=deep` (dispatch never reuses), or re-run after changing `ci.yml` (the blob no longer matches).

## Concurrency

- Called runs (release): group `ci-call-<ref>`, never cancelled.
- Pull requests: group `ci-pr-<number>`, new pushes cancel the old run. A non-`ci:deep` label event uses `ci-pr-label-<run_id>` instead.
- Manual runs: `ci-dispatch-<ref>-<tier>`, an overlapping run of the same ref and tier replaces the older one.
- Pushes: `ci-<ref>`.

There is no `max-parallel`: only two macOS jobs exist per run (one `qa-platforms` leg, one `standalone` leg), so a cap would only serialize the matrix.

## Caching

Cache misses never fail a job.

| Cache | Jobs | Key |
| --- | --- | --- |
| `.next/cache` | qa-platforms, standalone | `<os>-<arch>-node<version>-next-<hash package-lock.json>-<hash next.config.*, src/**/*.ts(x)>`, restoring by the prefix up to the lockfile |
| Chrome for Testing (`.cache/ui-browser`) | qa-platforms | `chrome-<os>-<arch>-<hash scripts/ui/browser-setup.mjs and chrome.mjs>-<@puppeteer/browsers version>`. `ui:browser:setup` resolves `stable` when it downloads, so the cached build stays until one of those changes. |
| Electron download (`~/.cache/electron`, `~/Library/Caches/electron`, `~/AppData/Local/electron/Cache`) | all jobs that run `npm ci` | `electron-<os>-<arch>-<electron version from package-lock.json>` |

`node_modules` and native build output are not cached across OS or architecture.

## Windows coverage

Product compatibility on Windows is checked by `standalone` (windows-x64) and `windows-scripts`, both in the deep tier: pushes to `dev` and `main`, and releases. The development platforms are Linux and macOS, which the standard tier covers on pull requests.
