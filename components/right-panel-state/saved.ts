import { panelIdentityKey, type PanelIdentity, type PanelIntent, type PanelLayout } from "../right-panel-layout";
import { entryKey, sameIdentity, touch, type PanelCtx, type RightPanelEntry } from "./types";

export function remember(layout: PanelLayout, intent: PanelIntent): PanelLayout {
	const exists = layout.entries.some(entry => sameIdentity(entry.id, intent.id));
	return { ...layout, entries: exists ? layout.entries.map(entry => sameIdentity(entry.id, intent.id) ? intent : entry) : [...layout.entries, intent],
		recent: [...layout.recent.filter(id => !sameIdentity(id, intent.id)), intent.id], active: intent.id, visible: true,
		floating: layout.floating?.filter(entry => !sameIdentity(entry.id, intent.id)) };
}

export function forget(layout: PanelLayout, id: PanelIdentity): PanelLayout {
	const entries = layout.entries.filter(entry => !sameIdentity(entry.id, id));
	const recent = layout.recent.filter(entry => !sameIdentity(entry, id));
	return { ...layout, entries, recent, active: recent.at(-1) ?? null, visible: entries.length > 0 && layout.visible };
}

export function float(layout: PanelLayout, intent: PanelIntent): PanelLayout {
	return { ...forget(layout, intent.id), floating: [...layout.floating?.filter(entry => !sameIdentity(entry.id, intent.id)) ?? [], intent] };
}

export const currentPage = (c: PanelCtx) => !c.pageLifetime?.aborted;

export function savedMutation(c: PanelCtx, mutate: (previous: PanelLayout) => PanelLayout) {
	if (!c.layoutKey || !c.layoutStore || !currentPage(c)) return;
	c.updatingLayout = true;
	try { c.layoutStore.update(c.layoutKey, mutate); c.layout = c.layoutStore.get(c.layoutKey); }
	finally { c.updatingLayout = false; }
}

export const saveVisibility = (c: PanelCtx, visible: boolean) =>
	savedMutation(c, previous => ({ ...previous, visible: visible && previous.entries.length > 0 }));

export function saveSelection(c: PanelCtx, entry: RightPanelEntry) {
	if (entry.unpin && !entry.identity) return; // An ad hoc pin does not select or reveal a saved intent.
	const intent = c.attachedIntents.get(entryKey(entry));
	savedMutation(c, previous => intent ? remember(previous, intent) : { ...previous, visible: previous.entries.length > 0 });
}

export function rememberIntent(c: PanelCtx, intent: PanelIntent) {
	savedMutation(c, previous => remember(previous, intent));
	const key = panelIdentityKey(intent.id);
	if (!c.order.includes(key)) c.order.push(key);
	c.recent = touch(c.recent, key);
	c.wantsVisible = true;
}

export function flushWidth(c: PanelCtx) {
	if (!c.widthDirty || c.preferredWidth === undefined || !c.layoutKey || !c.layoutStore) return;
	c.widthDirty = false;
	const width = c.preferredWidth;
	// Page cleanup may already have fired the exact signal: the final user
	// drag still belongs to this key, never the successor's boundary.
	c.updatingLayout = true;
	try { c.layoutStore.update(c.layoutKey, previous => ({ ...previous, width })); c.layout = c.layoutStore.get(c.layoutKey); }
	finally { c.updatingLayout = false; }
}

// Reconcile saved keys without reordering live ephemeral tabs. A late
// startup read can insert older saved keys ahead of an explicit opening.
export function mergeKeys(c: PanelCtx, keys: readonly string[], saved: readonly string[]) {
	const live = new Set(c.snapshot.entries.map(entryKey));
	const wanted = new Set(saved);
	const next = keys.filter(key => wanted.has(key) || live.has(key));
	for (let index = saved.length - 1; index >= 0; index--) {
		const key = saved[index]!;
		if (next.includes(key)) continue;
		const before = saved[index + 1];
		const position = before === undefined ? -1 : next.indexOf(before);
		if (position >= 0) next.splice(position, 0, key);
		else {
			const earlier = saved.slice(0, index).reverse().find(item => next.includes(item));
			// All newly loaded saved keys predate an explicit live-only
			// opening made while storage was pending.
			next.splice(earlier === undefined ? 0 : next.indexOf(earlier) + 1, 0, key);
		}
	}
	let index = 0;
	return next.map(key => wanted.has(key) ? saved[index++]! : key);
}
