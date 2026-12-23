import { panelIdentityKey, type PanelIdentity, type PanelIntent } from "../right-panel-layout";
import { float, forget, rememberIntent, savedMutation } from "./saved";
import { attach, remove } from "./selection";
import type { PanelCtx, RightPanelEntry } from "./types";

export const canPresentPin = (c: PanelCtx, signal: AbortSignal) =>
	c.pageLifetime === signal && !signal.aborted && c.region.isConnected && !c.narrow;

export function attachPin(c: PanelCtx, entry: RightPanelEntry & { unpin(): void }, signal: AbortSignal, move: () => boolean, intent?: PanelIntent) {
	if (!canPresentPin(c, signal) || !c.region.contains(entry.root)) return false;
	// Moving a connected widget may throw. Do not select, reveal, finish
	// motion, or retire the previous tab until the move has succeeded.
	if (!move() || c.pageLifetime !== signal || signal.aborted || !c.region.contains(entry.root)) return false;
	if (intent) {
		rememberIntent(c, intent);
		c.attachedIntents.set(panelIdentityKey(intent.id), intent);
	}
	attach(c, intent ? { ...entry, identity: intent.id } : entry, true);
	return true;
}

export function releasePin(c: PanelCtx, id: string, identity?: PanelIdentity, floating?: PanelIntent) {
	if (floating) savedMutation(c, previous => float(previous, floating));
	else if (identity) savedMutation(c, previous => forget(previous, identity));
	remove(c, id, false);
}
