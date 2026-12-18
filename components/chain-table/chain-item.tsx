import { formatChainLine } from "@/src/core";
import type { GraphNode } from "@/src/core";
import { LatexGlyph } from "@/components/latex-glyph";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { chainRow } from "../chain-navigation";
import { TreeCell, TreeGuide, TreeSelectionSpacer, treeBranchLayout, treeRowLayout } from "../tree-presentation";
import { Expander, RowCheckbox, checkState } from "./parts";
import { chainMemberIds, type Chain } from "./model";

const BADGE_CLASS = "ml-2 inline-flex items-center rounded-sm border border-border bg-muted/20 px-1.5 py-0.5 font-ui text-[10px] text-muted-foreground";

/** `A ∧ B ⟹ C`: every name a chip, the logic as the connectives. */
function ChainLine({ chain, memberIds, nameOf, badge }: { chain: Chain; memberIds: string[]; nameOf: (id: string) => string; badge: { kind: "topic" | "source"; label: string } | null }) {
	return (
		<span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-0.5 gap-y-1 text-[13px] leading-tight">
			{memberIds.map((id, i) => (
				<span key={id} className="flex items-center">
					{i > 0 && (i === memberIds.length - 1 ? (
						<LatexGlyph cmd="\implies" testid={`chain-implies-${chain.id}`} className="px-1.5 text-foreground" />
					) : (
						<LatexGlyph cmd="\land" testid={`chain-and-${chain.id}-${i}`} className="px-1.5 text-foreground" />
					))}
					<span data-testid={`prop-chip-${id}`} className="rounded border border-border bg-muted/30 px-1.5 py-0.5">
						{nameOf(id)}
					</span>
				</span>
			))}
			{badge && (
				<span
					data-testid={`chain-${badge.kind}-badge-${chain.id}`}
					className={BADGE_CLASS}
					title={`${badge.kind === "topic" ? "Topic" : "Source"}: ${badge.label}`}
				>
					{badge.label}
				</span>
			)}
		</span>
	);
}

function PropRow({ node, groupKey, chainId, depth, selectMode, selected, onToggleNodes }: {
	node: GraphNode;
	groupKey: string;
	chainId: string;
	depth: number;
	selectMode: boolean | undefined;
	selected: boolean;
	onToggleNodes: (ids: string[], next: boolean) => void;
}) {
	return (
		<div
			{...chainRow(["prop", groupKey, chainId, node.id], depth + 2)}
			data-testid={`prop-row-${node.id}`}
			data-chain-statement
			{...treeRowLayout({ depth: 2, variant: "detail" })}
		>
			{selectMode ? (
				<RowCheckbox
					checked={selected}
					onToggle={(next) => onToggleNodes([node.id], next)}
					testid={`prop-checkbox-${node.id}`}
					label={`Select node ${node.name}`}
				/>
			) : (
				<TreeSelectionSpacer />
			)}
			<ToolContentResponse mode="static" className="min-w-0 flex-1 text-muted-foreground [--font-prose:var(--font-ui)] [--lh-prose-size:var(--text-xs)] [--lh-prose-leading:1.625] [&_[data-streamdown=inline-code]]:[font-size:inherit] [&_[data-streamdown=inline-code]]:[color:inherit]">
				{node.statement}
			</ToolContentResponse>
			<TreeCell widthClassName="w-14" />
			<TreeCell widthClassName="w-20" />
		</div>
	);
}

export interface ChainItemProps {
	chain: Chain;
	groupKey: string;
	depth: number;
	mode: "sources" | "topics";
	byId: Map<string, GraphNode>;
	open: boolean;
	selection: ReadonlySet<string>;
	selectMode: boolean | undefined;
	topicLabel: string | null;
	sourceLabel: string | null;
	onToggleChain: (id: string) => void;
	onToggleNodes: (ids: string[], next: boolean) => void;
}

/** One reasoning chain: its row, and (when open) its statement rows. */
export function ChainItem({ chain, groupKey, depth, mode, byId, open, selection, selectMode, topicLabel, sourceLabel, onToggleChain, onToggleNodes }: ChainItemProps) {
	const memberIds = chainMemberIds(chain);
	const nameOf = (id: string) => byId.get(id)?.name ?? id;
	const dateOf = (id: string) => byId.get(id)?.createdAt.slice(0, 10) ?? "";
	const { checked, indeterminate } = checkState(memberIds, selection);
	const badgeLabel = mode === "sources" ? topicLabel : sourceLabel;
	const badge = badgeLabel ? { kind: mode === "sources" ? "topic" as const : "source" as const, label: badgeLabel } : null;

	return (
		<div data-testid={`chain-block-${chain.id}`} {...treeBranchLayout()}>
			{open && memberIds.length > 0 && (
				<TreeGuide selectionColumn depth={1} variant="compact" data-testid={`chain-thread-${chain.id}`} />
			)}
			<div
				{...chainRow(["chain", groupKey, chain.id], depth + 1, open)}
				data-testid={`chain-row-${chain.id}`}
				aria-label={formatChainLine(chain, Object.fromEntries([...byId.entries()].map(([id, n]) => [id, { name: n.name }]))) }
				{...treeRowLayout({ depth: 1, variant: "compact" })}
			>
				{selectMode ? (
					<RowCheckbox
						checked={checked}
						indeterminate={indeterminate}
						onToggle={(next) => onToggleNodes(memberIds, next)}
						testid={`chain-checkbox-${chain.id}`}
						label={`Select chain ${nameOf(chain.conclusion)}`}
					/>
				) : (
					<TreeSelectionSpacer />
				)}
				<Expander
					open={open}
					onClick={() => onToggleChain(chain.id)}
					testid={`chain-toggle-${chain.id}`}
					label={`Expand chain ${nameOf(chain.conclusion)}`}
				/>
				<ChainLine chain={chain} memberIds={memberIds} nameOf={nameOf} badge={badge} />
				<TreeCell widthClassName="w-14" align="right" className="text-xs tabular-nums text-muted-foreground">
					{memberIds.length}
				</TreeCell>
				<TreeCell widthClassName="w-20" align="right" className="text-xs tabular-nums text-muted-foreground">
					{dateOf(chain.conclusion)}
				</TreeCell>
			</div>

			{open &&
				memberIds.map((id) => {
					const node = byId.get(id);
					return node && (
						<PropRow key={id} node={node} groupKey={groupKey} chainId={chain.id} depth={depth} selectMode={selectMode}
							selected={selection.has(id)} onToggleNodes={onToggleNodes} />
					);
				})}
		</div>
	);
}
