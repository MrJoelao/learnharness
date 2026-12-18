import type { ChatFolder } from "@/src/core";

export function ancestorChain(selected: ChatFolder, folders: readonly ChatFolder[]): ChatFolder[] {
	const ancestors: ChatFolder[] = [];
	let current = selected;
	const visited = new Set<string>([current.id]);
	while (current.parentId) {
		const parent = folders.find((f) => f.id === current.parentId);
		if (!parent || visited.has(parent.id)) break;
		visited.add(parent.id);
		ancestors.unshift(parent);
		current = parent;
	}
	return ancestors;
}

export function descendantIds(selected: ChatFolder, folders: readonly ChatFolder[]): Set<string> {
	const ids = new Set<string>([selected.id]);
	let added = true;
	while (added) {
		added = false;
		for (const f of folders) {
			if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) {
				ids.add(f.id);
				added = true;
			}
		}
	}
	return ids;
}
