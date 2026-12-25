# Known UI issues

Pre-existing layout findings recorded by the e2e layout check (`tests/e2e/layout.e2e.ts`). Each is listed with its key in `tests/e2e/layout-known-issues.json`, which makes the check ignore it; a finding that is not listed fails the run. Fix a product issue, then delete its entry (the run prints stale entries in its evidence notes). These are product findings, not infra regressions: the detectors in `scripts/ui/layout-checks.mjs` only report them.

Found on the `long-content` scenario (huge messages, very long titles) at 1440x900, 1920x1080, 1024x700 and 390x844. Evidence per run: `artifacts/ui/e2e/<run-id>/layout/` (`evidence.json`, `findings.json`).

The teaching-style cards reserve space on the right for their Actions buttons. The overlap detector reports those intentional intersections when both controls are visible.

## Keyboard

On `/chat/new`, pressing Mod+K can focus the sidebar’s **Search items** field instead of the model selector documented in [Keyboard](keyboard.md). The sidebar still registers a direct Mod+K listener alongside the shortcut registry. The keyboard suite opens the selector from its model button, verifies focus on the model search field, and checks that Escape dismisses it. Mod+Shift+F has its own sidebar-search test.
