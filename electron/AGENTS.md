# Electron rules

Read [`../docs/electron-security.md`](../docs/electron-security.md) before editing files under `electron/` or `electron-builder.yml`.

ESLint lints `electron/**` with security-only rules: no `nodeIntegration: true`, `contextIsolation: false`, `webSecurity: false` or `sandbox: false`. `lh/electron-browser-window` requires every `new BrowserWindow({…})` to pass `webPreferences` inline with `contextIsolation: true`, `sandbox: true` and `nodeIntegration: false`.

A further rule, `lh/electron-open-external`, allows `shell.openExternal` only as a direct call inside the functions listed for each file in its `allow` option in `eslint.config.mjs` (currently `openExternalLink` and `openExternalFromMain` in `electron/main.cjs`). The rule also covers references, aliases of `shell`, `.call`/`.apply`/`.bind`, destructured `openExternal` and `shell` stored in an object literal. Functions in its `mainOnly` option (currently `openExternalFromMain`) are errors, called or passed as a value, inside an inline `ipcMain`/`*Ipc` `.handle`/`.on`/`.once` callback; a justified exception needs a one-line `eslint-disable-next-line` with a reason.

Known limits: `shell` passed as a function argument, runtime-computed keys (`shell[k]`), object literals mutated after creation, and for `mainOnly`, handlers on `webContents.ipc`, on an alias like `const ipc = ipcMain`, or passed by name. Renderer links go through `openExternalLink`. Do not widen that list to get green.
