# UI rules

Read [`../DESIGN.md`](../DESIGN.md) before designing or editing files under `components/`, `app/`, or `app/globals.css`.

- **Lint contracts**: every fully rounded text element uses `.lh-pill` (`lh/pill-class`, [`../docs/pill-buttons.md`](../docs/pill-buttons.md)); floating chrome, cards, fields, and scrims use the surface roles in [`../docs/themes.md`](../docs/themes.md#surface-roles) (`lh/surface-roles`); radius, shadow, blur, and motion come from `--lh-*` tokens (`lh/theme-tokens`), never literals.
- **Surface parity**: before editing a shared UI pattern (composer, header, menu, overlay), run `rg` to find every route and entry point that renders it (e.g. `components/home.tsx` and `components/new-session.tsx`) and keep them unified.
- **Delegation**: when delegating UI, visual polish, or motion work to a subagent, use a strong model — never a fast/cheap tier.
- **Verification**: check UI, routing, or layout changes in a real browser on an isolated instance using the `ui-review` skill ([`../docs/agent-ui-testing.md`](../docs/agent-ui-testing.md)). Use scripted `lh-test` scenarios (`streaming`, `error`) to exercise AI flows without real keys. For transitions or animations, inspect mid-flight frames (~30–50% of open and close), not only settled screenshots. Attach evidence (screenshots, a11y report, commands, exit codes) and make no claim about a check you did not run.
- **Proportionate checks**: during active UI iteration with the user, rely on targeted tests and browser verification; run full-suite tests, `npm run test:e2e`, and multi-agent audits once the UI is approved.
