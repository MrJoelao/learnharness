/**
 * Where the learner keeps each session tool (pure, browser-safe). The saved
 * layout also remembers tools that are not there right now (a disabled
 * plugin, Plan in a practice session); those never count against the capsule.
 */

export interface ToolLayout { capsule: string[]; panel: string[]; hidden: string[] }
export type ToolSection = keyof ToolLayout;
/** `capsule`: the tool may sit in the capsule. */
export interface AvailableTool { id: string; capsule: boolean }
export const CAPSULE_SIZE = 3;
export const DEFAULT_TOOL_LAYOUT: ToolLayout = { capsule: ["core:plan", "core:sources", "action:session-notes/open-notes"], panel: [], hidden: [] };

/** An id stays only where it appears first: capsule, then panel, then hidden. */
export function uniqueToolLayout(layout: ToolLayout): ToolLayout {
	const seen = new Set<string>();
	const unique = (ids: readonly string[]) => ids.filter(id => !seen.has(id) && seen.add(id));
	return { capsule: unique(layout.capsule), panel: unique(layout.panel), hidden: unique(layout.hidden) };
}

/** Files never-seen tools at the end of the panel and moves what the capsule
 *  cannot hold to its head. */
function normalize(layout: ToolLayout, available: readonly AvailableTool[]): ToolLayout {
	const saved = uniqueToolLayout(layout);
	const admitted = new Map(available.map(tool => [tool.id, tool.capsule]));
	const capsule: string[] = [], overflow: string[] = [];
	let kept = 0;
	for (const id of saved.capsule) {
		const allowed = admitted.get(id);
		if (allowed === undefined || (allowed && kept++ < CAPSULE_SIZE)) capsule.push(id);
		else overflow.push(id);
	}
	const seen = new Set([...saved.capsule, ...saved.panel, ...saved.hidden]);
	const unseen = [...admitted.keys()].filter(id => !seen.has(id));
	return { capsule, panel: [...overflow, ...saved.panel, ...unseen], hidden: saved.hidden };
}

/** For display only: nothing but available ids. Never save the result. */
export function arrangeTools(available: readonly AvailableTool[], layout: ToolLayout): ToolLayout {
	const { capsule, panel, hidden } = normalize(layout, available);
	const ids = new Set(available.map(tool => tool.id));
	const there = (id: string) => ids.has(id);
	return { capsule: capsule.filter(there), panel: panel.filter(there), hidden: hidden.filter(there) };
}

/** The layout to save after a move, unavailable ids included. */
export function moveTool(layout: ToolLayout, available: readonly AvailableTool[], id: string, to: { section: ToolSection; before?: string }): ToolLayout {
	const tool = available.find(candidate => candidate.id === id);
	if (!tool || to.before === id || (to.section === "capsule" && !tool.capsule)) return layout;
	const next = normalize(layout, available);
	const without = (ids: string[]) => ids.filter(other => other !== id);
	const moved: ToolLayout = { capsule: without(next.capsule), panel: without(next.panel), hidden: without(next.hidden) };
	const list = moved[to.section];
	let at = to.before === undefined ? -1 : list.indexOf(to.before);
	if (at < 0) {
		at = list.length;
		// Dropped at the end of a full capsule, it takes the last place.
		if (to.section === "capsule") {
			const shown = list.filter(other => available.some(candidate => candidate.id === other));
			const last = shown[CAPSULE_SIZE - 1];
			if (last !== undefined) at = list.indexOf(last);
		}
	}
	list.splice(at, 0, id);
	return normalize(moved, available);
}
