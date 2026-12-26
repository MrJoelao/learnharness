<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# No guessing (product & design decisions)

All product, UX, and public API design authority belongs to the human. **Never guess a user-facing design decision.** If naming, UX behavior, defaults, scope boundaries, or prompt wording are ambiguous and materially change what the user gets, STOP and ask with the ask-user-question tool before proceeding. Ask early, ask specific, one question per call.

For **reversible internal implementation choices** (helper structure, local refactors, test organization, standard commands) where the goal is already clear, make the reasonable choice and proceed autonomously rather than stalling on approval.

**Delegated workers** (subagents started by another agent with a brief) have no human to ask: the brief is the approved plan. Edit code as the brief says. Skip a target you are unsure about and list it in your report instead of stopping. Report `blocked` only for an environment error (a failing command, a missing tool) after you have tried to fix it, and include its output. Skipping every target is not a result.

# Scoped guides

Nested `AGENTS.md` files are not loaded uniformly across harnesses (Codex, Antigravity, Claude Code) or delegated subagents. **Read the scoped guide explicitly** before implementing or reviewing changes in that area:

- **UI, styling, tokens, layout, routing (`components/`, `app/`, `app/globals.css`, UI plugins)**: read [`components/AGENTS.md`](components/AGENTS.md) and [`DESIGN.md`](DESIGN.md), and use the `ui-review` skill ([`docs/agent-ui-testing.md`](docs/agent-ui-testing.md)).
- **Electron (`electron/`, `electron-builder.yml`)**: read [`electron/AGENTS.md`](electron/AGENTS.md) and [`docs/electron-security.md`](docs/electron-security.md).
- **Verify internals, hooks, test runner guards, ratchet**: [`docs/agent-tooling.md`](docs/agent-tooling.md).

# Subagent delegation

- Use a **strong model** for UI, visual polish, motion/animation, and architectural decisions. Reserve fast/cheap models for mechanical refactors, boilerplate, and focused test writing.
- Delegated subagents may start without project instruction files: include exact guide paths (`DESIGN.md`, `components/AGENTS.md`, etc.), source reference files, and required evidence in the brief.
- During active UI iteration with the user, keep checks proportionate (targeted area tests + browser check); reserve `verify --full`, `test:e2e`, `a11y`/`visual` suites, and multi-agent audits for final sign-off. Note that the Stop hook still runs `npm run verify -- --failures-only` automatically whenever code files changed ([`docs/agent-tooling.md`](docs/agent-tooling.md#automatic-checks)).

# Verify your work

`npm run verify` is the definition of done before reporting a task finished (runs `typecheck`, `lint`, `generated`, `ratchet`, `plugins`, and `tests` via `test:changed`). Tiered local checks mirror CI ([`docs/ci.md`](docs/ci.md)): `npm run qa:fast` before every push, `npm run qa:verify` before marking a PR ready, `npm run qa:deep` for high-risk changes.

- Run single test files with `node scripts/run-tests.mjs tests/<name>.test.ts` (never raw `tsx --test`, which bypasses the memory cap and DOM-safe asserts).
- Full `npm test` takes ~4–5 minutes. Prefer the area script during development:

| Area | Script |
| --- | --- |
| Settings, models, file access | `npm run test:settings` |
| Chat, side chat | `npm run test:chat` |
| Workspaces, Activities | `npm run test:workspaces` |
| Directory, sources | `npm run test:directory` |
| Plugins | `npm run test:plugins` |
| Sidebar, archive | `npm run test:sidebar` |
| SVG | `npm run test:svg` |
| Providers, subscriptions | `npm run test:providers` |
| Graph, topics, chains, layout | `npm run test:graph` |

- `npm run test:e2e` is not part of `verify`; run it separately after UI, routing, or layout changes (stop any running dev server in the same checkout first).
- See [`docs/agent-tooling.md`](docs/agent-tooling.md) for `verify` flags/locks, test runner guards, automatic hooks (`npm run hooks:doctor`), and ratchet/plugin checks.

# Hard rules

- **Generated files**: `docs/plugin-api/` is generated. Never edit it by hand; run `npm run generate:plugin-api` and commit the result.
- **Lint baseline & ratchet**: Never add entries to `eslint-suppressions.json`, never run `eslint --suppress-all`/`--suppress-rule`, and never add `eslint-disable` comments to bypass `lh/*` or `react-hooks/*` without user approval. After fixing a frozen violation, run `npm run lint:prune-suppressions` and commit the smaller file.
- **Never suppress, disable, or skip to get green**: Fix the cause. Platform-specific tests return early (`if (IS_WINDOWS) return;`) instead of using `skip`, because `check:ratchet` fails on new skips, `any`, `@ts-expect-error`, or `@ts-ignore`.
- **Tests & fixtures**: Never hand-edit golden fixtures to make a test pass ([`tests/fixtures/golden-data/README.md`](tests/fixtures/golden-data/README.md)). Never delete or skip a failing test; ask the user.

# Code map

When the symbol and likely scope are known, start with one targeted `rg -n -w` search. Use `rg -l` first only for broad searches. Stop when the hits answer the question. Otherwise read the smallest relevant range or broaden the scope before claiming no or all references. Prefer TypeScript Find References for symbol moves or renames when available. If shell `rg` is unavailable, run `npm run --silent rg -- ...` from the repository root with repository-relative paths after `npm ci`.

Boundaries: [`docs/architecture.md`](docs/architecture.md). Setup and workflow: [`docs/development.md`](docs/development.md). Lint enforces the layers:

- `components/` imports only the `@/src/core` barrel.
- `app/` imports only the `@/src/core` and `@/src/server` barrels.
- `src/core/` is pure: no imports from `src/agent`, `src/server` or `src/store`.
- `src/agent/` never imports `src/server` or `src/store`; its dependencies arrive through factories.
