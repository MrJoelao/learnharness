import type { PluginAgentService } from "../core/plugin-agents.ts";
import { registerActiveWorkProbe } from "../core/restore-gate.ts";
import { ANTIGRAVITY_PROVIDER } from "./antigravity/constants.ts";
import { createAuthority } from "./plugin-agents/authority.ts";
import { createConversation } from "./plugin-agents/conversation.ts";
import { copyDefinition } from "./plugin-agents/definitions.ts";
import { historyPrefix } from "./plugin-agents/history.ts";
import { createLauncher, hasActivePluginAgents } from "./plugin-agents/launch.ts";
import { createSessionOps } from "./plugin-agents/sessions.ts";
import { assertNotRestoring, identifier, type PluginAgentServiceDeps, type ServiceState } from "./plugin-agents/shared.ts";

export type { PluginAgentRecordStore } from "../core/ports.ts";
export type { PluginAgentServiceDeps } from "./plugin-agents/shared.ts";
export { hasActivePluginAgents };
registerActiveWorkProbe("plugin-agents", hasActivePluginAgents);

/** Native pi 1.4 Agent orchestration, independent of any transport or view.
 * run() only retries an existing runnable input; starting a task requires send().
 * No tools are replayed after restart, and no input-tool placeholders persist.
 * dispose requests cooperative cancellation; it does not wait for uncooperative
 * plugin code, and such code is prevented from making late managed writes.
 *
 * The service is composed from parts sharing one mutable ServiceState:
 * authority (native continuation checks), sessions (lifecycle and persistence),
 * launcher (one agent run) and conversation (send, answer, run). */
export function createPluginAgentService(deps: PluginAgentServiceDeps): PluginAgentService {
	const state: ServiceState = { deps, definitions: new Map(), sessions: new Map(), disposed: false };
	const { definitions, sessions } = state;
	const authority = createAuthority(state);
	const ops = createSessionOps(state, authority);
	ops.restore();
	const { open, snapshot, notify, commit, session, add, retireNative, clearResume, cancel } = ops;
	const launch = createLauncher(state, authority, ops);
	const service: PluginAgentService = {
		...createConversation(authority, ops, launch),
		register(input) {
			open();
			identifier(input.id, "definition id");
			if (definitions.has(input.id)) throw new Error(`Plugin agent definition already registered: ${input.id}`);
			const d = copyDefinition(input);
			definitions.set(d.id, d);
			for (const s of sessions.values()) if (s.record.definitionId === d.id && (d.model.provider === ANTIGRAVITY_PROVIDER || authority.nativeHistory(s))) notify(s);
			return () => {
				if (definitions.get(d.id) !== d) return;
				definitions.delete(d.id);
				for (const s of sessions.values()) if (s.record.definitionId === d.id) { cancel(s); retireNative(s); if (s.record.antigravityResume && !authority.currentRecordError(s)) clearResume(s); if (d.model.provider === ANTIGRAVITY_PROVIDER || authority.nativeHistory(s)) notify(s); }
			};
		},
		create(definitionId) {
			open(); assertNotRestoring(); identifier(definitionId, "definition id");
			if (!definitions.has(definitionId)) throw new Error(`Plugin agent definition unavailable: ${definitionId}`);
			return add(definitionId, []);
		},
		list() { open(); return [...sessions.values()].map(snapshot); },
		get(id) { open(); return snapshot(session(id)); },
		fork(id, options) {
			open(); assertNotRestoring();
			const source = session(id);
			identifier(options?.definitionId, "definition id");
			if (!definitions.has(options.definitionId)) throw new Error(`Plugin agent definition unavailable: ${options.definitionId}`);
			const messages = historyPrefix(source.record.messages, options.messageCount);
			return add(options.definitionId, messages);
		},
		rewind(id, messageCount) {
			open(); assertNotRestoring();
			const s = session(id);
			if (s.poisoned) throw s.poisoned;
			if (s.run) throw new Error("Plugin agent session is busy");
			const messages = historyPrefix(s.record.messages, messageCount);
			commit(s, { ...s.record, messages, pending: [], status: "idle", error: undefined });
			return snapshot(s);
		},
		abort(id) { open(); cancel(session(id)); },
		delete(id) {
			open(); assertNotRestoring();
			const s = session(id);
			deps.store.delete(id);
			sessions.delete(id);
			// A poisoned session fails every later commit, so a settling run cannot recreate the file.
			s.poisoned = new Error(`Plugin agent session deleted: ${id}`);
			if (s.run && !s.run.cancelled) {
				s.run.cancelled = true;
				s.run.controller.abort();
				s.run.agent?.abort();
			}
			if (s.timer) clearTimeout(s.timer);
			s.partial = undefined;
			s.listeners.clear();
			try { deps.onChange?.(); } catch { /* Notification is not persistence. */ }
		},
		subscribe(id, listener) {
			open(); const s = session(id);
			s.listeners.add(listener);
			try { listener(snapshot(s)); } catch (error) { s.listeners.delete(listener); throw error; }
			return () => { s.listeners.delete(listener); };
		},
		async dispose() {
			if (state.disposed) return;
			let failure: unknown;
			for (const s of sessions.values()) {
				try { cancel(s); } catch (error) { failure ??= error; }
				retireNative(s);
				if (s.timer) clearTimeout(s.timer);
				s.listeners.clear();
			}
			state.disposed = true;
			definitions.clear();
			deps.signal?.removeEventListener("abort", disabled);
			if (failure) throw failure;
		},
	};
	const disabled = () => { void service.dispose().catch(() => { /* Writes failed closed; no further work is allowed. */ }); };
	deps.signal?.addEventListener("abort", disabled, { once: true });
	if (deps.signal?.aborted) disabled();
	return service;
}
