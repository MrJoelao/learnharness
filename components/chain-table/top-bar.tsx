import type { ReactNode, RefObject } from "react";
import { FolderPlusIcon, FolderTreeIcon, ListTreeIcon, PlusIcon, RefreshCwIcon, SearchIcon, SettingsIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { TopBar } from "@/components/top-bar";
import { HostCloseButton } from "../host-close-button";

type GroupBy = "sources" | "topics";

const ICON_BUTTON = "lh-no-drag flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer";

function StatusText({ refreshing, message, chainCount, nodeCount }: { refreshing: boolean; message: string | null; chainCount: number; nodeCount: number }) {
	if (refreshing) {
		return (
			<span className="inline-flex items-center gap-1.5 text-foreground">
				<RefreshCwIcon className="size-3 animate-spin" />
				<span>Organizing topics with AI…</span>
			</span>
		);
	}
	if (message) {
		return (
			<span className="inline-flex items-center gap-1.5 text-foreground">
				<span>{message}</span>
			</span>
		);
	}
	return <>{chainCount} {chainCount === 1 ? "chain" : "chains"} · {nodeCount} {nodeCount === 1 ? "node" : "nodes"}</>;
}

function TopicTools({ refreshing, onAdd, onAutoOrganize, onSettings }: { refreshing: boolean; onAdd: () => void; onAutoOrganize: () => void; onSettings: () => void }) {
	return (
		<div className="flex items-center gap-0.5">
			<button type="button" aria-label="Add topic" data-testid="chains-add-topic" onClick={onAdd} className={ICON_BUTTON} title="Add custom topic">
				<PlusIcon className="size-4" />
			</button>
			<button
				type="button"
				aria-label="Auto-organize topics"
				data-testid="chains-auto-organize"
				disabled={refreshing}
				onClick={onAutoOrganize}
				className={`${ICON_BUTTON} disabled:opacity-40`}
				title={refreshing ? "Organizing topics…" : "Auto-organize topics"}
			>
				<RefreshCwIcon className={cn("size-4", refreshing && "animate-spin text-foreground")} />
			</button>
			<button type="button" aria-label="Topic settings" data-testid="chains-topic-settings" onClick={onSettings} className={ICON_BUTTON} title="Topic organization settings">
				<SettingsIcon className="size-4" />
			</button>
		</div>
	);
}

function GroupByButton({ active, testid, title, icon, label, onClick }: { active: boolean; testid: string; title: string; icon: ReactNode; label: string; onClick: () => void }) {
	return (
		<button
			type="button"
			data-testid={testid}
			onClick={onClick}
			className={cn(
				"flex items-center gap-1.5 rounded-(--lh-radius-md-in2) px-2 py-1 transition-colors cursor-pointer",
				active
					? "bg-background text-foreground shadow-xs font-semibold"
					: "text-muted-foreground hover:text-foreground"
			)}
			title={title}
		>
			{icon}
			<span>{label}</span>
		</button>
	);
}

export interface ChainTableTopBarProps {
	pickerChrome: boolean;
	groupBy: GroupBy;
	onGroupBy: (next: GroupBy) => void;
	refreshingTopics: boolean;
	topicStatusMsg: string | null;
	chainCount: number;
	nodeCount: number;
	canOrganize: boolean;
	onAddFolder: () => void;
	onAddTopic: () => void;
	onAutoOrganize: () => void;
	onTopicSettings: () => void;
	query: string;
	onQuery: (v: string) => void;
	searchRef: RefObject<HTMLInputElement | null>;
	onClose: () => void;
}

/** THE shared top bar (standardization ruling): drag mechanics,
 *  sidebar reopen, traffic-light gutter — the same element as every
 *  chat surface. NO TITLE (owner round 11, 2026-10-05): the serif
 *  title register is RESERVED — it always names a session; the
 *  chain table names nothing, so its bar carries counts + search +
 *  close only. Search + close carve out with lh-no-drag (the mask
 *  law: later in the DOM). */
export function ChainTableTopBar(p: ChainTableTopBarProps) {
	return (
		<TopBar sidebarToggle={!p.pickerChrome}>
			<span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
				<StatusText refreshing={p.refreshingTopics} message={p.topicStatusMsg} chainCount={p.chainCount} nodeCount={p.nodeCount} />
			</span>
			{p.canOrganize && p.groupBy === "sources" && (
				<button type="button" aria-label="Add folder" data-testid="add-source-folder" onClick={p.onAddFolder} className={ICON_BUTTON} title="Add folder">
					<FolderPlusIcon className="size-4" />
				</button>
			)}
			{p.groupBy === "topics" && (
				<TopicTools refreshing={p.refreshingTopics} onAdd={p.onAddTopic} onAutoOrganize={p.onAutoOrganize} onSettings={p.onTopicSettings} />
			)}
			<div className="lh-no-drag flex items-center rounded-md border border-border bg-muted/30 p-0.5 text-[11px] font-medium">
				<GroupByButton active={p.groupBy === "sources"} testid="chains-group-by-sources" title="Group chains by file sources and folders"
					icon={<FolderTreeIcon className="size-3" />} label="Sources" onClick={() => p.onGroupBy("sources")} />
				<GroupByButton active={p.groupBy === "topics"} testid="chains-group-by-topics" title="Group chains by semantic topics"
					icon={<ListTreeIcon className="size-3" />} label="Topics" onClick={() => p.onGroupBy("topics")} />
			</div>
			<div className="relative shrink-0">
				<SearchIcon className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
				<input
					ref={p.searchRef}
					value={p.query}
					data-testid="chain-table-search"
					onChange={(e) => p.onQuery(e.target.value)}
					placeholder="Search nodes…"
					aria-label="Search nodes"
					spellCheck={false}
					className="lh-no-drag h-8 w-56 rounded-lg border bg-background pl-8 pr-3 text-xs outline-none placeholder:text-muted-foreground focus:border-ring"
				/>
			</div>
			<HostCloseButton data-testid="chain-table-close" aria-label="Close chains" title="Close chains" onClick={p.onClose}
				className="size-8 rounded-lg border border-border lh-surface-subtle text-muted-foreground" />
		</TopBar>
	);
}
