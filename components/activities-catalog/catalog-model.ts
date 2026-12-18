import { fuzzyScore, type PluginAction, type PluginModeMetadata } from "@/src/core";
import { activitiesPluginActions, entryPointSettings } from "@/components/plugin-chrome";
import type { FrontendPlugin } from "@/components/plugin-manager";
import type { ResolvedGeneralSettings } from "@/components/settings/general-settings";

/** One sidebar button that Activities hosts in place of the sidebar. */
export interface PluginCardData {
	key: string;
	pluginId: string;
	action: PluginAction;
	busy: boolean;
	pluginName: string;
	version?: string;
	author?: string;
	description: string;
}

export const PLUGINS_FILTER = "\u0000plugins";

export type CatalogEntry =
	| { kind: "mode"; mode: PluginModeMetadata; name: string; score: number }
	| { kind: "plugin"; card: PluginCardData; name: string; score: number };

export function buildPluginCards(
	plugins: readonly FrontendPlugin[],
	general: ResolvedGeneralSettings,
): PluginCardData[] {
	return activitiesPluginActions(plugins, entryPointSettings(general)).map(item => {
		const manifest = plugins.find(p => p.info.id === item.pluginId)?.info.manifest;
		return {
			key: item.key,
			pluginId: item.pluginId,
			action: item.action,
			busy: item.busy,
			pluginName: manifest?.name ?? item.pluginId,
			version: manifest?.version,
			author: manifest?.author,
			description: manifest?.description ?? "",
		};
	});
}

export function categoriesOf(modes: readonly PluginModeMetadata[]): string[] {
	const set = new Set<string>();
	for (const mode of modes) {
		if (mode.category && mode.category.trim()) {
			set.add(mode.category.trim());
		}
	}
	return Array.from(set).sort((a, b) => a.localeCompare(b));
}

export interface CatalogFilters {
	query: string;
	category: string;
	difficulty: string;
}

function modeScore(mode: PluginModeMetadata, query: string): number | null {
	if (!query) return 0;
	const fields = [
		mode.name,
		mode.description,
		mode.category,
		mode.pluginId,
		mode.id,
		...(mode.tags ?? []),
		mode.activityType ?? "",
	].filter(Boolean) as string[];
	if (fuzzyScore(query, ...fields) === null) return null;
	return fuzzyScore(query, mode.name, mode.description, mode.category, ...(mode.tags ?? [])) ?? 0;
}

function pluginScore(card: PluginCardData, query: string): number | null {
	if (!query) return 0;
	return fuzzyScore(query, card.action.name, card.pluginName, card.description);
}

export function filterCatalogEntries(
	modes: readonly PluginModeMetadata[],
	cards: readonly PluginCardData[],
	{ query: rawQuery, category, difficulty }: CatalogFilters,
): CatalogEntry[] {
	const query = rawQuery.trim();
	const entries: CatalogEntry[] = [];
	for (const mode of modes) {
		if (category !== "all" && mode.category !== category) continue;
		if (difficulty !== "all" && mode.difficulty !== difficulty) continue;
		const score = modeScore(mode, query);
		if (score !== null) entries.push({ kind: "mode", mode, name: mode.name, score });
	}
	if ((category === "all" || category === PLUGINS_FILTER) && difficulty === "all") {
		for (const card of cards) {
			const score = pluginScore(card, query);
			if (score !== null) entries.push({ kind: "plugin", card, name: card.action.name, score });
		}
	}
	return entries.sort((a, b) => {
		if (query && b.score !== a.score) return b.score - a.score;
		return a.name.localeCompare(b.name);
	});
}

export const categoryLabel = (category: string) => (category === PLUGINS_FILTER ? "Plugins" : category);

export function resultsHeading(searchQuery: string, category: string): string {
	if (searchQuery.trim() !== "") return `Search results for “${searchQuery}”`;
	if (category !== "all") return categoryLabel(category);
	return "Results";
}

export function resultsNoun(count: number, hasPluginCards: boolean): string {
	const singular = count === 1;
	if (hasPluginCards) return singular ? "result" : "results";
	return singular ? "mode" : "modes";
}
