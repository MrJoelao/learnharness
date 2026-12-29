# Phantom Next.js PoC

Runs LearnHarness (React 19 UI + Tailwind v4 + all 95 upstream `app/api/**/route.ts` handlers) without the Next.js runtime, leaving all upstream files untouched.

## Quick start

```bash
# Make sure dependencies and core plugins are installed/built once:
npm ci
npm run plugins:build-core && npm run plugins:build-authoring

# Launch Electron desktop app against Phantom server (auto-builds on first run):
node fork/phantom/run.mjs

# Or launch with an isolated temporary data directory:
node fork/phantom/run.mjs --sandbox

# Or run in browser only:
node fork/phantom/run.mjs --browser --port 3456

# Force rebuild after editing code:
node fork/phantom/run.mjs --rebuild
```
