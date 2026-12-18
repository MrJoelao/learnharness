import { Trash2Icon } from "lucide-react";

export interface SelectionBarProps {
	selectMode: boolean | undefined;
	nodeCount: number;
	derivedChainCount: number;
	sourceCount: number;
	folderCount: number;
	onClear: () => void;
	onSelect: (() => void) | undefined;
	onDelete: () => void;
}

function Summary({ selectMode, nodeCount, derivedChainCount, sourceCount, folderCount }: SelectionBarProps) {
	return (
		<span data-testid="chain-selected-summary" className="text-xs font-medium">
			{selectMode ? <>{nodeCount} {nodeCount === 1 ? "node" : "nodes"} → {derivedChainCount} {derivedChainCount === 1 ? "chain" : "chains"}</>
				: <>{sourceCount} {sourceCount === 1 ? "source" : "sources"}{folderCount > 0 && ` · ${folderCount} ${folderCount === 1 ? "folder" : "folders"}`}</>}
		</span>
	);
}

function BarActions({ selectMode, nodeCount, onSelect, onDelete }: SelectionBarProps) {
	if (selectMode) {
		return (
			<button
				type="button"
				data-testid="chain-practice-done"
				onClick={onSelect}
				aria-label={`Done picking — ${nodeCount} ${nodeCount === 1 ? "proposition" : "propositions"} selected`}
				className="lh-pill flex [--bw:0px] items-center gap-1.5 bg-primary text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/80"
			>
				Done
			</button>
		);
	}
	return (
		<>
		{/* The danger fence (owner ruling): a divider quarantines
			    the destructive action at the bar's right end — the
			    safe actions and the kill switch never blend. The
			    full-death confirm dialog catches the misclick. */}
		<span data-testid="chain-danger-divider" aria-hidden="true" className="h-4 w-px bg-border" />
		<button
			type="button"
			data-testid="chain-delete"
			data-icon="start"
			onClick={onDelete}
			aria-label="Delete selected sources and folders"
			className="lh-pill flex items-center gap-1.5 border border-destructive/50 bg-destructive/10 text-xs font-medium text-destructive transition-colors hover:bg-destructive/20"
		>
			<Trash2Icon aria-hidden="true" />
			Delete
		</button>
		</>
	);
}

/** The floating selection bar (owner ruling: never shifts layout —
 *  the Google-Photos pattern). Appears only when something is
 *  selected; floats over the table's bottom edge. */
export function SelectionBar(props: SelectionBarProps) {
	return (
		<div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center pb-4">
			<div
				data-testid="chain-selection-bar"
				className="lh-pill pointer-events-auto flex [--pill:2.875rem] items-center gap-3 border bg-card shadow-lg"
			>
				<Summary {...props} />
				<button
					type="button"
					data-testid="chain-clear"
					onClick={props.onClear}
					className="lh-pill [--bw:0px] [--pill:1.5rem] text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					Clear
				</button>
				<BarActions {...props} />
			</div>
		</div>
	);
}
