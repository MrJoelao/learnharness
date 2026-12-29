/**
 * Replace a button's glyph with a one-shot blur/fade. The class is dropped when the
 * animation ends so re-showing or moving the button cannot replay it.
 */
export function swapIcon(button: HTMLElement, svg: string, animate = true): void {
  button.innerHTML = svg;
  const icon = button.firstElementChild;
  // A hidden button never fires animationend, so it must not receive the class at all.
  if (!animate || !icon || !button.getClientRects?.().length) return;
  const done = (): void => icon.classList.remove("slp-icon-swap");
  icon.addEventListener("animationend", done, { once: true });
  icon.addEventListener("animationcancel", done, { once: true });
  icon.classList.add("slp-icon-swap");
}
