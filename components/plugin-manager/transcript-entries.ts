import type { PluginSurfaceTarget, PluginTranscriptEntry, PluginTranscriptEntryAction, PluginTranscriptEntryActionRegistration, PluginTranscriptEntryButton } from "@/src/core";
import { normalizePluginIcon } from "../../src/core/index.ts";
import type {
	TranscriptEntryActionAvailability, TranscriptEntryActionOrigin, TranscriptEntryActionRegistration, TranscriptEntryActionTarget,
} from "../plugin-manager.ts";
import { findCurrentSurfaceBoundary, findSurfaceBoundary, type SurfaceBoundary } from "../plugin-surface-targets.ts";
import type { Lifecycle } from "./lifecycle.ts";
import type { ActivationOwner } from "./owner.ts";
import { isRouteSafeId } from "./validation.ts";

interface ActionState {
	readonly action: Readonly<PluginTranscriptEntryAction>;
	readonly signal: AbortSignal;
	readonly busy: WeakSet<AbortSignal>;
	notify(entryId?: string): void;
}

const inert: PluginTranscriptEntryActionRegistration = { refresh() {}, dispose() {} };

function message(error: unknown): string {
	try {
		const detail = error instanceof Error ? error.message : String(error);
		return typeof detail === "string" ? detail : "Unknown plugin error";
	} catch { return "Unknown plugin error"; }
}

function copyEntry({ id, sessionId, kind, author, streaming }: PluginTranscriptEntry): PluginTranscriptEntry {
	return Object.freeze({ id, sessionId, kind, ...(author === undefined ? {} : { author }), streaming });
}

function sameEntry(entry: PluginTranscriptEntry, other: PluginTranscriptEntry | undefined): boolean {
	return !!other && entry.id === other.id && entry.sessionId === other.sessionId && entry.kind === other.kind && entry.author === other.author && entry.streaming === other.streaming;
}

function createState(action: Readonly<PluginTranscriptEntryAction>, signal: AbortSignal) {
	const listeners = new Map<string, Set<() => void>>();
	signal.addEventListener("abort", () => listeners.clear(), { once: true });
	const state: ActionState = {
		action, signal, busy: new WeakSet(),
		notify(entryId) {
			if (signal.aborted) return;
			const selected = entryId === undefined ? [...listeners.values()].flatMap(set => [...set]) : [...(listeners.get(entryId) ?? [])];
			for (const listener of selected) { if (!signal.aborted) listener(); }
		},
	};
	const subscribe = (entryId: string, listener: () => void) => {
		if (signal.aborted) return () => {};
		const group = listeners.get(entryId) ?? new Set();
		listeners.set(entryId, group);
		group.add(listener);
		return () => {
			if (listeners.get(entryId) !== group) return;
			group.delete(listener);
			if (!group.size) listeners.delete(entryId);
		};
	};
	return { state, subscribe };
}

function readButton(action: Readonly<PluginTranscriptEntryAction>, entry: PluginTranscriptEntry): PluginTranscriptEntryButton | null {
	const result: unknown = action.button(entry);
	if (result === null) return null;
	if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("button must return a labeled button or null");
	if ("then" in result && typeof result.then === "function") {
		void Promise.resolve(result).catch(() => {});
		throw new Error("button must return synchronously");
	}
	const { label, icon, disabled } = result as Partial<PluginTranscriptEntryButton>;
	if (typeof label !== "string" || !label.trim()) throw new Error("button label must not be blank");
	if (disabled !== undefined && typeof disabled !== "boolean") throw new Error("button disabled must be a boolean");
	return { label, icon: normalizePluginIcon(icon), disabled };
}

/** Plugin actions on committed transcript entries, for one manager window. */
export class TranscriptEntryActions {
	private states = new WeakMap<TranscriptEntryActionRegistration, ActionState>();
	private predicateErrors = new WeakSet<TranscriptEntryActionRegistration>();
	private serial = 0;
	constructor(private readonly owner: ActivationOwner, private readonly lifeOf: (pluginId: string) => Lifecycle | undefined) {}

	register(life: Lifecycle, definition: PluginTranscriptEntryAction): PluginTranscriptEntryActionRegistration {
		if (!this.owner.current(life)) return inert;
		const { id, button, run } = definition ?? {};
		if (!isRouteSafeId(id)) throw new Error("Plugin transcript entry action id must be a route-safe string");
		if (typeof button !== "function" || typeof run !== "function") throw new Error("Plugin transcript entry action needs button and run callbacks");
		const action = Object.freeze({ id, button: button.bind(definition), run: run.bind(definition) });
		if (!this.owner.current(life)) return inert;
		if (life.transcriptEntryActions.has(id)) throw new Error(`Duplicate plugin transcript entry action: ${id}`);
		const controller = new AbortController();
		const { state, subscribe } = createState(action, AbortSignal.any([controller.signal, life.controller.signal]));
		const registration: TranscriptEntryActionRegistration = Object.freeze({
			key: `plugin/${life.id}/${id}/${++this.serial}`, pluginId: life.id, subscribe,
		});
		this.states.set(registration, state);
		life.transcriptEntryActions.set(id, registration);
		this.owner.publish();
		const registered = () => this.owner.current(life) && life.transcriptEntryActions.get(id) === registration;
		return Object.freeze({
			refresh: (entryId?: string) => { if (registered()) state.notify(entryId); },
			dispose: () => {
				if (!registered()) return;
				life.transcriptEntryActions.delete(id);
				controller.abort();
				this.owner.publish();
			},
		});
	}

