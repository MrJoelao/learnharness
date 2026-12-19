import { ChevronDownIcon, ChevronUpIcon, FolderIcon, ListTreeIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { EditableSourceName } from "../source-folder-tree";
import { TreeCell, TreeHeader, TreeSelectionSpacer, treeColumnLayout, treeRowLayout } from "../tree-presentation";
import type { ChainSort, ChainSortCol } from "../chain-table";

const SORT_BUTTON = "transition-colors hover:text-foreground";

function SortButton({ col, label, sort, onSort, layout }: { col: ChainSortCol; label: string; sort: ChainSort; onSort: (col: ChainSortCol) => void; layout: Parameters<typeof treeColumnLayout>[0] }) {
	const active = sort.col === col;
	return (
		<button
			type="button"
			data-testid={`sort-${col}`}
			onClick={() => onSort(col)}
			aria-sort={active ? (sort.dir === 1 ? "ascending" : "descending") : "none"}
			{...treeColumnLayout(layout)}
		>
			{`${label} `}{active ? sort.dir === 1 ? <ChevronUpIcon className="size-3" /> : <ChevronDownIcon className="size-3" /> : null}
		</button>
	);
}

/** All three columns sort, small chevron on active. */
export function ChainSortHeader({ sort, onSort }: { sort: ChainSort; onSort: (col: ChainSortCol) => void }) {
	const right = `flex items-center justify-end gap-1 ${SORT_BUTTON}`;
	return (
		<TreeHeader sticky>
			<SortButton col="name" label="Name" sort={sort} onSort={onSort} layout={{ grow: true, align: "left", className: `flex items-center gap-1 ${SORT_BUTTON}` }} />
			<SortButton col="props" label="Props" sort={sort} onSort={onSort} layout={{ widthClassName: "w-14", align: "right", className: right }} />
			<SortButton col="created" label="Created" sort={sort} onSort={onSort} layout={{ widthClassName: "w-20", align: "right", className: right }} />
		</TreeHeader>
	);
}

/** The inline "new topic" row under the header. */
export function NewTopicRow({ onCancel, onSave }: { onCancel: () => void; onSave: (label: string) => Promise<void> }) {
	return (
		<div
			data-testid="new-topic-row"
			{...treeRowLayout({ className: "border-b border-border bg-muted/15" })}
		>
			<TreeSelectionSpacer />
			<div className="size-3.5 shrink-0" />
			<div className="flex h-5 w-3.5 shrink-0 items-center justify-center">
				<FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
			</div>
			<EditableSourceName name="" placeholder="Topic name" initiallyEditing onCancel={onCancel} onSave={onSave} />
			<TreeCell widthClassName="w-14" />
			<TreeCell widthClassName="w-20" />
		</div>
	);
}

/** TOPICS mode with nothing organized yet. */
export function TopicsEmptyState({ refreshing, onAutoOrganize, onAddTopic }: { refreshing: boolean; onAutoOrganize: () => void; onAddTopic: () => void }) {
	return (
		<div data-testid="chain-table-topics-empty" className="flex flex-col items-center justify-center px-4 py-16 text-center">
			<ListTreeIcon className="size-8 text-muted-foreground/40 mb-3" />
			<p className="text-sm font-medium text-foreground mb-1">No topics yet</p>
			<p className="text-xs text-muted-foreground max-w-sm mb-4">
				Automatically group your reasoning chains into semantic topics, or create custom topics manually.
			</p>
			<div className="flex items-center gap-2">
				<button
					type="button"
					onClick={onAutoOrganize}
					disabled={refreshing}
					className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border lh-surface-subtle px-3 text-xs font-medium text-foreground shadow-xs transition-colors hover:bg-accent disabled:opacity-50 cursor-pointer"
				>
					<RefreshCwIcon className={cn("size-3.5 text-muted-foreground", refreshing && "animate-spin text-foreground")} />
					<span>{refreshing ? "Organizing…" : "Auto-organize topics"}</span>
				</button>
				<button
					type="button"
					onClick={onAddTopic}
					className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-transparent px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
				>
					<PlusIcon className="size-3.5" />
					<span>Add topic</span>
				</button>
			</div>
		</div>
	);
}
