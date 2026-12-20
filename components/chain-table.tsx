"use client";

/**
 * THE CHAIN TABLE (chains overlay; owner refinements round 2, 2026-09-29):
 * every reasoning chain of the graph in one FULL-BLEED surface — the blur
 * + translucent background IS the surface, no inner card. The top bar is
 * THE shared TopBar (standardization ruling: one element, every surface —
 * h-15, lh-drag with carve-outs, select-none, sidebar reopen, traffic-
 * light gutter; born from this overlay's hand-rolled bar breaking every
 * rule at once). The overlay (z-40) covers home's floating header while
 * open, so the TopBar's own SidebarToggle is the reopen path.
 *
 * HIERARCHY (three levels, one click each): CLUSTER (the birth session —
 * a chat or a notes file; a chain lives where its CONCLUSION was born,
 * owner ruling) → REASONING CHAIN → PROPOSITION STATEMENTS. Expanding a
 * chain reveals its members' statement text directly — names live in the
 * chain line, never twice; a singleton reveals its one statement in one
 * click. Everything starts collapsed. PROMINENT indentation carries the
 * structure (owner ruling: chains deep under folders, statements deeper)
 * — the ONLY lines are the horizontal separators between cluster groups
 * (vertical column hairlines removed with them, owner ruling: "anything
 * else is better without them").
 *
 * THE CHAIN LINE: every proposition name is a faint-outlined CHIP
 * with the LOGIC as the connectives (owner rulings, 2026-09-30):
 * premises join with the LaTeX LAND (∧) and the conclusion separates
 * by the LaTeX IMPLICATION (⟹) — `A ∧ B ⟹ C`, never the misleading
 * `A → B → C`. The glyphs are REAL KaTeX renders (components/
 * latex-glyph.tsx — the app's math engine, never SVGs), PROMINENT in
 * the theme foreground (white), not dim gray. A lonely chip (no
 * premises) carries no glyph — it reads as a standalone proposition;
 * "(no premises)" survives only as the row's aria-label.
 *
 * SORTING: all three columns sortable (owner ruling — "consistency is
 * key"): Name (A→Z), Props (largest-first), Created (newest-first);
 * click toggles asc/desc; a SMALL chevron marks the active header. Sort
 * orders cluster rows AND chains within.
 *
 * SELECTION never shifts layout (owner ruling): a floating bottom bar —
 * the Google-Photos pattern — appears only when something is selected,
 * showing the agents' ACTUAL input (chainsForSelection over the flat
 * node-id selection: a premise without its conclusion counts as the
 * singleton it becomes) + Clear. DELETE (owner,
 * 2026-09-29 night: "this is really the view deletion should be done
 * in") rides the same bar FENCED at the right end — divider + the
 * destructive red pair — and opens the SAME full-death confirm dialog
 * the canvas uses (multi-selections list their names + the unioned
 * impact); this ends the overlay's read-only stance: it is the graph's
 * MANAGEMENT surface now. The fuzzy
 * search (names, aliases, statements) filters chains grouped +
 * auto-expanded under their clusters (non-matching clusters hide; the
 * collapsed view returns on clear).
 *
 * Read-only toward the graph.
 */