	private ownerOf(registration: TranscriptEntryActionRegistration, state: ActionState): Lifecycle | undefined {
		const life = this.lifeOf(registration.pluginId);
		return life?.phase === "active" && this.owner.current(life) && !state.signal.aborted && life.transcriptEntryActions.get(state.action.id) === registration ? life : undefined;
	}

	private boundary(target: TranscriptEntryActionTarget): SurfaceBoundary | undefined {
		if (target.signal.aborted || this.owner.host.pathname() !== `/chat/${encodeURIComponent(target.sessionId)}`) return;
		const boundary = findSurfaceBoundary(target.surfaceTarget);
		return boundary && findCurrentSurfaceBoundary(boundary.body.ownerDocument) === boundary ? boundary : undefined;
	}

	private button(registration: TranscriptEntryActionRegistration, state: ActionState, entry: PluginTranscriptEntry): PluginTranscriptEntryButton | null {
		try {
			return readButton(state.action, entry);
		} catch (error) {
			// Predicates can run during render; don't publish recursively or let an
			// old generation's callback failure overwrite its replacement.
			if (!this.predicateErrors.has(registration)) {
				this.predicateErrors.add(registration);
				queueMicrotask(() => {
					const life = this.ownerOf(registration, state);
					if (!life) return;
					const failure = `Transcript entry action ${state.action.id}: ${message(error)}`;
					// Reading a plugin error's message can itself replace its owner.
					if (this.ownerOf(registration, state) === life) this.owner.report(life, failure);
				});
			}
			return null;
		}
	}

	availability(registration: TranscriptEntryActionRegistration, target: TranscriptEntryActionTarget, entry: PluginTranscriptEntry): TranscriptEntryActionAvailability | null {
		const state = this.states.get(registration);
		if (!state || !this.ownerOf(registration, state) || !this.boundary(target) ||
			entry.id !== target.id || entry.sessionId !== target.sessionId) return null;
		const button = this.button(registration, state, copyEntry(entry));
		return button && this.ownerOf(registration, state) && this.boundary(target)
			? { ...button, busy: state.busy.has(target.signal) } : null;
	}

	tryRun(registration: TranscriptEntryActionRegistration, target: TranscriptEntryActionTarget, origin: TranscriptEntryActionOrigin): boolean {
		const state = this.states.get(registration);
		if (!state || state.busy.has(target.signal)) return false;
		const life = this.ownerOf(registration, state);
		const boundary = this.boundary(target);
		if (!life || !boundary) return false;
		const current = () => this.ownerOf(registration, state) === life && this.boundary(target) === boundary;
		const report = (error: unknown) => {
			if (!current()) return;
			const failure = message(error);
			if (current()) this.owner.report(life, failure);
		};
		let accepted = false, inFlight = false;
		const finish = () => {
			if (state.busy.delete(target.signal) && accepted && current()) state.notify(target.id);
		};
		// Claim before processing the predicate to prevent synchronous re-entry.
		state.busy.add(target.signal);
		try {
			const input = this.runInput(registration, state, target, origin, boundary, current);
			if (!input) return false;
			const signal = AbortSignal.any([state.signal, boundary.signal, target.signal]);
			accepted = true;
			const result = state.action.run(Object.freeze({ ...input, surfaceTarget: boundary.target, signal }));
			if (result !== undefined) {
				inFlight = true;
				void Promise.resolve(result).then(finish, error => { report(error); finish(); });
				if (current()) state.notify(target.id);
			}
		} catch (error) { report(error); }
		finally { if (!inFlight) finish(); }
		return accepted;
	}

	/** Rereads the entry around every plugin or DOM callback, so nothing retargets. */
	private runInput(registration: TranscriptEntryActionRegistration, state: ActionState, target: TranscriptEntryActionTarget, origin: TranscriptEntryActionOrigin,
		boundary: SurfaceBoundary, current: () => boolean): { entry: PluginTranscriptEntry; text?: string; } | undefined {
		if (!origin.isEligible(boundary)) return;
		const latest = target.readEntry();
		if (!latest || latest.id !== target.id || latest.sessionId !== target.sessionId) return;
		const entry = copyEntry(latest);
		const button = this.button(registration, state, entry);
		if (!button || button.disabled || !current() || !origin.isEligible(boundary)) return;
		const text = origin.readText?.();
		if (!current() || !sameEntry(entry, target.readEntry()) || !origin.isEligible(boundary)) return;
		return { entry, ...(typeof text === "string" ? { text } : {}) };
	}
}
