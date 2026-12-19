import { useState } from "react";

/** The flat node-id selection. Controlled when the caller lifts it (the
 *  practice pick set); internal (uncontrolled) otherwise — the delete flow's own. */
export function useNodeSelection(controlled: ReadonlySet<string> | undefined, onChange: ((next: ReadonlySet<string>) => void) | undefined) {
	const [internal, setInternal] = useState<ReadonlySet<string>>(() => new Set());
	const selection = controlled ?? internal;
	const apply = (next: ReadonlySet<string>) => {
		if (onChange) onChange(next);
		else setInternal(next);
	};
	const toggleNodes = (ids: string[], next: boolean) => {
		const s = new Set(selection);
		for (const id of ids) {
			if (next) s.add(id);
			else s.delete(id);
		}
		apply(s);
	};
	return { selection, toggleNodes, clearSelection: () => apply(new Set()) };
}
