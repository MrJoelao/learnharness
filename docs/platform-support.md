# Platform support

CI job `qa-platforms` (`.github/workflows/ci.yml`) runs on every pull request and push. The existing `quality` job (`verify --full`, ubuntu) and `windows-scripts` are unchanged. `qa-platforms` replaces the old single `e2e` job.

| OS (runner) | Arch | Browser | CI status |
| --- | --- | --- | --- |
| ubuntu-24.04 | x64 | Chrome for Testing (project cache) or system Chrome | pending CI |
| ubuntu-24.04-arm | arm64 | distro Chromium via `CHROME_PATH` | pending CI |
| macos-15 | arm64 (Apple Silicon) | Chrome for Testing (project cache) | pending CI |
| macos-15-intel | x64 | Chrome for Testing (project cache) | pending CI |

Every leg runs, in order:

1. Setup and doctor: `npm ci`, `npm run plugins:setup`, browser setup, `npm run ui:doctor` (must exit 0).
2. Build and typecheck: `npm run typecheck`, `npm run build` (4 GB heap; macOS ran out of the default).
3. Unit tests: `tests/ui-*.test.ts` and `tests/provider-test-provider.test.ts`.
4. Lifecycle smoke: start a `streaming` instance, fetch `/`, run one chat turn over HTTP, assert non-empty assistant text and no turn error, stop it, assert the scratch is gone and `ui:doctor` reports no lock.
5. UI e2e: `npm run test:e2e` (smoke, flows, a11y, plugin-launcher which covers plugin loading, chat-ai, keyboard and layout; visual no-ops unless `LH_VISUAL=1`). `artifacts/ui/` is uploaded as `ui-artifacts-<label>`.

The Python skill tests run on linux-x64 only.

## Linux arm64 browser

Chrome for Testing publishes no linux-arm64 build, so `npm run ui:browser:setup` cannot work there. That leg installs Chromium with `apt-get install chromium` (falling back to `chromium-browser`) and exports `CHROME_PATH` to whichever of `/usr/bin/chromium`, `/usr/bin/chromium-browser` or `/snap/bin/chromium` exists. On Ubuntu 24.04 the apt package may be a snap shim; if that fails in CI, this is the leg to fix first.

## Local verification

| Platform | Status |
| --- | --- |
| Linux x64 (dev server) | lifecycle smoke block run locally, passes up to `ui:doctor`; that local run had Node 24, so the Node check failed as expected |
| Linux arm64, macOS arm64, macOS x64 | not verified locally: pending CI |
| Windows | out of scope for `qa-platforms` (the QA launcher is Linux and macOS only; `windows-scripts` covers the verify tooling) |

## Requirements and limits

- Node >=26 (`engines`); CI pins `"26"`.
- `curl` and `jq` are used by the lifecycle smoke; both ship on GitHub runners.
- Each e2e file boots its own `next dev`: expect about 6 minutes on Linux, more on macOS. Job timeout is 45 minutes.
- Slow runners scale every e2e timeout (waits, settle, navigation, test timeouts) through `LH_E2E_TIMEOUT_SCALE`, set per matrix leg in `ci.yml` (`e2e_scale`): 3 on macos-x64, 2 on macos-arm64, 1 on Linux.
- One QA instance per checkout (the lock): the smoke stops its instance before e2e starts.