import { useContext, useMemo, useRef, useState } from "react";
import { chainsForSelection, folderEntryCheck } from "@/src/core";
import type { GraphChain, GraphNode, GraphSnapshot, SourceDirectory, TopicOrganization } from "@/src/core";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { EditableSourceName, SourceFolderTree, type OrganizationChange } from "./source-folder-tree";
import { useChainNavigation } from "./chain-navigation";
import { useServerEvent, useServerResync } from "./server-events";
import { InteractionLayerOwner } from "./interaction-layers";
import { PageSurfaceFrame, usePageSurfaceLayer } from "./page-surface-frame";
import { DeleteSourceDialog } from "@/components/delete-source-dialog";
import { ChainItem } from "./chain-table/chain-item";
import { SourceBranch, TopicBranch } from "./chain-table/group-branches";
import { ChainSortHeader, NewTopicRow, TopicsEmptyState } from "./chain-table/list-chrome";
import { SelectionBar } from "./chain-table/selection-bar";
import { ChainTableTopBar } from "./chain-table/top-bar";
import { useSearchFolds } from "./chain-table/use-search-folds";
import { useSourceData, useTopicData } from "./chain-table/use-chain-data";
import { useNodeSelection } from "./chain-table/use-node-selection";
import { useEntrySelection } from "./chain-table/use-entry-selection";
import { useOverlayTopics } from "./chain-table/use-overlay-topics";
import { useSourceDirectory, type SourceDeletion } from "./chain-table/use-source-directory";
import { useTopicActions } from "./chain-table/use-topic-actions";
import type { Chain } from "./chain-table/model";

/** The sortable columns (owner ruling: all three — consistency). */
export type ChainSortCol = "name" | "props" | "created";
export interface ChainSort {
	col: ChainSortCol;
	/** 1 = ascending (A→Z, oldest-first, smallest-first), -1 = descending. */
	dir: 1 | -1;
}

interface ChainTableBodyProps {
	initialCreatingTopic?: boolean;
	topicOrg?: TopicOrganization | null;
	initialGroupBy?: "sources" | "topics";
	sourceInventoryPending?: boolean;
	pickerChrome?: boolean;
	keyboardActive?: boolean;
	directory?: SourceDirectory;
	onOrganizationChange?: OrganizationChange;
	selectedFolders?: ReadonlySet<string>;
	selectedSources?: ReadonlySet<string>;
	onToggleSource?: (id: string, next: boolean) => void;
	onToggleFolder?: (id: string, next: boolean) => void;
	nodes: GraphNode[];
	chains: GraphChain[];
	sessions: Record<string, string>;
	fileSources: Record<string, string>;
	query: string;
	onQuery: (v: string) => void;
	sort: ChainSort;
	onSort: (col: ChainSortCol) => void;
	selection: ReadonlySet<string>;
	expandedClusters: ReadonlySet<string>;
	expandedChains: ReadonlySet<string>;
	/** Omit `open` to toggle; pass true to reveal a folder idempotently. */
	onToggleCluster: (key: string, open?: boolean) => void;
	onToggleChain: (id: string) => void;
	/** Selection is ALWAYS a flat node-id set — cluster, chain, and single
	 *  proposition checks all reduce to this. */
	onToggleNodes: (ids: string[], next: boolean) => void;
	onClear: () => void;
	/** Opens the full-death confirm dialog (owner, 2026-09-29 night). */
	onDelete: () => void;
	onClose: () => void;
	/** PRACTICE SELECT (2026-10-04): the floating bar's confirm becomes
	 *  "Practice these" — no delete fence; the caller owns what the
	 *  selection becomes. */
	selectMode?: boolean;
	onSelect?: () => void;
}

/** The table's pure body — exported for SSR pins (the render-suite
 *  discipline). All state (query, sort, selection, expansion) arrives
 *  via props; the overlay wrapper below owns it. */
