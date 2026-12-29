# Phantom Next.js Runtime (Fork-Isolated)

Zero-Next.js runtime for LearnHarness. Keeps 100% of upstream `app/`, `components/`, `src/`, and `electron/` untouched so upstream merges stay conflict-free.

## Features
- Compiles Tailwind v4 + KaTeX + offline variable fonts (`JetBrains Mono`, `Source Sans 3`) into a single CSS asset.
- Bundles the React 19 SPA with `esbuild` using lightweight `next/navigation`, `next/link`, and `next/dynamic` shims (including real `router.refresh()`, `RouteErrorBoundary`, and styled 404).
- Serves all upstream `app/**/route.ts` Web Standard handlers directly over `node:http` with `AbortSignal` disconnect propagation, `HEAD` support, brotli/gzip compression, and `/study-hub` → `/activities` redirect parity.
- Supports `--watch` incremental dev mode with live reload and `--standalone` self-contained Electron packaging.

## Quick start

```bash
# Build and launch Electron desktop app
node fork/phantom/run.mjs

# Dev watch mode (auto-rebuild + live reload)
node fork/phantom/run.mjs --watch --browser

# Isolated sandbox (temporary LH_DATA_DIR & auth.json)
node fork/phantom/run.mjs --sandbox

# Build self-contained Electron standalone payload
node fork/phantom/build.mjs --standalone
node fork/phantom/run.mjs --standalone --sandbox --browser
```

To build a drop-in standalone payload for `electron-builder`:
```bash
node fork/phantom/build.mjs --standalone .next/standalone
```
