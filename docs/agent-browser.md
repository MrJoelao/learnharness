# Project-controlled agent-browser

`npm run ui:browser -- <agent-browser args>` runs the pinned `agent-browser` (`node_modules/.bin`, never a global one) against the running QA instance of this checkout. Implementation: `scripts/ui/agent-browser.mjs`; Chrome resolution: `scripts/ui/chrome.mjs`.

```
node scripts/ui/cli.mjs start --json
npm run ui:browser -- open http://localhost:<port>/
npm run ui:browser -- snapshot -i
npm run ui:browser -- set viewport 390 844
npm run ui:browser -- screenshot artifacts/ui/home.png
npm run ui:browser -- close
node scripts/ui/cli.mjs stop <scratch>
```

## This is a guard, not a sandbox

The wrapper stops accidental navigation and accidental reuse of your own browser state. It does not confine the browser:

- Only `open`, `goto` and `navigate` are checked. Each target must be loopback and the QA instance's port (`assertAllowedTarget`; a bare `localhost:3105` is refused, write `http://`).
- Page JavaScript (`eval`, a clicked link, a redirect, subresource fetches) can still reach any host the machine can.
- `screenshot <path>` may only write under `artifacts/ui/` or the instance scratch.

## What the wrapper fixes

| Concern | How |
| --- | --- |
| Binary | `node_modules/.bin/agent-browser`, version shown by `ui:doctor` |
| User config | `--config .cache/ui-browser/agent-browser.json` (`{"autoConnect": false}`). An explicit config replaces `~/.agent-browser/config.json` and `./agent-browser.json` discovery. Every `AGENT_BROWSER_*` variable of the caller is dropped |
| Personal Chrome | No `--cdp`, `--auto-connect`, `--provider`, `--profile` from the caller (flag allowlist). The wrapper passes its own `--profile <scratch>/agent-browser-profile` |
| Session | `--session lh-<scratch name>`: one session and one profile per QA instance, so parallel worktrees never share one |
| Instance | Needs a live lock (`isLockOwnerAlive`, state `ready`); otherwise it refuses |
| Commands | Allowlist (`checkBrowserArgs`): no auth, connect, network, storage, upload, record, batch, plugin, tab, state |
| Chrome | `CHROME_PATH`, then a system install, then the project cache `.cache/ui-browser` (gitignored). `ui:doctor` prints path and source |
| `--no-sandbox` | Added on Linux only when Chrome cannot create a user-namespace sandbox: running as root, or `apparmor_restrict_unprivileged_userns=1`, `unprivileged_userns_clone=0`, `max_user_namespaces=0` (`needsNoSandbox`). Never on macOS |

`set viewport <width> <height>` changes the current browser viewport (for example, `390 844` or `1440 900`). Other `set` options are refused.

## Setup

`npm run ui:browser:setup` does nothing when Chrome is found. Otherwise it downloads Chrome for Testing (stable) into `.cache/ui-browser` with `@puppeteer/browsers`. No shell export is needed afterwards. Linux and macOS (Apple Silicon and Intel) only.

## Stopping

`closeAgentBrowserSession(scratch)` closes the session of an instance and ignores every failure. The instance stop path should call it before it removes the scratch.

## API (`scripts/ui/agent-browser.mjs`)

`checkBrowserArgs`, `isAllowedScreenshotPath`, `sessionName`, `profileDir`, `ensureConfig`, `cleanAgentEnv`, `buildAgentEnv`, `buildArgv`, `requireLiveInstance`, `agentBrowserVersion`, `runAgentBrowser`, `closeAgentBrowserSession`. From `chrome.mjs`: `resolveChrome`, `needsNoSandbox`, `projectBrowserCache`, `findInCache`.