export function ChainTableBody({
	selectedFolders = new Set<string>(),
	selectedSources = new Set<string>(),
	onToggleSource = () => {},
	onToggleFolder = () => {},
	keyboardActive = true,
	sourceInventoryPending = false,
	pickerChrome = false,
	...props
}: ChainTableBodyProps) {
	const { nodes, chains: storedChains, sessions, fileSources, query, onQuery, sort, selection, expandedClusters, expandedChains,
		onToggleCluster, onToggleChain, onToggleNodes, onOrganizationChange, selectMode } = props;
	const [creatingFolder, setCreatingFolder] = useState(false);
	const [creatingTopic, setCreatingTopic] = useState(props.initialCreatingTopic ?? false);
	const [groupBy, setGroupBy] = useState<"sources" | "topics">(props.initialGroupBy ?? "sources");
	const { open: openSettings } = useSettingsDialog();
	const { topicOrg, refreshingTopics, topicStatusMsg, postTopicAction, runAutoOrganize } = useTopicActions(props.topicOrg, groupBy);
	const tableRef = useRef<HTMLDivElement>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const navigation = useChainNavigation(tableRef, searchRef, keyboardActive);
	const { foldedClusters, toggleCluster } = useSearchFolds(query, onToggleCluster);
	const { byId, directory, sourceRecords, chains, searching, allSourceNodes, visibleChains, groups } = useSourceData({
		nodes, storedChains, sessions, fileSources, query, sort, fullDirectory: props.directory, sourceInventoryPending,
	});
	const { topicLabelOf, sourceLabelOf, topicGroups } = useTopicData({ groupBy, topicOrg, visibleChains, byId, sort, sourceRecords, sessions, fileSources });

	// The derived shape under the floating bar (the agents' ACTUAL input).
	const derived = useMemo(() => {
		const selectedNodes = [...selection].map((id) => byId.get(id)).filter((n): n is GraphNode => n !== undefined);
		return chainsForSelection(selectedNodes, storedChains);
	}, [selection, byId, storedChains]);

	const noSourceMatches = groupBy === "sources" && groups.length === 0 && (directory?.organization.folders.length ?? 0) === 0;
	const noChains = chains.length === 0 && !searching;
	const noTopicMatches = groupBy === "topics" && topicGroups.length === 0 && searching;
	const fullySelectedFolders = directory ? new Set([...selectedFolders].filter((id) => folderEntryCheck(directory, id, { sources: selectedSources, folders: selectedFolders }).checked)) : selectedFolders;
	const isOpen = (key: string) => searching ? !foldedClusters.has(key) : expandedClusters.has(key);
	const showSelectionBar = selectMode ? selection.size > 0 : selectedSources.size > 0 || fullySelectedFolders.size > 0;

	const chainItem = (chain: Chain, groupKey: string, depth: number, mode: "sources" | "topics") => (
		<ChainItem key={chain.id} chain={chain} groupKey={groupKey} depth={depth} mode={mode} byId={byId}
			open={expandedChains.has(chain.id)} selection={selection} selectMode={selectMode}
			topicLabel={topicLabelOf(chain)} sourceLabel={sourceLabelOf(chain)}
			onToggleChain={onToggleChain} onToggleNodes={onToggleNodes} />
	);

	const revealCreatedFolder = (id: string | void, parentId: string) => {
		onQuery("");
		for (let parent: string | null = parentId; parent !== null; parent = directory?.organization.folders.find(folder => folder.id === parent)?.parentId ?? null) {
			onToggleCluster(parent, true);
		}
		if (id) navigation.focusRow(["folder", id]);
	};

	return (
		<div ref={tableRef} tabIndex={-1} data-testid="chain-table" className="relative flex h-full min-h-0 flex-col outline-none [&_[data-chain-nav-active=true]]:bg-accent/50 [&_[data-chain-nav-row]]:outline-none [&_[data-chain-nav-row]]:scroll-mt-8 [&_[data-chain-nav-row]]:scroll-mb-16">
			<ChainTableTopBar pickerChrome={pickerChrome} groupBy={groupBy} onGroupBy={setGroupBy}
				refreshingTopics={refreshingTopics} topicStatusMsg={topicStatusMsg} chainCount={chains.length} nodeCount={nodes.length}
				canOrganize={Boolean(onOrganizationChange)} onAddFolder={() => setCreatingFolder(true)} onAddTopic={() => setCreatingTopic(true)}
				onAutoOrganize={() => void runAutoOrganize()} onTopicSettings={() => openSettings("graph")}
				query={query} onQuery={onQuery} searchRef={searchRef} onClose={props.onClose} />

			{/* The list: NO per-row lines (owner ruling) — the ONLY horizontal
			    separators sit between cluster groups; the ALIGNMENT STAIRCASE
			    carries the hierarchy (owner round 4, "double the indentation":
			    two-column steps — chains pl-12 aligned with the folder icon,
			    statements pl-21 where a chain icon would sit).
			    All three columns sort, small chevron on active. */}
			<div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
				{/* The TOP rule (owner round 5: the table is framed — a line under
			    the header, a line under the last group, lines between groups). */}
				<ChainSortHeader sort={sort} onSort={props.onSort} />

				{creatingFolder && onOrganizationChange && <div className="flex items-center px-3 py-2" data-testid="new-folder-row">
					<EditableSourceName name="" initiallyEditing onCancel={() => setCreatingFolder(false)}
						onSave={async (name) => {
						const id = await onOrganizationChange({ action: "create-folder", name, parentId: null });
						onQuery(""); if (id) navigation.focusRow(["folder", id]); setCreatingFolder(false);
					}} />
				</div>}
				{creatingTopic && (
					<NewTopicRow onCancel={() => setCreatingTopic(false)}
						onSave={async (label) => {
							await postTopicAction({ action: "create-topic", label, nodeIds: [] });
							setCreatingTopic(false);
						}} />
				)}
				{noChains ? (
					<div data-testid="chain-table-empty" className="px-4 pt-3 text-sm text-muted-foreground">
						<p className="font-medium text-foreground">No chains yet</p>
						<p className="mt-1">Start a teaching session or import notes to build your knowledge graph.</p>
					</div>
				) : (noSourceMatches || noTopicMatches) && (
					<div data-testid="chain-table-nomatch" className="px-4 pt-3 text-xs text-muted-foreground">
						No matching chains.
					</div>
				)}
				{groupBy === "topics" && topicGroups.length === 0 && !searching && (
					<TopicsEmptyState refreshing={refreshingTopics} onAutoOrganize={() => void runAutoOrganize()} onAddTopic={() => setCreatingTopic(true)} />
				)}

				{groupBy === "sources" ? (
					<SourceFolderTree groups={groups} directory={directory} query={query} sort={sort} onAction={onOrganizationChange}
						onFolderCreated={revealCreatedFolder}
						sourceSelection={selectMode ? undefined : { sources: selectedSources, folders: selectedFolders }}
						expanded={expandedClusters} collapsedForSearch={foldedClusters} onToggleExpanded={toggleCluster} selection={selection} selectedFolders={selectedFolders}
						onToggleNodes={onToggleNodes} onToggleFolder={onToggleFolder} allowEmptySelection={!selectMode} allSourceNodes={allSourceNodes}
						renderSource={(group, depth) => {
							const open = isOpen(group.key);
							return (
								<SourceBranch key={group.key} group={group} depth={depth} open={open} selection={selection} selectMode={selectMode}
									empty={group.birth === null ? group.nodeIds.length === 0 : !allSourceNodes.get(group.birth)?.size}
									selectedSources={selectedSources} directory={directory} onOrganizationChange={onOrganizationChange}
									onToggleNodes={onToggleNodes} onToggleSource={onToggleSource} onToggleCluster={toggleCluster}>
									{open && group.chains.map((chain) => chainItem(chain, group.key, depth, "sources"))}
								</SourceBranch>
							);
						}} />
				) : (
					topicGroups.map((group) => {
						const open = isOpen(group.key);
						return (
							<TopicBranch key={group.key} group={group} open={open} selection={selection}
								onToggleNodes={onToggleNodes} onToggleCluster={toggleCluster} onTopicAction={postTopicAction}>
								{open && group.chains.map((chain) => chainItem(chain, group.key, 0, "topics"))}
							</TopicBranch>
						);
					})
				)}
			</div>

			{showSelectionBar && (
				<SelectionBar selectMode={selectMode} nodeCount={selection.size} derivedChainCount={derived.length}
					sourceCount={selectedSources.size} folderCount={fullySelectedFolders.size}
					onClear={props.onClear} onSelect={props.onSelect} onDelete={props.onDelete} />
			)}
		</div>
	);
}

