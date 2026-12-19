import { useState } from "react";
import { ensurePluginPage } from "@/components/plugin-pages-client";
import { SIDEBAR_CONTEXT } from "@/components/plugin-chrome";
import type { PluginModeMetadata } from "@/src/core";
import type { PluginCardData } from "./catalog-model";
import { launchBlockMessage } from "./mode-status";
import { getModeKey } from "./mode-visuals";
import type { ActivePluginState, CatalogManager, ModeRendererRef } from "./types";

export interface LaunchError {
	modeKey: string;
	message: string;
}

interface LaunchContext {
	modesRef: { current: readonly PluginModeMetadata[] };
	plugins: readonly ActivePluginState[];
	renderers: readonly ModeRendererRef[];
	manager: CatalogManager | null | undefined;
	router: { push: (url: string) => void };
	onLaunch?: (mode: PluginModeMetadata) => Promise<void> | void;
	closePluginReadme: () => void;
}

const withKey = (prev: Set<string>, key: string) => new Set(prev).add(key);

function withoutKey(prev: Set<string>, key: string) {
	if (!prev.has(key)) return prev;
	const next = new Set(prev);
	next.delete(key);
	return next;
}

async function createWorkspaceViaApi(mode: PluginModeMetadata): Promise<string> {
	const res = await fetch("/api/workspaces", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ pluginId: mode.pluginId, modeId: mode.id }),
	});
	if (!res.ok) {
		const data = await res.json().catch(() => ({}));
		throw new Error(data.error || `Failed to create workspace (${res.status})`);
	}
	const data = await res.json();
	return data.workspace.id;
}

export function useLaunchActions({ modesRef, plugins, renderers, manager, router, onLaunch, closePluginReadme }: LaunchContext) {
	const [launchingModeKeys, setLaunchingModeKeys] = useState<Set<string>>(() => new Set());
	const [launchError, setLaunchError] = useState<LaunchError | null>(null);
	const [runningPluginKeys, setRunningPluginKeys] = useState<Set<string>>(() => new Set());

	const performLaunch = async (mode: PluginModeMetadata) => {
		if (onLaunch) {
			await onLaunch(mode);
			return;
		}
		const workspaceId = manager
			? (await manager.createWorkspace(mode.pluginId, mode.id)).id
			: await createWorkspaceViaApi(mode);
		router.push(`/workspaces/${encodeURIComponent(workspaceId)}`);
	};

	const handleLaunch = async (mode: PluginModeMetadata) => {
		const modeKey = getModeKey(mode.pluginId, mode.id);
		const blocked = launchBlockMessage(mode, { modes: modesRef.current, plugins, renderers, manager });
		if (blocked) {
			setLaunchError({ modeKey, message: blocked });
			return;
		}

		setLaunchError(null);
		setLaunchingModeKeys(prev => withKey(prev, modeKey));

		try {
			await performLaunch(mode);
		} catch (err) {
			setLaunchError({
				modeKey,
				message: err instanceof Error ? err.message : "Failed to launch workspace",
			});
		} finally {
			setLaunchingModeKeys(prev => withoutKey(prev, modeKey));
		}
	};

	const handleRunPluginAction = async (card: PluginCardData) => {
		closePluginReadme();
		if (!manager?.runAction) {
			setLaunchError({ modeKey: card.key, message: `Plugin "${card.pluginId}" is not available in the browser.` });
			return;
		}
		setLaunchError(null);
		setRunningPluginKeys(prev => withKey(prev, card.key));
		let ensureChain: Promise<void> = Promise.resolve();
		try {
			await manager.runAction(card.pluginId, card.action, SIDEBAR_CONTEXT, {
				onOpenView: viewId => { ensureChain = ensureChain.then(() => ensurePluginPage(card.pluginId, viewId, card.pluginName)); },
			});
		} catch (err) {
			setLaunchError({
				modeKey: card.key,
				message: err instanceof Error ? err.message : `Failed to open ${card.action.name}`,
			});
		} finally {
			setRunningPluginKeys(prev => withoutKey(prev, card.key));
		}
	};

	return {
		launchingModeKeys,
		runningPluginKeys,
		launchError,
		clearLaunchError: () => setLaunchError(null),
		handleLaunch,
		handleRunPluginAction,
	};
}
