import type { PluginManifest, PluginAction, PluginActionContext, WorkspaceRecord } from "@/src/core";
import type { PluginActionLaunch } from "@/components/plugin-manager";

export interface ActivePluginState {
	info: { id: string; enabled: boolean; manifest?: PluginManifest };
	phase: string;
	error?: string;
}

export interface ModeRendererRef {
	pluginId: string;
	modeId: string;
}

export interface RendererLookup {
	getModeRenderer?(pluginId: string, modeId: string): unknown;
}

export interface CatalogManager extends RendererLookup {
	createWorkspace(pluginId: string, modeId: string, title?: string): Promise<WorkspaceRecord>;
	runAction?(id: string, action: PluginAction, context: PluginActionContext, launch?: PluginActionLaunch): Promise<void>;
	setEnabled?(id: string, enabled: boolean): Promise<void>;
	reload?(): Promise<void>;
	refresh?(): Promise<void>;
}
