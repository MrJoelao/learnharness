"use client";

import { usePlugins } from "@/components/plugins";
import type { FrontendPlugin } from "@/components/plugin-manager";
import { Toggle } from "./controls";

/** The enable toggle shared by the installed list rows and the installed plugin detail. */
export function PluginEnableControls({ plugin, disabled = false }: { plugin: FrontendPlugin; disabled?: boolean }) {
	const { manager, snapshot } = usePlugins();
	const { info } = plugin;
	const name = info.manifest?.name ?? info.id;
	const unavailable = disabled || !manager || plugin.busy || snapshot.refreshing;
	const enableBlocked = (info.origin === "community" && snapshot.communityChanging) || (info.restartRequired && !info.enabled) || (!info.manifest && !info.enabled);
	return <Toggle label={`Enable ${name}`} checked={info.enabled} disabled={unavailable || enableBlocked} onChange={enabled => void manager?.setEnabled(info.id, enabled)} />;
}
