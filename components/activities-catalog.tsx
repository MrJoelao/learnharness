"use client";

import { useMemo, useRef, useState, useTransition } from "react";
import { TopBar } from "@/components/top-bar";
import { usePlugins } from "@/components/plugins";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { useGeneralSettings } from "@/components/settings/general-settings";
import { useSafeRouter } from "@/components/use-safe-router";
import type { PluginModeMetadata } from "@/src/core";
import { EmptyState, EntryGrid, ErrorBanner, LaunchErrorBanner, LoadingGrid, NoResults, PullIndicator, ResultsHeader } from "./activities-catalog/catalog-states";
import { buildPluginCards, categoriesOf, filterCatalogEntries, type CatalogEntry } from "./activities-catalog/catalog-model";
import { DifficultyFilter, SearchBar, TopicFilter } from "./activities-catalog/filter-bar";
import { ActivitiesModeCard } from "./activities-catalog/mode-card";
import { ActivitiesPluginCard } from "./activities-catalog/plugin-card";
import { ModeReadmeDialog, PluginReadmeDialog } from "./activities-catalog/readme-dialogs";
import type { ActivePluginState, CatalogManager, ModeRendererRef } from "./activities-catalog/types";
import { useFilterMenus } from "./activities-catalog/use-filter-menus";
import { useLaunchActions } from "./activities-catalog/use-launch-actions";
import { usePullRefresh } from "./activities-catalog/use-pull-refresh";
import { useReadme } from "./activities-catalog/use-readme";
import { getModeKey } from "./activities-catalog/mode-visuals";

export { DefaultModeBanner, DifficultyDots, getModeIcon, getModeKey } from "./activities-catalog/mode-visuals";

const NO_ITEMS: never[] = [];

export interface ActivitiesCatalogProps {
	/** Optional explicit modes list, overriding snapshot.modes when supplied. */
	modes?: PluginModeMetadata[];
	/** Optional list of registered frontend mode renderers. */
	modeRenderers?: readonly ModeRendererRef[];
	/** Optional list of plugins for state checking. */
	plugins?: readonly ActivePluginState[];
	/** Optional plugin manager override (for direct testing or custom host). */
	manager?: CatalogManager | null;
	/** Optional router override (for testing navigation destinations). */
	router?: {
		push: (url: string) => void;
		back?: () => void;
	};
	/** Explicit loading override. */
	isLoading?: boolean;
	/** Explicit error message override. */
	error?: string;
	/** Custom launch handler, overriding default workspace creation when supplied. */
	onLaunch?: (mode: PluginModeMetadata) => Promise<void> | void;
	/** Custom retry/reload handler. */
	onRetry?: () => Promise<void> | void;
}

