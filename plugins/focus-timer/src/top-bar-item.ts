import type { PluginFrontendContext } from "learnharness-plugin-api";
import { PRESET_LABELS, formatClock, type FocusTimerStore } from "./state.ts";

const PLAY_SM = `<svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" aria-hidden="true"><path d="M4.2 3.2v9.6a.6.6 0 0 0 .92.51l7.48-4.8a.6.6 0 0 0 0-1.02L5.12 2.69a.6.6 0 0 0-.92.51Z"/></svg>`;
const PAUSE_SM = `<svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" aria-hidden="true"><rect x="3.8" y="3" width="3" height="10" rx="1"/><rect x="9.2" y="3" width="3" height="10" rx="1"/></svg>`;
const RESET_SM = `<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 8a4.8 4.8 0 1 0 1.4-3.4L3 6.2"/><path d="M3 2.8v3.4h3.4"/></svg>`;

export function registerFocusTimerTopBarItem(ctx: PluginFrontendContext, store: FocusTimerStore): () => void {
  return ctx.registerTopBarItem({
    id: "timer",
    label: "Focus timer",
    width: 176,
    sessions: ["teaching", "practice"],
    mount(slot) {
      const root = document.createElement("div");
      root.className = "lh-ft-bar";
      root.setAttribute("data-testid", "session-focus-timer");

      // Single-click primary toggle (dot + countdown + play/pause icon)
      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "lh-ft-bar-toggle";
      toggleBtn.setAttribute("data-testid", "session-focus-timer-toggle");
      toggleBtn.onclick = () => store.toggle();

      const dot = document.createElement("span");
      dot.className = "lh-ft-dot";
      dot.setAttribute("aria-hidden", "true");

      const clock = document.createElement("span");
      clock.className = "lh-ft-bar-clock";
      clock.setAttribute("data-testid", "session-focus-timer-clock");

      const playIcon = document.createElement("span");
      playIcon.className = "lh-ft-bar-icon";
      toggleBtn.append(dot, clock, playIcon);

      const modeBtn = document.createElement("button");
      modeBtn.type = "button";
      modeBtn.className = "lh-ft-bar-micro";
      modeBtn.title = "Switch focus / break preset";
      modeBtn.onclick = () => store.cyclePreset();

      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "lh-ft-bar-micro";
      resetBtn.innerHTML = RESET_SM;
      resetBtn.title = "Reset timer";
      resetBtn.setAttribute("aria-label", "Reset timer");
      resetBtn.onclick = () => store.reset();

      root.append(toggleBtn, modeBtn, resetBtn);
      slot.append(root);

      let lastRunning: boolean | null = null;

      const render = () => {
        const snap = store.getSnapshot();
        root.dataset.running = String(snap.running);
        root.dataset.preset = snap.preset;
        clock.textContent = formatClock(snap.remainingSeconds);
        if (snap.running !== lastRunning) {
          lastRunning = snap.running;
          playIcon.innerHTML = snap.running ? PAUSE_SM : PLAY_SM;
        }
        toggleBtn.setAttribute(
          "aria-label",
          `${snap.running ? "Pause" : "Start"} ${PRESET_LABELS[snap.preset].short} timer (${formatClock(snap.remainingSeconds)})`,
        );
        modeBtn.textContent = snap.preset === "focus" ? "25m" : snap.preset === "short" ? "5m" : "15m";
        modeBtn.setAttribute("aria-label", `Mode: ${PRESET_LABELS[snap.preset].full}. Click to switch.`);
      };

      render();
      const unsubscribe = store.subscribe(render);
      return () => {
        unsubscribe();
      };
    },
  });
}
