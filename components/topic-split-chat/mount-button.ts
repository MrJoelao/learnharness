import { buttonVariants } from "@/components/ui/button";

export function mountButton(
  host: HTMLElement,
  { label, variant = "default", size, onClick }: { label: string; variant?: "default" | "ghost"; size: "xs"; onClick: () => void },
  { signal }: { signal: AbortSignal },
) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.className = buttonVariants({ variant, size });
  button.addEventListener("click", onClick, { signal });
  host.append(button);
  return {
    update({ disabled }: { disabled: boolean }) { button.disabled = disabled; },
    dispose() { button.remove(); },
  };
}
