import { copyText } from "./clipboard";
import { swapIcon } from "./icon-swap";

const ICON_SEND =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';
const ICON_STOP =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
const ICON_COPY =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';
const ICON_CHECK =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

export function syncActionButton(actionButton: HTMLButtonElement, busy: boolean) {
  const label = busy ? "Cancel reply" : "Send message";
  if (actionButton.dataset.mode !== (busy ? "stop" : "send")) {
    const firstRender = actionButton.dataset.mode === undefined;
    actionButton.dataset.mode = busy ? "stop" : "send";
    swapIcon(actionButton, busy ? ICON_STOP : ICON_SEND, !firstRender);
  }
  actionButton.title = label;
  actionButton.setAttribute("aria-label", label);
}

export function mountCopyAction(getText: () => string, target: "reply" | "message", signal: AbortSignal) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = target === "reply" ? "slp-assistant-copy lh-no-drag" : "lh-no-drag";
  let feedbackTimer: ReturnType<typeof setTimeout> | undefined;

  function setCopyLabel(copied: boolean, failed = false): void {
    const label = failed ? "Copy failed" : copied ? (target === "reply" ? "Reply copied" : "Message copied") : `Copy ${target}`;
    button.title = label;
    button.setAttribute("aria-label", label);
    const swapped = button.classList.contains("is-copied") !== copied;
    swapIcon(button, copied ? ICON_CHECK : ICON_COPY, swapped);
    button.classList.toggle("is-copied", copied);
  }

  setCopyLabel(false);
  button.addEventListener("click", async () => {
    const text = getText();
    if (!text) return;
    const copied = await copyText(text);
    if (signal.aborted) return;
    setCopyLabel(copied, !copied);
    clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => setCopyLabel(false), 1500);
  }, { signal });
  signal.addEventListener("abort", () => clearTimeout(feedbackTimer), { once: true });
  return button;
}
