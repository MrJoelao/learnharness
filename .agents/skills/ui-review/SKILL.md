---
name: ui-review
description: Review and verify UI work in a real browser. Use when a task involves UI bugs, layout, accessibility, visual review, UI regression checks, or verifying a UI change.
---

# UI review

Follow the "Agent procedure" in `docs/agent-ui-testing.md`. It is the single source: prerequisites, scenario choice, isolated instance, browser, evidence, tests, cleanup and report.

Before every push run `npm run qa:fast`; before marking a PR ready run `npm run qa:verify`; for high-risk changes run `npm run qa:deep`. CI tiers: draft PR = fast, ready PR = standard, `ci:deep` label = deep (see `docs/ci.md`).
