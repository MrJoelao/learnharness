import type { PluginDashboardCardSize, PluginFrontendContext } from "learnharness-plugin-api";
import { PRESET_LABELS, formatClock, type FocusTimerStore, type TimerPreset } from "./state.ts";

const PLAY_SVG = `<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M4 3.2v9.6a.6.6 0 0 0 .92.51l7.68-4.8a.6.6 0 0 0 0-1.02L4.92 2.69A.6.6 0 0 0 4 3.2Z"/></svg>`;
const PAUSE_SVG = `<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true"><rect x="3.5" y="2.8" width="3.2" height="10.4" rx="1"/><rect x="9.3" y="2.8" width="3.2" height="10.4" rx="1"/></svg>`;
const RESET_SVG = `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 8a4.8 4.8 0 1 0 1.4-3.4L3 6.2"/><path d="M3 2.8v3.4h3.4"/></svg>`;

export function registerFocusTimerDashboardCard(ctx: PluginFrontendContext, store: FocusTimerStore): () => void {
  return ctx.registerDashboardCard({
    id: "timer",
    title: "Focus timer",
    description: "Pomodoro countdown synced with Session Tools.",
    icon: "timer",
    defaultSize: "compact",
    allowedSizes: ["compact", "medium", "wide"],
    mount(container, context) {
      const root = document.createElement("div");
      root.className = "lh-ft-card";
      root.dataset.size = context.size;

      const layout = document.createElement("div");
      layout.className = "lh-ft-layout";

      // Primary clock face
      const face = document.createElement("div");
      face.className = "lh-ft-face";

      const meta = document.createElement("div");
      meta.className = "lh-ft-meta";
      const dot = document.createElement("span");
      dot.className = "lh-ft-dot";
      dot.setAttribute("aria-hidden", "true");
      const statusText = document.createElement("span");
      statusText.className = "lh-ft-status";
      meta.append(dot, statusText);

      const clock = document.createElement("output");
      clock.className = "lh-ft-clock";
      clock.setAttribute("data-testid", "focus-timer-clock");
      clock.setAttribute("aria-live", "off");
      face.append(meta, clock);

      // Right / bottom controls stack
      const side = document.createElement("div");
      side.className = "lh-ft-side";

      const presetsRow = document.createElement("div");
      presetsRow.className = "lh-ft-presets";
      presetsRow.setAttribute("role", "group");
      presetsRow.setAttribute("aria-label", "Timer mode");

      const presetButtons = new Map<TimerPreset, HTMLButtonElement>();
      for (const preset of ["focus", "short", "long"] as const) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "lh-ft-preset";
        button.textContent = PRESET_LABELS[preset].short;
        button.dataset.preset = preset;
        button.onclick = () => store.selectPreset(preset);
        presetButtons.set(preset, button);
        presetsRow.append(button);
      }

      const controls = document.createElement("div");
      controls.className = "lh-ft-controls";

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "lh-ft-primary";
      toggleBtn.setAttribute("data-testid", "focus-timer-toggle");
      toggleBtn.onclick = () => store.toggle();

      const extendBtn = document.createElement("button");
      extendBtn.type = "button";
      extendBtn.className = "lh-ft-secondary";
      extendBtn.textContent = "+5m";
      extendBtn.title = "Add 5 minutes";
      extendBtn.setAttribute("aria-label", "Add 5 minutes");
      extendBtn.onclick = () => store.extend(5 * 60);

      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "lh-ft-icon-btn";
      resetBtn.innerHTML = RESET_SVG;
      resetBtn.title = "Reset timer";
      resetBtn.setAttribute("aria-label", "Reset timer");
      resetBtn.onclick = () => store.reset();

      controls.append(toggleBtn, extendBtn, resetBtn);

      const footer = document.createElement("div");
      footer.className = "lh-ft-footer";
      const cyclesLabel = document.createElement("span");
      cyclesLabel.className = "lh-ft-cycles-label";
      const dots = document.createElement("div");
      dots.className = "lh-ft-dots";
      dots.setAttribute("aria-hidden", "true");
      const dotEls: HTMLSpanElement[] = [];
      for (let i = 0; i < 4; i++) {
        const d = document.createElement("span");
        d.className = "lh-ft-cycle-dot";
        dotEls.push(d);
        dots.append(d);
      }
      footer.append(cyclesLabel, dots);

      side.append(presetsRow, controls, footer);
      layout.append(face, side);
      root.append(layout);
      container.append(root);

      let lastToggleKey = "";

      const render = () => {
        const snap = store.getSnapshot();
        root.dataset.running = String(snap.running);
        root.dataset.preset = snap.preset;
        root.dataset.finished = String(snap.finished);

        clock.value = formatClock(snap.remainingSeconds);
        clock.textContent = formatClock(snap.remainingSeconds);

        if (snap.finished) {
          statusText.textContent = snap.preset === "focus" ? "Focus complete" : "Break complete";
        } else if (snap.running) {
          statusText.textContent = PRESET_LABELS[snap.preset].full;
        } else if (snap.progress > 0) {
          statusText.textContent = `Paused · ${PRESET_LABELS[snap.preset].short}`;
        } else {
          statusText.textContent = PRESET_LABELS[snap.preset].full;
        }

        const toggleLabel = snap.running ? "Pause" : snap.progress > 0 && !snap.finished ? "Resume" : "Start";
        const toggleKey = `${snap.running ? "1" : "0"}:${toggleLabel}`;
        if (toggleKey !== lastToggleKey) {
          lastToggleKey = toggleKey;
          toggleBtn.innerHTML = `${snap.running ? PAUSE_SVG : PLAY_SVG}<span>${toggleLabel}</span>`;
          toggleBtn.setAttribute("aria-label", snap.running ? "Pause timer" : "Start timer");
        }

        for (const [preset, btn] of presetButtons) {
          btn.setAttribute("aria-pressed", String(preset === snap.preset));
        }

        cyclesLabel.textContent = snap.completedToday === 1
          ? "1 focus block today"
          : `${snap.completedToday} focus blocks today`;
        const filledCount = snap.completedToday % 4 === 0 && snap.completedToday > 0 ? 4 : snap.completedToday % 4;
        dotEls.forEach((el, idx) => {
          el.dataset.filled = String(idx < filledCount);
        });
      };

      render();
      const unsubscribe = store.subscribe(render);
      const unsubSize = context.onSizeChange((nextSize: PluginDashboardCardSize) => {
        root.dataset.size = nextSize;
      });

      return () => {
        unsubscribe();
        unsubSize();
      };
    },
  });
}
