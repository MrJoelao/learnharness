---
name: ui-review
description: Review and verify UI work in a real browser. Use when a task involves UI bugs, layout, accessibility, visual review, UI regression checks, or verifying a UI change.
---

# UI review

Full procedure: `docs/agent-ui-testing.md`. Use this as a checklist.

1. Run `npm run ui:doctor` and fix required failures first.
2. Start an isolated instance: `npm run ui:dev -- --profile demo`. Wait for `UI ready: URL`.
3. Drive the real interaction in a browser (preview tools if present, else `npx --no-install agent-browser --session <name>`). Never use a personal browser profile.
4. Screenshot the before and after states, and open each screenshot.
5. Check empty, loading and error states as well as the happy path.
6. While the instance is up, run `npm run ui:check -- --url <URL> ...`. Then stop your instance with Ctrl-C.
7. Run `npm run test:ui:a11y` and the targeted tests for the area. Run `npm run test:e2e` only with the dev server of this checkout stopped.
8. Run `npm run verify`.
9. Report with evidence: screenshot paths, the a11y report path, commands and exit codes. Never claim a check you did not run.
