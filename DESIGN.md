---
name: "LearnHarness"
grid: "4px"
typography:
  title: "CMU Serif"
  body: "Source Sans 3"
  mono: "JetBrains Mono"
tokens:
  stylesheet: "app/globals.css"
  prefix: "--lh-"
references:
  themes: "docs/themes.md"
  pills: "docs/pill-buttons.md"
  overlays: "docs/dialog-overlay-contract.md"
  testing: "docs/agent-ui-testing.md"
---

# LearnHarness Design Guide

Single entry point for visual craft, layout parity, and motion across the LearnHarness app. Detailed specifications live in the linked docs; do not duplicate or contradict them.

## Overview

**Quiet Chrome, Rich Content.** The workspace chrome stays neutral, calm, and unobtrusive so all visual richness lives in the pedagogical content (lessons, graphs, diagrams, interactive widgets).

- **One bright element**: each view has one primary visual focus; controls and chrome around it stay quiet.
- **Quiet surfaces**: create hierarchy with subtle hairline borders and surface steps, never loud drop-shadows or decorative glows.
- **No AI tells**: no purple/violet surface gradients, gradient text, glowing neon shadows, floating blobs, pulsing idle indicators, or emoji prefixes in headers and buttons.
- **Crafted copy**: short, active English labels ("Plan topics", "Reset state"), never exclamation marks or marketing copy.

## Colors

Themes own the entire palette (15 presets + custom themes across dark, light, brutalist, and glass styles). See [`docs/themes.md`](docs/themes.md) for the twelve semantic color keys (`background`, `surface`, `border`, `text`, `textMuted`, `accent`, `bold`, `italic`, `code`, `error`, `success`, `warning`).

- Always bind colors through theme tokens / CSS variables. Never hardcode hex or RGB values in components.

## Typography

Themes control the active font families and heading weight ([`docs/themes.md`](docs/themes.md)); the default style pairs:

- **Titles & primary headings**: `font-title` (default `CMU Serif`).
- **UI labels & prose**: default sans (default `Source Sans 3`).
- **Code, counts, IDs, telemetry**: `font-mono` (default `JetBrains Mono`).
- Always use the theme's font roles/classes rather than hardcoding font families. Keep numeric counts and step labels tabular/right-aligned in lists so changing digits do not cause layout shift.

## Layout

- **4px grid**: use multiples of 4 (`gap-2`, `gap-3`, `gap-4`, `gap-6`; `p-3`, `p-4`, `p-6`). Avoid arbitrary one-off pixel values (exception: `.lh-pill` optical padding).
- **Density**: compact strips for toolbars (`h-9`/`h-10`, `gap-2`); generous breathing room for main reading and planning surfaces (`p-6`/`p-8`).
- **Surface parity**: before modifying a shared surface or entry point (composer, top bar, context menu, overlay), search with `rg` for every route that renders the same concept (for example `components/home.tsx` and `components/new-session.tsx`). Keep observable behavior and visual parity consistent across entry points — share the component when presentation matches, or share state/logic with a dedicated view when a surface requires a distinct visual treatment.

## Elevation & Depth

Use the surface roles defined in [`docs/themes.md#surface-roles`](docs/themes.md#surface-roles):

- `.lh-surface-floating` — floating cards, popovers, detached panels
- `.lh-surface-raised` — elevated containers
- `.lh-surface-subtle` — recessed or secondary regions
- `.lh-field` — input fields
- `.lh-scrim` — backdrop blur/dimming over covered content

Never hand-roll translucent fills, custom `backdrop-filter`, or literal shadows (`lh/surface-roles` and `lh/theme-tokens` enforce this).

## Shapes

- Derive all corner radii from `--lh-radius-*` tokens so styles such as `brutalist` or `glass` adapt automatically.
- Every fully rounded element holding text (pill button, chip, badge, pill segmented control) **must** use `.lh-pill` from `app/globals.css` with optical edge compensation. Never hand-pick equal horizontal padding (`docs/pill-buttons.md`, enforced by `lh/pill-class`).

## Components

- **Shared primitives**: use `components/ui/button.tsx` for standard buttons (press feedback, token durations, reduced motion) and Lucide icons (`size-3.5` / `size-4` in controls, `size-5` in headers), inheriting their text role color.
- **Dialogs, popups, and overlays**: follow [`docs/dialog-overlay-contract.md`](docs/dialog-overlay-contract.md) for Escape ownership ("one event, one owner"), initial/return focus, headerless corner `×` controls, background mode (`"dimmed"` with `.lh-scrim` by default, or `"opaque"` where specified by the contract), and scroll geometry. Non-modal full-pane overlays must leave the left sidebar interactive and cover their target pane edge-to-edge.
- **Reference fidelity**: when a task cites an existing screen, component, or plugin in the workspace as a visual or motion reference (for example Shell Desk's full-pane composer, controls, or mic waveform), **open and read those source files first**. Replicate their DOM structure, control treatment, and easing/timing directly instead of approximating from memory.
- **Motion & DOM continuity**:
  - **Tokens**: take durations and easing from `--lh-duration`, `--lh-duration-75`…`--lh-duration-300`, and `--lh-ease` (so `brutalist` goes instant at `0ms`). Name transitioned properties explicitly (`transition-[transform,opacity]`); never use `transition-all`.
  - **Reduced motion**: CSS transitions use `motion-reduce:transition-none` (and `motion-reduce:active:scale-100`). For **WAAPI** animations, check `window.matchMedia("(prefers-reduced-motion: reduce)").matches` in JavaScript and skip or snap motion accordingly, because CSS `motion-reduce:` classes do not stop WAAPI.
  - **One moving element (FLIP / WAAPI)**: for layout transitions (expanding a composer pill, attaching/removing files, docking a panel), preserve DOM identity and animate the same element's geometry. Never swap between two duplicate copies of text or buttons mid-transition, and never pop child controls in abruptly.
  - **Interruptibility**: every transition must retarget cleanly from its live visual rect on rapid toggle or `Escape`. When closing an overlay that has an active scrim or child popup, animate them coherently — never squish a popup into a shrinking trigger.

## Do's and Don'ts

- **Do** read referenced source files before designing when the user names a visual or motion reference.
- **Do** verify animations in a real browser at **mid-transition frames (~30–50% of open and close)** using `getAnimations()` pause/scrub and DOM node identity checks, not only settled states (`docs/agent-ui-testing.md`).
- **Do** use scripted `lh-test` scenarios (`streaming`, `error`) to exercise AI-driven UI flows without real API keys.
- **Don't** force visual reuse of an existing app component (e.g. a pill-styled selector or card wrapper) when its style contradicts the target surface or requested reference — share state/logic if appropriate, but build a dedicated presentation component that fits cleanly.
- **Don't** patch only one entry point when a component appears on multiple routes.
- **Don't** leave idle `animate-pulse` / `animate-spin` indicators, arbitrary spacing literals, or hardcoded colors.
