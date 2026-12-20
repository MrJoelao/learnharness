# GitHub Actions diagnostics

Two read-only procedures for this repository: measuring Actions usage, and handling a fork whose workflows GitHub has disabled.

## 1. Usage report

```bash
npm run actions:usage -- --repo MrJoelao/learnharness --since 2026-12-06
node scripts/actions-usage.mjs --since 2026-12-06 --until 2026-12-12 --json > before.json
```

Flags: `--repo owner/name` (default: current repo via `gh`), `--since` (default 14 days ago), `--until` (default today), `--max-runs N` (default 500, newest first), `--json`. The script only reads: `gh api` GET calls on runs and jobs.

Before/after comparison:

- Use windows of the same length (for example 7 days before a change and 7 days after). Runs per day and gaps are only comparable within equal windows.
- Compare `runs per workflow`, `per OS`, and `per job name`, not the raw total. Matrix and retry behaviour shifts the totals.
- Queue time (median/p90) tells you whether runner contention changed.
- Duplicate SHAs and no-step cancelled jobs are the waste and infra signals to drive down.

**runner-minutes = sum of job durations, not billed minutes (public repos on standard runners are free; private repos apply OS multipliers).** Do not quote the report total as a bill. Jobs labelled `other` have no OS runner label (typically skipped or unexpanded matrix jobs) and carry 0 minutes.

## 2. When GitHub disables Actions

Symptom: runs are not created, or the repo shows "Workflows on this fork have been disabled" (or equivalent) and no new runs appear.

Known documented causes, to check first:

- Scheduled workflows are disabled after 60 days without repository activity (public repositories).
- Workflows are disabled by default on newly created forks, until the owner enables them.

The actual cause for this repository is unconfirmed. Do not assume either cause without the evidence below.

Steps (all read-only):

1. Record the state.
   ```bash
   gh api repos/MrJoelao/learnharness/actions/permissions
   gh api repos/MrJoelao/learnharness/actions/workflows --jq '.workflows[]|{name,state}'
   ```
   Workflow states: `active`, `disabled_manually`, `disabled_inactivity`, `disabled_fork`.
2. Check GitHub notifications and the account email for a message about Actions being disabled. Copy the exact wording.
3. Note the exact UTC time the disablement was first observed and the exact message text.
4. Collect the last runs.
   ```bash
   gh run list --limit 20 --json databaseId,workflowName,event,conclusion,createdAt
   ```
5. Inspect failed runs for auth or rate-limit errors. Look at the failed job logs for `401`, `403`, `rate limit`, or token/permission errors, not only the final status.
   ```bash
   gh run view <databaseId> --log-failed | grep -iE '401|403|rate limit|token|permission'
   ```
6. If the cause is still unclear after this, open a GitHub Support ticket. Include:
   - Repository name, `gh repo view --json isFork,parent` output, and whether the repo is a fork.
   - Exact disablement message, UTC timestamp, and screenshot if available.
   - Output of the two commands in step 1.
   - Last 20 run IDs from step 4 with their `createdAt` values.
   - Relevant failed-run log excerpts from step 5, if any.
   - The last commit date on the default branch and the date of the last human push.

What is out of scope, by decision:

- No automation to bypass GitHub restrictions.
- No keep-alive commits, dummy pushes, or cron-based activity to prevent inactivity disablement.
- No detaching the fork from its upstream without an explicit owner decision. Detaching would change PR and issue metadata and is not a fix for a disabled Actions state.
