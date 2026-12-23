import { panelIdentityKey, type PanelIdentity } from "../right-panel-layout";
import { finishMotion } from "./motion";
import { publish } from "./publish";
import { anchoredToPanel, captureRetirement, retire } from "./retirement";
import { currentPage, forget, mergeKeys, saveSelection, saveVisibility, savedMutation } from "./saved";
import { activeEntry, entryKey, sameIdentity, touch, type PanelCtx, type RightPanelEntry } from "./types";

export function activeFor(c: PanelCtx, entries: readonly RightPanelEntry[]) {
	for (const key of [...c.recent].reverse()) {
		const entry = entries.find(item => entryKey(item) === key);
		if (entry) return entry.id;
	}
	return entries.at(-1)?.id ?? null;
}

function eventBelongsToEntry(c: PanelCtx, entry: RightPanelEntry, target: Node) {
	const slot = (target as Element).closest?.<HTMLElement>("[data-right-panel-tab-slot]");
	return entry.root.contains(target) || (c.region.contains(slot ?? null) && slot?.dataset.rightPanelTabSlot === entry.id) ||
		anchoredToPanel(c, c.interaction.getSnapshot(), entry, false, false).some(layer => layer.rootRef.current?.contains(target));
}

export function trackUse(c: PanelCtx, event: Event) {
	const { snapshot } = c;
	const engaged = snapshot.visible && snapshot.active && snapshot.active !== c.usedEntry;
	if (!event.isTrusted || !currentPage(c) || !engaged) return;
	const entry = activeEntry(c);
	const target = event.target as Node | null;
	if (!entry || !target || typeof target.nodeType !== "number") return;
	if (eventBelongsToEntry(c, entry, target)) c.usedEntry = entry.id;
}

export function passiveActiveFor(c: PanelCtx, entries: readonly RightPanelEntry[]) {
	const next = activeFor(c, entries);
	const current = entries.find(entry => entry.id === c.snapshot.active);
	if (!current || next === current.id) return next;
	// A delayed source still attaches below, but must not inert a live
	// fallback that the learner has started using. Check actual ownership
	// too, in case focus predates the event observer or a portal attached.
	if (c.usedEntry === current.id || (c.snapshot.visible && captureRetirement(c, current, { includeHeader: true, chromeChanges: true, retireTabsExcept: next }).moveFocus)) {
		c.usedEntry = current.id;
		return current.id;
	}
	return next;
}

export function syncSavedLayout(c: PanelCtx) {
	if (!c.layoutKey || !c.layoutStore || c.updatingLayout || !currentPage(c)) return;
	c.layout = c.layoutStore.get(c.layoutKey);
	c.order = mergeKeys(c, c.order, c.layout.entries.map(entry => panelIdentityKey(entry.id)));
	c.recent = mergeKeys(c, c.recent, c.layout.recent.map(panelIdentityKey));
	if (!c.widthDirty) c.preferredWidth = c.layout.width ?? c.layoutStore.legacyWidth;
	// An ad hoc pin has no saved intent, so a stored preference cannot hide it.
	const adHocPin = c.snapshot.entries.some(entry => entry.unpin && !entry.identity);
	if (!adHocPin && (c.layout.entries.length || !c.snapshot.entries.some(entry => !entry.identity))) c.wantsVisible = c.layout.visible;
	const active = passiveActiveFor(c, c.snapshot.entries);
	const retirement = active !== c.snapshot.active || (c.snapshot.visible && !c.wantsVisible)
		? captureRetirement(c, activeEntry(c), { wholeRegion: !c.wantsVisible, includeHeader: true, chromeChanges: active !== c.snapshot.active, retireTabsExcept: active }) : undefined;
	publish(c, c.snapshot.entries, active, c.wantsVisible);
	if (retirement) retire(c, retirement, null, false);
}

