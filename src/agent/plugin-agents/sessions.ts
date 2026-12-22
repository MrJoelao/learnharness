import { randomUUID } from "node:crypto";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { closeLiveAcpSession } from "../antigravity/acp-agent.ts";
import { sameAntigravityResume, type StoredPluginAgentRecord } from "../../core/antigravity-resume.ts";
import type { PluginAgentSnapshot } from "../../core/plugin-agents.ts";
import type { Authority } from "./authority.ts";
import { assertNotRestoring, clone, errorText, identifier, type ServiceState, type Session } from "./shared.ts";

/** Session lifecycle: lookup, persistence (commit), change notification, cancellation. */
export function createSessionOps(state: ServiceState, authority: Authority) {
	const { deps, definitions, sessions } = state;
	const open = () => { if (state.disposed || deps.signal?.aborted) throw new Error("Plugin agent service unavailable: disposed or disabled"); };
	const snapshot = (s: Session): PluginAgentSnapshot => {
		const { antigravityResume: _native, ...record } = s.record;
		const error = (record.status === "idle" || record.status === "waiting") ? authority.snapshotAuthorityError(s) : undefined;
		return clone({ ...record, ...(error ? { status: "error" as const, error } : {}), ...(s.partial ? { partial: s.partial } : {}) });
	};
	const notify = (s: Session) => {
		if (s.timer) clearTimeout(s.timer);
		s.timer = undefined;
		if (state.disposed || s.notifyQueued) return;
		s.notifyQueued = true;
		queueMicrotask(() => {
			s.notifyQueued = false;
			if (state.disposed) return;
			for (const listener of [...s.listeners]) {
				try { listener(snapshot(s)); } catch { /* Views cannot fail a managed run. */ }
			}
			try { deps.onChange?.(); } catch { /* Notification is not persistence. */ }
		});
	};
	const commit = (s: Session, next: StoredPluginAgentRecord, options?: { touch?: boolean; nativeAdmission?: boolean }) => {
		if (state.disposed) throw new Error("Plugin agent service disposed");
		assertNotRestoring();
		if (s.poisoned) throw s.poisoned;
		const record = clone({ ...next, updatedAt: options?.touch === false ? s.record.updatedAt : new Date().toISOString() });
		try {
			// An ordinary session is a single writer over its loaded record. Only
			// a native run or reference depends on the exact current disk state.
			if (sessions.has(s.record.id) && (options?.nativeAdmission || s.run?.native || s.record.antigravityResume || record.antigravityResume)) authority.assertCurrentRecord(s);
			deps.store.save(record);
		}
		catch (error) {
			s.poisoned = new Error(`Plugin agent persistence failed: ${errorText(error)}`);
			s.run?.controller.abort();
			s.run?.agent?.abort();
			// Never install uncommitted accepted IDs, inputs, or successful results.
			s.record = { ...s.record, status: "error", error: s.poisoned.message };
			notify(s);
			throw s.poisoned;
		}
		s.record = record;
		notify(s);
	};
	/** Load persisted sessions; one that was running is marked interrupted. */
	const restore = () => {
		for (const loaded of deps.store.list()) {
			identifier(loaded.id, "session id");
			identifier(loaded.definitionId, "definition id");
			if (sessions.has(loaded.id)) throw new Error(`Duplicate plugin agent session: ${loaded.id}`);
			const s: Session = { record: clone(loaded), listeners: new Set() };
			sessions.set(loaded.id, s);
			if (loaded.status === "running") commit(s, { ...loaded, status: "interrupted", error: "Run interrupted by restart; tools were not replayed" });
		}
	};
	const session = (id: string): Session => {
		identifier(id, "session id");
		const s = sessions.get(id);
		if (!s) throw new Error(`Plugin agent session not found: ${id}`);
		return s;
	};
	const definition = (s: Session) => {
		const d = definitions.get(s.record.definitionId);
		if (!d) throw new Error(`Plugin agent definition unavailable: ${s.record.definitionId}`);
		return d;
	};
	/** Create, persist and register a new idle session. */
	const add = (definitionId: string, messages: AgentMessage[]) => {
		const now = new Date().toISOString();
		const s: Session = { listeners: new Set(), record: { version: 1, id: randomUUID(), definitionId,
			createdAt: now, updatedAt: now, messages, pending: [], status: "idle", acceptedInputs: [] } };
		commit(s, s.record);
		sessions.set(s.record.id, s);
		return snapshot(s);
	};
	const retireNative = (s: Session) => { void closeLiveAcpSession(authority.nativeSessionKey(s)); };
	const clearResume = (s: Session, expected = s.record.antigravityResume) => {
		authority.assertCurrentRecord(s);
		if (!sameAntigravityResume(s.record.antigravityResume, expected)) throw new Error("Native plugin resume reference changed");
		if (s.record.antigravityResume) commit(s, { ...s.record, antigravityResume: undefined }, { touch: false });
	};
	const cancel = (s: Session) => {
		const run = s.run;
		if (!run || run.cancelled) return;
		run.cancelled = true;
		run.controller.abort();
		run.agent?.abort();
		retireNative(s);
		s.partial = undefined;
		if (run.staged && !run.staged.committed) {
			// This run never owned the saved answer. Do not poison the existing
			// waiting occurrence or consume the request ID on a local Stop.
			run.staged.reject(new Error("Run cancelled"));
			notify(s);
			return;
		}
		commit(s, { ...s.record, status: s.record.pending.length ? "waiting" : "interrupted", error: "Run cancelled" });
	};
	return { open, snapshot, notify, commit, restore, session, definition, add, retireNative, clearResume, cancel };
}
export type SessionOps = ReturnType<typeof createSessionOps>;
