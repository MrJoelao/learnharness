import { panelIdentityKey, type PanelIntent } from "../right-panel-layout";
import { publish } from "./publish";
import { currentPage, rememberIntent } from "./saved";
import { activeFor, attach, forgetIntent, select } from "./selection";
import { entryKey, sameIdentity, type PanelCtx, type PanelOpening } from "./types";

function createOpening(c: PanelCtx, key: string, intent: PanelIntent, controller: AbortController, explicit: boolean, signal: AbortSignal | undefined): PanelOpening {
	const lifetime = c.pageLifetime;
	const live = () => c.attempts.get(key)?.opening === opening && c.pageLifetime === lifetime && currentPage(c) && !signal?.aborted;
	const opening: PanelOpening = {
		signal: controller.signal, intent, explicit,
		attach(entry) {
			if (!live() || controller.signal.aborted) return;
			c.attachedIntents.set(key, intent);
			attach(c, { ...entry, identity: intent.id }, explicit);
		},
		fail() {
			if (!live() || controller.signal.aborted) return;
			c.attempts.get(key)!.failed = true;
			controller.abort();
		},
		dispose() { if (live()) forgetIntent(c, intent.id); },
	};
	return opening;
}

/** Start one mount attempt per exact page and source generation. Failed
 * attempts retain intent but don't retry on unrelated store publishes. */
export function requestRemembered(c: PanelCtx, intent: PanelIntent, generation: object, mount: (opening: PanelOpening) => void, signal?: AbortSignal, explicit = false): { dispose(): void } {
	const inert = { dispose() {} };
	if (!currentPage(c) || signal?.aborted) return inert;
	const key = panelIdentityKey(intent.id);
	if (!explicit && !c.layout.entries.some(entry => sameIdentity(entry.id, intent.id))) return inert;
	const previous = c.attempts.get(key);
	if (explicit) {
		rememberIntent(c, intent);
		const entry = c.snapshot.entries.find(item => entryKey(item) === key);
		if (entry) select(c, entry.id);
	} else if (!previous && c.snapshot.entries.some(item => entryKey(item) === key)) return inert;
	if (previous?.generation === generation && (!explicit || !previous.failed && !previous.controller.signal.aborted)) {
		if (explicit) publish(c, c.snapshot.entries, activeFor(c, c.snapshot.entries), c.wantsVisible);
		return previous.opening;
	}
	if (previous) { c.attempts.delete(key); previous.controller.abort(); }
	const controller = new AbortController();
	const abort = () => controller.abort();
	signal?.addEventListener("abort", abort, { once: true });
	controller.signal.addEventListener("abort", () => signal?.removeEventListener("abort", abort), { once: true });
	const opening = createOpening(c, key, intent, controller, explicit, signal);
	c.attempts.set(key, { generation, controller, opening, failed: false });
	try { mount(opening); }
	catch (error) { opening.fail(); throw error; }
	return opening;
}
