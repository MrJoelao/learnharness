# Visual regression (optional)

Screenshot comparison for a small set of surfaces. It is opt-in: `npm run test:e2e` globs `tests/e2e/visual.e2e.ts` but the file returns early unless `LH_VISUAL=1`. It is not part of `verify`.

## Run

```
npm run test:ui:visual          # compare against the baselines of this platform
npm run test:ui:visual:update   # record or overwrite baselines (refuses when CI is set)
```

The suite starts the `demo` scenario, then captures 4 surfaces (home/new chat, chat with demo messages, activities, settings dialog) x 2 themes (`catppuccin-latte` light, `default` dark) x 2 viewports (desktop 1440x900, compact 1024x700). The mobile viewport (390x844) is not captured: the app has no responsive mobile layout. The first run on a cold checkout compiles every route and takes several minutes.

Each run writes `artifacts/ui/visual/<run-id>/<surface>--<theme>--<W>x<H>/{actual.png,diff.png}` (`diff.png` only on a mismatch) and one `evidence.json` of kind `visual` (`visual.results[]` has status, diffRatio and relative paths).

## Platform policy

Baselines live in `tests/e2e/visual-baselines/<platform>-<arch>/<surface>--<theme>--<W>x<H>.png` (for example `linux-x64`). Fonts and anti-aliasing differ per OS and CPU, so a baseline is only compared on its own platform. A missing baseline for the current platform is reported (`missing-baseline`, listed in the log and evidence) and does not fail the run, so a new CI leg stays green until someone records baselines there. Set `LH_VISUAL_STRICT=1` to make a missing baseline fail.

To add a platform: run `npm run test:ui:visual:update` on it and commit the new directory. Keep the PNG total small (linux-x64: 16 PNGs).

## Determinism

`prepareStablePage(page)` (before `goto`) sets the timezone to UTC, `prefers-reduced-motion: reduce` and freezes `Date` at 2026-01-01T00:00:00Z, the instant the demo data is seeded at, so relative times read "just now". Timers are untouched.

`captureStable(page, { fullPage?, mask?, hide? })` injects CSS that disables animations, transitions and the caret, waits for `document.fonts.ready` and network idle (the `/api/events` stream is allowed), then screenshots. `hide` selectors become `visibility:hidden` (the suite hides the Next dev overlay `nextjs-portal`). `mask` selectors are covered by solid magenta boxes (the suite masks `time` and `[data-visual-mask]`; add that attribute to any dynamic region).

## Thresholds

`compareToBaseline` uses pixelmatch with a per-pixel `threshold` (default 0.1, 0 to 1, higher is more tolerant) and fails when the fraction of differing pixels exceeds `maxDiffRatio` (default 0.001, so about 1300 pixels at 1440x900). A size change is always a mismatch. Both are options of the call.

## CI

CI does not run the visual comparison today; it is opt-in. To add it, create an optional job that sets `LH_VISUAL=1` and runs `npm run test:ui:visual` on the platform whose baselines are committed (linux-x64). Other platforms report `missing-baseline` and stay green. Never run the update script in CI. Upload `artifacts/ui/visual/` on failure to see `actual.png` and `diff.png`.

## Sharing with the plugin repo

`captureStable`, `prepareStablePage`, `compareToBaseline`, `visualFailed`, `visualEvidence`, `platformKey` and `baselineStem` are exported from `scripts/ui/qa-kit.mjs` (additive, no version bump; see [`qa-kit.md`](qa-kit.md)). The consumer owns its baseline directory and passes it as `baselineDir`.