export function select(c: PanelCtx, id: string, focusTab = false, animate = false) {
	const entry = c.snapshot.entries.find(item => item.id === id);
	if (!entry) return;
	c.usedEntry = null;
	c.wantsVisible = true;
	saveSelection(c, entry);
	c.recent = touch(c.recent, entryKey(entry));
	if (c.snapshot.active === id && (c.snapshot.visible || c.narrow)) return;
	const retirement = captureRetirement(c, activeEntry(c), { includeReveal: !c.snapshot.visible, includeHeader: true, chromeChanges: c.snapshot.active !== id, retireTabsExcept: id });
	publish(c, c.snapshot.entries, id, true, animate);
	retire(c, retirement, null, true, focusTab ? id : undefined);
}

function claimExplicitOpening(c: PanelCtx, entry: RightPanelEntry, key: string) {
	c.usedEntry = null;
	finishMotion(c); c.wantsVisible = true; c.recent = touch(c.recent, key);
	// A legacy opening has no saved identity, but its explicit Show
	// still wins over an older hidden preference arriving asynchronously.
	if (!entry.identity && !entry.unpin) saveVisibility(c, true);
	if (entry.opener && !c.region.contains(entry.opener) && c.interaction.isElementEligible(entry.opener)) c.lastPageOpener = entry.opener;
}

export function attach(c: PanelCtx, entry: RightPanelEntry, explicit: boolean) {
	if (!currentPage(c)) return;
	const key = entryKey(entry);
	if (!c.order.includes(key)) c.order.push(key);
	if (!c.recent.includes(key)) c.recent.push(key);
	if (explicit) claimExplicitOpening(c, entry, key);
	const entries = [...c.snapshot.entries.filter(item => item.id !== entry.id), entry];
	const active = explicit ? activeFor(c, entries) : passiveActiveFor(c, entries);
	const retirement = active !== c.snapshot.active ? captureRetirement(c, activeEntry(c), { chromeChanges: true, includeReveal: !c.snapshot.visible, includeHeader: true, retireTabsExcept: active }) : undefined;
	publish(c, entries, active, c.wantsVisible);
	// A move owns its own focus handoff. Retire the other tab's
	// popups, but don't jump focus ahead of the moved content.
	if (retirement) retire(c, retirement, null, explicit && !entry.unpin);
}

export function remove(c: PanelCtx, id: string, restoreFocus = true) {
	const entry = c.snapshot.entries.find(item => item.id === id);
	if (!entry) return;
	if (c.usedEntry === id) c.usedEntry = null;
	finishMotion(c);
	const key = entryKey(entry);
	c.attachedIntents.delete(key);
	if (!entry.identity || !c.layout.entries.some(item => sameIdentity(item.id, entry.identity!))) {
		c.recent = c.recent.filter(item => item !== key); c.order = c.order.filter(item => item !== key);
	}
	const remaining = c.snapshot.entries.filter(item => item.id !== id);
	const active = c.snapshot.active === id ? activeFor(c, remaining) : c.snapshot.active;
	const only = c.snapshot.entries.length === 1;
	const retirement = captureRetirement(c, entry, { chromeChanges: true, includeHeader: true, wholeRegion: only, includeReveal: !c.snapshot.visible && only,
		retireTabsExcept: c.snapshot.active === id ? active : undefined });
	if (!remaining.length && !c.layout.entries.length) c.wantsVisible = false;
	publish(c, remaining, active, c.wantsVisible);
	retire(c, retirement, entry.opener, restoreFocus && currentPage(c));
}

export function forgetIntent(c: PanelCtx, identity: PanelIdentity, bothPlacements = false) {
	if (!currentPage(c)) return;
	savedMutation(c, previous => {
		const next = forget(previous, identity);
		return bothPlacements ? { ...next, floating: next.floating?.filter(entry => !sameIdentity(entry.id, identity)) } : next;
	});
	const key = panelIdentityKey(identity), attempt = c.attempts.get(key);
	c.attempts.delete(key);
	// Retire the live root before aborting its content; focus and picker
	// ownership must be captured while the root is still connected.
	const entry = c.snapshot.entries.find(item => entryKey(item) === key);
	if (entry) remove(c, entry.id);
	attempt?.controller.abort();
	c.order = c.order.filter(item => item !== key); c.recent = c.recent.filter(item => item !== key);
}
