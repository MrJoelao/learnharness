# Known UI issues

Pre-existing layout findings recorded by the e2e layout check (`tests/e2e/layout.e2e.ts`). Each is listed with its key in `tests/e2e/layout-known-issues.json`, which makes the check ignore it; a finding that is not listed fails the run. Fix a product issue, then delete its entry (the run prints stale entries in its evidence notes). These are product findings, not infra regressions: the detectors in `scripts/ui/layout-checks.mjs` only report them.

Found on the `long-content` scenario (huge messages, very long titles) at 1440x900, 1920x1080, 1024x700 and 390x844. Evidence per run: `artifacts/ui/e2e/<run-id>/layout/` (`evidence.json`, `findings.json`).

| Id | Surface | Viewports | Finding |
| --- | --- | --- | --- |
| KUI-1 | chat | all four | The scan reports message actions outside the clipped box of a very long user message. Branch and Side conversation appear below it, and Edit and Delete can appear above it. On macOS at 1024x700 the clipped Branch and Side conversation actions also overlap the composer's Attach and Send buttons. |
| KUI-2 | home, chat | 390x844 | The open sidebar overlaps home controls (node search, composer, Teach/Practice, Import notes and Study time) and chat controls (Sources, the model setup button, composer and dictation). |
| KUI-3 | settings | 390x844 | The "key ↗ not set" row in the Keys tab is wider than the viewport, so the page scrolls horizontally (407px content in 390px). |
| KUI-4 | chat | 1440x900, 1920x1080, 1024x700 | The scan intermittently reports a 32×29 px intersection between the long title button and Close sidebar. |
| KUI-5 | home, chat | 390x844 | Horizontal overflow was measured after teaching styles loaded on home (561px) and on the long chat (585px). |

The teaching-style cards reserve space on the right for their Actions buttons. The overlap detector reports those intentional intersections when both controls are visible.

## Study tracker

KUI-6: in a full `test:e2e` run, a chat turn can show `HTTP 400: /api/study` once (server log `[study] refused active chat_not_started`), followed by a 200. The study tracker (`components/study-tracker.ts`) sends its first `active` as soon as the page considers the chat started, which can precede the server persisting the first message. The server refuses with `chat_not_started` and the tracker retries on its next tick (`retry` flag, covered by the tracker's own protocol), so no study time is lost. The e2e harness lists status 400 on `/api/study` in `EXPECTED_HTTP_FAILURES` (`tests/e2e/harness.ts`). Remove the entry if the server and client are changed so the first `active` is not sent early.

## Keyboard

On `/chat/new`, pressing Mod+K can focus the sidebar’s **Search items** field instead of the model selector documented in [Keyboard](keyboard.md). The sidebar still registers a direct Mod+K listener alongside the shortcut registry. The keyboard suite opens the selector from its model button, verifies focus on the model search field, and checks that Escape dismisses it. Mod+Shift+F has its own sidebar-search test.
