import type { PluginFrontendContext } from "learnharness-plugin-api";
import { createFocusTimerStore } from "./state.ts";
import { registerFocusTimerDashboardCard } from "./dashboard-card.ts";
import { registerFocusTimerTopBarItem } from "./top-bar-item.ts";

export function activate(ctx: PluginFrontendContext): () => void {
  const store = createFocusTimerStore();
  const offCard = registerFocusTimerDashboardCard(ctx, store);
  const offTopBar = registerFocusTimerTopBarItem(ctx, store);
  return () => {
    offCard();
    offTopBar();
    store.dispose();
  };
}