/** The graph view's overlay wrapper: owns query + sort + selection +
 *  expansion; mounts ABSOLUTE INSIDE the
 *  graph area, full-bleed (owner ruling: the translucent blurred surface
 *  IS the overlay — no inner card). Esc + the top-bar X dismiss (there
 *  is no backdrop margin to click anymore). Read-only toward the graph. */
export function ChainTableOverlay({
	open,
	nodes,
	chains: storedChains,
	sessions,
	fileSources,
	onClose,
	/** PRACTICE SELECT (owner vision, 2026-10-04): the selection is
	 *  PERSISTENT and caller-owned — when these props are present the
	 *  table is CONTROLLED (every check/clear/delete-prune reports up
	 *  immediately; the composer-side chip reflects it live). selectMode
	 *  only changes the floating bar: Done instead of the delete fence
	 *  (deleting while picking is a footgun). */
	selectMode,
	controlledSelection,
	onSelectionChange,
	keyboardActive = true,
	registerInteraction = true,
	pickerChrome = false,
	topicOrg: propTopicOrg,
}: {
	topicOrg?: TopicOrganization | null;
	open: boolean;
	/** Host knowledge picker has clearance, but no sidebar-reopen action. */
	pickerChrome?: boolean;
	/** A host knowledge picker registers once through its pane or modal shell. */
	registerInteraction?: boolean;
	/** Internal host ownership; ordinary practice keeps the existing default. */
	keyboardActive?: boolean;
	nodes: GraphNode[];
	chains: GraphChain[];
	sessions: Record<string, string>;
	fileSources: Record<string, string>;
	onClose: () => void;
	selectMode?: boolean;
	controlledSelection?: ReadonlySet<string>;
	onSelectionChange?: (next: ReadonlySet<string>) => void;
}) {
	const [query, setQuery] = useState("");
	const [sort, setSort] = useState<ChainSort>({ col: "name", dir: 1 });
	const [expandedClusters, setExpandedClusters] = useState<ReadonlySet<string>>(() => new Set());
	const [expandedChains, setExpandedChains] = useState<ReadonlySet<string>>(() => new Set());
	const [deletion, setDeletion] = useState<SourceDeletion | null>(null);
	const deleteOpen = deletion !== null;

	const { directory, directoryPending, directoryFailure, readDirectory, changeOrganization, deleteSources } = useSourceDirectory(open);
	const { selectedSources, selectedFolders, fullySelectedFolders, toggleEntries, clearEntries } = useEntrySelection(directory);
	const { overlayTopicOrg, readTopics } = useOverlayTopics(open, propTopicOrg);
	useServerEvent("sources-changed", () => { if (open) void readDirectory(); });
	useServerEvent("chats-changed", () => { if (open) void readDirectory(); });
	useServerEvent("topics-changed", () => { if (open) void readTopics(); });
	useServerResync(() => { if (open) { void readDirectory(); void readTopics(); } });

	const { selection, toggleNodes, clearSelection } = useNodeSelection(controlledSelection, onSelectionChange);

	const rootRef = useRef<HTMLDivElement>(null);
	const inheritedOwner = useContext(InteractionLayerOwner);
	const layer = usePageSurfaceLayer({
		enabled: open && keyboardActive && registerInteraction, rootRef,
		onClose: () => { onClose(); return "closed"; },
	});

	if (!open) return null;

	const toggleIn = (set: ReadonlySet<string>, id: string) => {
		const s = new Set(set);
		if (s.has(id)) s.delete(id);
		else s.add(id);
		return s;
	};

	return (
		<InteractionLayerOwner.Provider value={registerInteraction && keyboardActive ? layer.id : inheritedOwner}>
			<PageSurfaceFrame ref={rootRef} data-testid="chain-table-overlay"
				zIndex={registerInteraction ? layer.zIndex : undefined}>
				{directoryFailure && <p role="alert" className="px-3 py-1 text-xs text-error">{directoryFailure}</p>}
				<ChainTableBody
					topicOrg={overlayTopicOrg ?? propTopicOrg}
					pickerChrome={pickerChrome}
					keyboardActive={keyboardActive && !deleteOpen}
					directory={directory}
					onOrganizationChange={directory ? changeOrganization : undefined}
					selectedFolders={selectedFolders}
					selectedSources={selectedSources}
					onToggleSource={(id, next) => toggleEntries("source", id, next)}
					onToggleFolder={(id, next) => toggleEntries("folder", id, next)}
					sourceInventoryPending={directoryPending}
					nodes={nodes}
					chains={storedChains}
					sessions={sessions}
					fileSources={fileSources}
					query={query}
					onQuery={setQuery}
					sort={sort}
					onSort={(col) => setSort((prev) => nextSort(prev, col))}
					selection={selection}
					expandedClusters={expandedClusters}
					expandedChains={expandedChains}
					onToggleCluster={(key, open) => setExpandedClusters((prev) =>
						open !== undefined && prev.has(key) === open ? prev : toggleIn(prev, key))}
					onToggleChain={(id) => setExpandedChains((prev) => toggleIn(prev, id))}
					onToggleNodes={toggleNodes}
					onClear={() => { if (selectMode) clearSelection(); else clearEntries(); }}
					onDelete={() => setDeletion({
						sources: directory?.sources.filter((s) => selectedSources.has(s.id)) ?? [],
						folders: directory?.organization.folders.filter((f) => fullySelectedFolders.has(f.id)) ?? [],
					})}
					onClose={onClose}
					selectMode={selectMode}
					onSelect={onClose}
				/>
			</PageSurfaceFrame>
			{!selectMode && <DeleteSourceDialog open={deleteOpen}
				sources={deletion?.sources ?? []}
				folders={deletion?.folders ?? []}
				onClose={() => setDeletion(null)}
				onDelete={(deleteSessions) => deleteSources(deletion, deleteSessions, clearEntries)}
			/>}
		</InteractionLayerOwner.Provider>
	);
}

