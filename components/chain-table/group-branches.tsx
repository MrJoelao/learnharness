import type { ReactNode } from "react";
import { BookIcon, BookOpenIcon, FolderIcon, Trash2Icon } from "lucide-react";
import type { SourceDirectory, TopicAction } from "@/src/core";
import { EditableSourceName, SourceDragRow, type OrganizationChange } from "../source-folder-tree";
import { chainRow } from "../chain-navigation";
import { TreeGuide, TreeSeparator, treeBranchLayout, treeRowLayout } from "../tree-presentation";
import { Expander, RowCheckbox, StatCells, checkState } from "./parts";
import type { ClusterGroup } from "./groups";

interface BranchBase {
	group: ClusterGroup;
	open: boolean;
	selection: ReadonlySet<string>;
	onToggleNodes: (ids: string[], next: boolean) => void;
	onToggleCluster: (id: string) => void;
	/** The chain rows (rendered only while open). */
	children: ReactNode;
}

const unlabeled = <span className="text-muted-foreground/60">unlabeled</span>;

/** The expander arrow + folder/book icon button pair every group header opens with. */
function GroupToggles({ group, open, kind, onToggleCluster, iconClassName, children }: {
	group: ClusterGroup;
	open: boolean;
	kind: "cluster" | "topic";
	onToggleCluster: (id: string) => void;
	iconClassName: string;
	children: ReactNode;
}) {
	const name = group.label ?? "unlabeled";
	return (
		<>
			<Expander open={open} onClick={() => onToggleCluster(group.key)} testid={`cluster-toggle-${group.key}`} label={`Expand ${kind} ${name}`} />
			<button type="button" data-source-icon data-testid={`source-icon-${group.key}`} aria-expanded={open} aria-label={`Expand ${kind === "topic" ? "topic" : "source"} ${name}`}
				onClick={() => onToggleCluster(group.key)} className={iconClassName}>
				{children}
			</button>
		</>
	);
}

export interface SourceBranchProps extends BranchBase {
	depth: number;
	selectMode: boolean | undefined;
	empty: boolean;
	selectedSources: ReadonlySet<string>;
	directory: SourceDirectory | undefined;
	onOrganizationChange: OrganizationChange | undefined;
	onToggleSource: (id: string, next: boolean) => void;
}

function SourceCheckbox({ group, selectMode, selection, selectedSources, directory, onToggleNodes, onToggleSource }: Pick<SourceBranchProps, "group" | "selectMode" | "selection" | "selectedSources" | "directory" | "onToggleNodes" | "onToggleSource">) {
	const picking = checkState(group.nodeIds, selection);
	const label = group.label ?? "unlabeled";
	return (
		<RowCheckbox
			disabled={selectMode ? group.nodeIds.length === 0 : !directory?.sources.some((s) => s.id === group.birth)}
			checked={selectMode ? picking.checked : group.birth !== null && selectedSources.has(group.birth)}
			indeterminate={selectMode ? picking.indeterminate : false}
			onToggle={(next) => { if (selectMode) onToggleNodes(group.nodeIds, next); else if (group.birth) onToggleSource(group.birth, next); }}
			testid={`cluster-checkbox-${group.key}`}
			label={selectMode ? `Select everything born in ${label}` : `Select source ${label}`}
		/>
	);
}

function SourceName({ group, empty, onOrganizationChange }: Pick<SourceBranchProps, "group" | "empty" | "onOrganizationChange">) {
	if (onOrganizationChange && group.birth && group.kind !== null) {
		return <EditableSourceName name={group.label ?? ""} muted={empty} onSave={(name) => onOrganizationChange({ action: "rename-source", id: group.birth!, name })} />;
	}
	return <span className={`min-w-0 flex-1 truncate text-sm font-medium${empty ? " text-muted-foreground/60" : ""}`}>{group.label ?? unlabeled}</span>;
}