export function ActivitiesCatalog({
	modes: propModes,
	modeRenderers: propModeRenderers,
	plugins: propPlugins,
	manager: propManager,
	router: propRouter,
	isLoading: propIsLoading,
	error: propError,
	onLaunch: propOnLaunch,
	onRetry: propOnRetry,
}: ActivitiesCatalogProps) {
	const { manager: contextManager, snapshot } = usePlugins();
	const { open: openSettings } = useSettingsDialog();
	const general = useGeneralSettings();
	const safeRouter = useSafeRouter();

	const activeManager = propManager !== undefined ? propManager : contextManager;
	const activeRouter = propRouter ?? safeRouter;

	const [searchQuery, setSearchQuery] = useState("");
	const [selectedCategory, setSelectedCategory] = useState<string>("all");
	const [selectedDifficulty, setSelectedDifficulty] = useState<string>("all");
	const [isSearchFocused, setIsSearchFocused] = useState(false);
	const [retryError, setRetryError] = useState<string | null>(null);
	const [isRetrying, startRetryTransition] = useTransition();
	const menus = useFilterMenus();

	const activeModes = propModes ?? snapshot?.modes ?? NO_ITEMS;
	const activeModesRef = useRef(activeModes);
	activeModesRef.current = activeModes;
	const isLoading = propIsLoading ?? snapshot?.loading ?? false;
	const errorMessage = retryError ?? propError ?? snapshot?.error;

	const activeModeRenderers = propModeRenderers ?? snapshot?.modeRenderers ?? NO_ITEMS;
	const activePlugins = propPlugins ?? snapshot?.plugins ?? NO_ITEMS;

	const categories = useMemo(() => categoriesOf(activeModes), [activeModes]);

	const snapshotPlugins = snapshot?.plugins ?? NO_ITEMS;
	const pluginCards = useMemo(() => buildPluginCards(snapshotPlugins, general), [snapshotPlugins, general]);

	const topicCount = categories.length + (pluginCards.length > 0 ? 1 : 0);
	const hasDifficulties = useMemo(() => activeModes.some(m => !!m.difficulty), [activeModes]);

	const filteredEntries = useMemo(
		() => filterCatalogEntries(activeModes, pluginCards, { query: searchQuery, category: selectedCategory, difficulty: selectedDifficulty }),
		[activeModes, pluginCards, searchQuery, selectedCategory, selectedDifficulty],
	);

	const pull = usePullRefresh({ busy: isRetrying || isLoading, onRefresh: handleRetry });
	const readme = useReadme({ pluginCards, wasPullingRef: pull.wasPullingRef });
	const launch = useLaunchActions({
		modesRef: activeModesRef,
		plugins: activePlugins,
		renderers: activeModeRenderers,
		manager: activeManager,
		router: activeRouter,
		onLaunch: propOnLaunch,
		closePluginReadme: readme.closePluginReadme,
	});

	const readmeView = {
		isLoadingReadme: readme.isLoadingReadme,
		readmeContent: readme.readmeContent,
		isLaunchPillVisible: readme.isLaunchPillVisible,
		onScroll: readme.handleReadmeScroll,
	};

	function handleRetry() {
		launch.clearLaunchError();
		setRetryError(null);
		startRetryTransition(async () => {
			try {
				if (propOnRetry) {
					await propOnRetry();
				} else if (activeManager?.reload) {
					await activeManager.reload();
				}
			} catch (err) {
				setRetryError(err instanceof Error ? err.message : "Failed to refresh activities");
			}
		});
	}

	const clearFilters = () => {
		setSearchQuery("");
		setSelectedCategory("all");
		setSelectedDifficulty("all");
	};

	const hasActiveFilters = searchQuery.trim() !== "" || selectedCategory !== "all" || selectedDifficulty !== "all";
	const hasContent = activeModes.length > 0 || pluginCards.length > 0;
	const showEmpty = !isLoading && !hasContent && !errorMessage;

	const renderEntry = (entry: CatalogEntry, index: number) => {
		const style = { animationDelay: `${Math.min(index * 40, 240)}ms` };
		if (entry.kind === "plugin") {
			return (
				<ActivitiesPluginCard
					key={`plugin:${entry.card.key}`}
					style={style}
					card={entry.card}
					running={launch.runningPluginKeys.has(entry.card.key)}
					handleOpenReadme={readme.handleOpenPluginReadme}
					handleRun={launch.handleRunPluginAction}
				/>
			);
		}
		return (
			<ActivitiesModeCard
				key={getModeKey(entry.mode.pluginId, entry.mode.id)}
				style={style}
				mode={entry.mode}
				activePlugins={activePlugins}
				activeModeRenderers={activeModeRenderers}
				activeManager={activeManager}
				launchingModeKeys={launch.launchingModeKeys}
				handleOpenReadme={readme.handleOpenReadme}
				handleLaunch={launch.handleLaunch}
			/>
		);
	};

	const renderBody = () => {
		if (isLoading) return <LoadingGrid />;
		if (!hasContent) return null;
		if (filteredEntries.length === 0) return <NoResults onReset={clearFilters} />;
		return (
			<div className="space-y-3">
				{hasActiveFilters && (
					<ResultsHeader
						searchQuery={searchQuery}
						category={selectedCategory}
						count={filteredEntries.length}
						hasPluginCards={pluginCards.length > 0}
					/>
				)}
				<EntryGrid>{filteredEntries.map(renderEntry)}</EntryGrid>
			</div>
		);
	};

	return (
		<main data-testid="activities-page" className="relative flex h-dvh flex-col bg-background overflow-hidden">
			<TopBar>
				<div className="relative flex flex-1 items-center justify-between gap-3 min-w-0">
					<h1 data-testid="activities-title" className="font-title text-3xl tracking-tight text-foreground truncate">
						Activities
					</h1>
				</div>
			</TopBar>

			<div
				ref={pull.scrollContainerRef}
				{...pull.handlers}
				className="flex flex-1 flex-col overflow-y-auto overflow-x-hidden px-4 sm:px-6 py-6 pb-48 max-w-6xl w-full mx-auto overscroll-y-contain"
			>
				<PullIndicator
					pullDistance={pull.pullDistance}
					isPulling={pull.isPulling}
					refreshing={isRetrying || pull.isPullRefreshing}
				/>

				{!showEmpty && (
					<p className="mb-4 text-sm text-foreground">Launch an activity to create a workspace where you can continue later.</p>
				)}

				<div className="space-y-6">
					{errorMessage && <ErrorBanner message={errorMessage} onRetry={handleRetry} />}
					{launch.launchError && (
						<LaunchErrorBanner message={launch.launchError.message} onDismiss={launch.clearLaunchError} />
					)}
					{renderBody()}
				</div>
				{showEmpty && <EmptyState onBrowsePlugins={() => openSettings("plugins:available")} />}
			</div>

			{hasContent && (
				<div className="pointer-events-none absolute inset-x-0 bottom-0 pb-5 z-20">
					<div className="pointer-events-auto mx-auto w-full max-w-[46rem] px-4 space-y-2.5">
						{(topicCount > 1 || hasDifficulties) && (
							<div className="flex flex-wrap items-center gap-2 text-xs mb-1">
								{topicCount > 1 && (
									<TopicFilter
										menuRef={menus.topicMenuRef}
										open={menus.isTopicOpen}
										setOpen={menus.setIsTopicOpen}
										onToggle={() => {
											menus.setIsTopicOpen(prev => !prev);
											menus.setIsDiffOpen(false);
										}}
										selected={selectedCategory}
										onSelect={setSelectedCategory}
										categories={categories}
										modes={activeModes}
										pluginCardCount={pluginCards.length}
										topicCount={topicCount}
									/>
								)}
								{hasDifficulties && (
									<DifficultyFilter
										menuRef={menus.diffMenuRef}
										open={menus.isDiffOpen}
										setOpen={menus.setIsDiffOpen}
										onToggle={() => {
											menus.setIsDiffOpen(prev => !prev);
											menus.setIsTopicOpen(false);
										}}
										selected={selectedDifficulty}
										onSelect={setSelectedDifficulty}
										modes={activeModes}
									/>
								)}
							</div>
						)}

						<SearchBar
							inputRef={menus.searchInputRef}
							query={searchQuery}
							onQueryChange={setSearchQuery}
							focused={isSearchFocused}
							onFocusChange={setIsSearchFocused}
						/>
					</div>
				</div>
			)}

			{readme.selectedPluginCard && (
				<PluginReadmeDialog
					card={readme.selectedPluginCard}
					running={launch.runningPluginKeys.has(readme.selectedPluginCard.key)}
					onRun={launch.handleRunPluginAction}
					state={{ ...readmeView, onClose: readme.closePluginReadme }}
				/>
			)}

			{readme.selectedReadmeMode && (
				<ModeReadmeDialog
					mode={readme.selectedReadmeMode}
					activePlugins={activePlugins}
					activeModeRenderers={activeModeRenderers}
					activeManager={activeManager}
					launchingModeKeys={launch.launchingModeKeys}
					onLaunch={launch.handleLaunch}
					state={{ ...readmeView, onClose: readme.closeModeReadme }}
				/>
			)}
		</main>
	);
}
