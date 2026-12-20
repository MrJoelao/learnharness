import type { PluginModeMetadata } from "@/src/core";
import type { ActivePluginState, ModeRendererRef, RendererLookup } from "./types";

export function modeHasRenderer(
	mode: Pick<PluginModeMetadata, "pluginId" | "id">,
	renderers: readonly ModeRendererRef[],
	manager: RendererLookup | null | undefined,
): boolean {
	return renderers.some(r => r.pluginId === mode.pluginId && r.modeId === mode.id)
		|| (manager?.getModeRenderer?.(mode.pluginId, mode.id) !== undefined);
}

export function isPluginDisabled(plugin: ActivePluginState | undefined): boolean {
	return plugin ? (!plugin.info.enabled || plugin.phase === "disabled") : false;
}

export function isPluginErrored(plugin: ActivePluginState | undefined): boolean {
	return plugin ? plugin.phase === "error" : false;
}

export interface StatusNotice {
	text: string;
	testId: string;
	title?: string;
}

export function modeStatusNotice(
	plugin: ActivePluginState | undefined,
	hasRenderer: boolean,
): StatusNotice | null {
	if (isPluginDisabled(plugin)) {
		return { text: "Plugin Disabled", testId: "mode-plugin-disabled", title: "The plugin providing this mode is disabled" };
	}
	if (isPluginErrored(plugin)) {
		return { text: "This activity could not load.", testId: "mode-plugin-error" };
	}
	if (!hasRenderer) {
		return { text: "Renderer Unavailable", testId: "mode-renderer-unavailable", title: "Frontend renderer is not registered in the browser" };
	}
	return null;
}

/** The first line of a plugin's activation error: the plain-text diagnostic behind "Details". */
export function pluginErrorDetail(plugin: ActivePluginState | undefined): string | null {
	const line = plugin?.error?.split("\n")[0]?.trim();
	return line || null;
}

const ABSOLUTE_IMAGE = /^(https?:\/\/|data:)/;

export function resolveModeImageUrl(mode: PluginModeMetadata, plugin: ActivePluginState | undefined): string | null {
	const rawImage = mode.image || plugin?.info?.manifest?.image;
	if (!rawImage) return null;
	if (ABSOLUTE_IMAGE.test(rawImage) || rawImage.startsWith("/")) return rawImage;
	const assetPath = rawImage.replace(/^\/+/, "");
	const base = `/api/plugins/${encodeURIComponent(mode.pluginId)}`;
	return assetPath.startsWith("assets/") ? `${base}/${assetPath}` : `${base}/assets/${assetPath}`;
}

/** The reason a mode cannot be launched right now, or null when it can. */
export function launchBlockMessage(
	mode: PluginModeMetadata,
	ctx: {
		modes: readonly PluginModeMetadata[];
		plugins: readonly ActivePluginState[];
		renderers: readonly ModeRendererRef[];
		manager: RendererLookup | null | undefined;
	},
): string | null {
	if (!ctx.modes.some(m => m.pluginId === mode.pluginId && m.id === mode.id)) {
		return `Mode "${mode.name}" is no longer available.`;
	}
	const owningPlugin = ctx.plugins.find(p => p.info.id === mode.pluginId);
	if (isPluginDisabled(owningPlugin)) {
		return `Plugin "${mode.pluginId}" is disabled. Enable the plugin in Settings to launch this mode.`;
	}
	if (isPluginErrored(owningPlugin)) {
		return `Plugin "${mode.pluginId}" encountered an error: ${owningPlugin?.error || "Initialization failed"}.`;
	}
	if (!modeHasRenderer(mode, ctx.renderers, ctx.manager)) {
		return `Interactive renderer for "${mode.name}" is not registered in the browser.`;
	}
	return null;
}