/** Header click: same column flips direction, a new column starts at its natural one. */
function nextSort(prev: ChainSort, col: ChainSortCol): ChainSort {
	return prev.col === col
		? { col, dir: prev.dir === 1 ? -1 : 1 }
		: { col, dir: col === "name" ? 1 : -1 };
}

/** ChainTableOverlay fed by a live graph snapshot, with the practice-select
 *  bridge: ids picked in the table resolve to nodes against the snapshot. */
export function SnapshotChainTableOverlay({
	open,
	snapshot,
	onClose,
	selectMode,
	practiceSelection,
	onPracticeSelectionChange,
}: {
	open: boolean;
	snapshot: GraphSnapshot | null;
	onClose: () => void;
	selectMode: boolean;
	practiceSelection?: ReadonlySet<string>;
	onPracticeSelectionChange?: (nodes: { id: string; name: string; statement: string }[]) => void;
}) {
	return (
		<ChainTableOverlay
			open={open}
			nodes={snapshot?.propositions ?? []}
			chains={snapshot?.chains ?? []}
			sessions={snapshot?.sessions ?? {}}
			fileSources={snapshot?.fileSources ?? {}}
			onClose={onClose}
			selectMode={selectMode}
			controlledSelection={practiceSelection}
			onSelectionChange={(ids) => {
				// Resolve ids → nodes against the live snapshot; the
				// caller holds the pick set (count + seed).
				const props = snapshot?.propositions ?? [];
				const picked: { id: string; name: string; statement: string }[] = [];
				for (const id of ids) {
					const n = props.find((node) => node.id === id);
					if (n) picked.push({ id: n.id, name: n.name, statement: n.statement });
				}
				onPracticeSelectionChange?.(picked);
			}}
		/>
	);
}