/** A birth-session cluster: header row + its chain rows. */
export function SourceBranch(props: SourceBranchProps) {
	const { group, depth, open, empty, onToggleCluster, onOrganizationChange, children } = props;
	return (
		<div
			data-testid={`cluster-group-${group.key}`}
			// The horizontal rules (owner rulings, rounds 2 + 5): between
			// cluster groups AND under the last one — the table is framed
			// top (header) and bottom. Never on individual rows.
			{...treeBranchLayout({ depth, className: "border-b border-transparent", style: { marginLeft: depth * 36 } })}
		>
			{/* The TREE THREAD (owner rounds 5–6): a vertical guide at the
			    expander arrow's column (center 37px: pl-3 + checkbox 14 +
			    gap 4 + half the 14px expander), BRACKETED by checkbox
			    bottom edges — it starts at the cluster row's own checkbox
			    bottom (top-[23px], leaving the arrow's stroke a visible
			    gap, live-measured) and terminates exactly at the LAST
			    checkbox bottom (bottom-[8px] = 9px from the border box minus the 1px group rule, measured). */}
			{open && group.chains.length > 0 && (
				<TreeGuide selectionColumn depth={0} data-testid={`cluster-thread-${group.key}`} />
			)}
			{/* The cluster row: birth-session group header. */}
			<SourceDragRow {...chainRow(["source", group.key], depth, open)} kind="source" id={group.key} name={group.label ?? "unlabeled"} enabled={Boolean(onOrganizationChange && group.birth)} {...treeRowLayout()}>
				<SourceCheckbox {...props} />
				<GroupToggles group={group} open={open} kind="cluster" onToggleCluster={onToggleCluster}
					iconClassName={`flex h-5 w-3.5 shrink-0 items-center justify-center rounded ${empty ? "text-muted-foreground/60" : "text-muted-foreground"} transition-colors hover:bg-accent hover:text-foreground`}>
					{open ? <BookOpenIcon className="size-3.5 shrink-0" /> : <BookIcon className="size-3.5 shrink-0" />}
				</GroupToggles>
				<SourceName group={group} empty={empty} onOrganizationChange={onOrganizationChange} />
				{group.kind === "notes" && <span className="text-[11px] uppercase tracking-widest text-muted-foreground/60">notes</span>}
				<StatCells count={group.nodeIds.length} date={group.newestCreatedAt.slice(0, 10)} />
			</SourceDragRow>

			{/* The chain rows — clearly indented under the folder
			    (owner ruling); visible only when the cluster is open
			    (searching auto-expands). */}
			{children}
			<TreeSeparator data-testid={`source-separator-${group.key}`} outside inset={depth === 0 ? 0 : 1} />
		</div>
	);
}

export interface TopicBranchProps extends BranchBase {
	onTopicAction: (action: TopicAction) => Promise<void>;
}

function TopicName({ group, onTopicAction }: Pick<TopicBranchProps, "group" | "onTopicAction">) {
	const topicId = group.rawTopicId;
	if (!topicId) {
		return (
			<span className="min-w-0 flex-1 truncate text-sm font-medium">
				{group.label ?? unlabeled}
			</span>
		);
	}
	return (
		<div className="flex min-w-0 flex-1 items-center gap-1.5">
			<EditableSourceName
				name={group.label ?? ""}
				onSave={(label) => onTopicAction({ action: "rename-topic", id: topicId, label })}
			/>
			<button
				type="button"
				data-testid={`delete-topic-${topicId}`}
				onClick={(e) => {
					e.stopPropagation();
					void onTopicAction({ action: "delete-topic", id: topicId });
				}}
				className="flex size-5 items-center justify-center rounded text-muted-foreground/60 hover:text-error hover:bg-error/10 cursor-pointer transition-colors"
				title="Delete topic"
			>
				<Trash2Icon className="size-3" />
			</button>
		</div>
	);
}

/** A semantic-topic cluster: header row + its chain rows. */
export function TopicBranch({ group, open, selection, onToggleNodes, onToggleCluster, onTopicAction, children }: TopicBranchProps) {
	const { checked, indeterminate } = checkState(group.nodeIds, selection);
	return (
		<div
			data-testid={`cluster-group-${group.key}`}
			{...treeBranchLayout({ depth: 0, className: "border-b border-transparent" })}
		>
			{open && group.chains.length > 0 && (
				<TreeGuide selectionColumn depth={0} data-testid={`cluster-thread-${group.key}`} />
			)}
			<div {...chainRow(["source", group.key], 0, open)} {...treeRowLayout()}>
				<RowCheckbox
					disabled={group.nodeIds.length === 0}
					checked={checked}
					indeterminate={indeterminate}
					onToggle={(next) => onToggleNodes(group.nodeIds, next)}
					testid={`cluster-checkbox-${group.key}`}
					label={`Select topic ${group.label ?? "unlabeled"}`}
				/>
				<GroupToggles group={group} open={open} kind="topic" onToggleCluster={onToggleCluster}
					iconClassName="flex h-5 w-3.5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
					<FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
				</GroupToggles>
				<TopicName group={group} onTopicAction={onTopicAction} />
				<StatCells count={group.nodeIds.length} date={group.newestCreatedAt ? group.newestCreatedAt.slice(0, 10) : ""} />
			</div>

			{children}
			<TreeSeparator data-testid={`source-separator-${group.key}`} outside inset={0} />
		</div>
	);
}
