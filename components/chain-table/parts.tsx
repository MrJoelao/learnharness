import { TreeCell, TreeCheckbox, TreeDisclosure } from "../tree-presentation";

/** The rotating chevron — collapsed points right, expanded rotates down
 *  (owner ruling: the affordance must read on every expandable row). */
export function Expander({ open, onClick, testid, label }: { open: boolean; onClick: () => void; testid: string; label: string }) {
	return <TreeDisclosure open={open} onClick={onClick} data-testid={testid} aria-label={label} />;
}

/** The checkbox — checked/indeterminate (partial chains/clusters); DOM
 *  property set via ref (React does not expose `indeterminate`). */
export function RowCheckbox({
	checked,
	disabled = false,
	indeterminate = false,
	onToggle,
	testid,
	label,
}: {
	checked: boolean;
	disabled?: boolean;
	indeterminate?: boolean;
	onToggle: (next: boolean) => void;
	testid: string;
	label: string;
}) {
	return (
		<TreeCheckbox disabled={disabled} checked={checked} indeterminate={indeterminate}
			data-testid={testid} aria-label={label} onChange={(e) => onToggle(e.target.checked)} />
	);
}

/** The right-aligned Props + Created columns of a row. */
export function StatCells({ count, date }: { count: number; date: string }) {
	return (
		<>
			<TreeCell widthClassName="w-14" align="right" className="text-xs tabular-nums text-muted-foreground">
				{count}
			</TreeCell>
			<TreeCell widthClassName="w-20" align="right" className="text-xs tabular-nums text-muted-foreground">
				{date}
			</TreeCell>
		</>
	);
}

const countSelected = (ids: readonly string[], selection: ReadonlySet<string>) => ids.filter((id) => selection.has(id)).length;

/** Aggregate checkbox state of a set of ids against the selection. */
export function checkState(ids: readonly string[], selection: ReadonlySet<string>) {
	const selected = countSelected(ids, selection);
	return { checked: selected === ids.length && ids.length > 0, indeterminate: selected > 0 && selected < ids.length };
}
