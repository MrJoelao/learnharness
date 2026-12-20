"use client";

import type { RefObject } from "react";
import { AnchoredPopover } from "@/components/anchored-popover";
import { usePlugins } from "@/components/plugins";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import type { WorkspaceAvailability, WorkspaceDirectoryEntry } from "@/src/core";

type Unavailable = Exclude<WorkspaceAvailability, "available">;

const NOTICE: Record<Unavailable, { text: (plugin: string) => string; action: string; section: (pluginId: string) => string }> = {
	"plugin-disabled": { text: (plugin) => `Enable ${plugin} to open this workspace.`, action: "Open plugin settings", section: (id) => `plugin:${id}` },
	"plugin-missing": { text: (plugin) => `${plugin} is not installed. Install it to open this workspace.`, action: "Browse plugins", section: () => "plugins:available" },
	"mode-missing": { text: (plugin) => `${plugin} no longer provides this activity.`, action: "Open plugin settings", section: (id) => `plugin:${id}` },
};

/** Why a workspace cannot open, anchored to its sidebar row, with the one action that fixes it. */
export function WorkspaceUnavailablePopover({ workspace, availability, anchorRef, onClose }: {
	workspace: WorkspaceDirectoryEntry;
	availability: Unavailable;
	anchorRef: RefObject<HTMLElement | null>;
	onClose: (restoreFocus: boolean) => void;
}) {
	const { snapshot } = usePlugins();
	const { open: openSettings } = useSettingsDialog();
	const notice = NOTICE[availability];
	const pluginName = snapshot.plugins.find((plugin) => plugin.info.id === workspace.pluginId)?.info.manifest?.name ?? workspace.pluginId;
	return (
		<AnchoredPopover anchorRef={anchorRef} followAnchor gap={4} align="left" title="Workspace unavailable" testid="workspace-unavailable-popover"
			onClose={() => { onClose(true); return "closed"; }}
			className="w-64 rounded-xl border lh-surface-raised p-3 text-xs">
			<h3 className="text-sm font-medium text-foreground">Workspace unavailable</h3>
			<p className="mt-1 text-muted-foreground">{notice.text(pluginName)}</p>
			<button
				type="button"
				data-testid="workspace-unavailable-action"
				className="lh-pill mt-3 flex [--pill:1.75rem] items-center border border-border text-xs font-medium text-foreground transition-colors hover:bg-accent"
				onClick={() => { onClose(false); openSettings(notice.section(workspace.pluginId)); }}
			>
				{notice.action}
			</button>
		</AnchoredPopover>
	);
}
