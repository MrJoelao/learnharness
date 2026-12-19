import { randomUUID } from "node:crypto";
import { Value } from "typebox/value";
import { ANTIGRAVITY_PROVIDER } from "../antigravity/constants.ts";
import { verifyAcpExternalInputOccurrence } from "../antigravity/acp-agent.ts";
import { QUESTION_TOOLS } from "../../core/pending.ts";
import type { PluginAgentDefinition } from "../../core/plugin-agents.ts";
import { canonicalHistory } from "./history.ts";
import type { ServiceState, Session } from "./shared.ts";

const unresolved = "The saved external input is not a settled, verifiable occurrence.";

/** Read-only checks of a session's native (Antigravity) continuation authority
 * against the stored record and the currently registered definition. */
export function createAuthority(state: ServiceState) {
	const { deps, definitions } = state;
	const assertCurrentRecord = (s: Session) => {
		if (JSON.stringify(deps.store.get(s.record.id)) !== JSON.stringify(s.record)) throw new Error("Plugin agent record changed or was removed");
	};
	// Record IDs are local to their store, including records copied between
	// plugins. Ephemeral native authority belongs only to this service instance.
	const nativeNamespace = randomUUID();
	const nativeSessionKey = (s: Session) => `plugin-agent:${nativeNamespace}:${s.record.id}`;
	const nativeOwner = (s: Session) => JSON.stringify(["plugin-agent", deps.store.resumeNamespace, s.record.definitionId, s.record.id]);
	const nativeHistory = (s: Session) => !!s.record.antigravityResume || s.record.messages.some(message => message.role === "assistant" && message.provider === ANTIGRAVITY_PROVIDER);
	const nativePending = (s: Session) => {
		if (!s.record.pending.length) return false;
		const pose = s.record.messages.findLast(message => message.role === "assistant" && message.stopReason === "toolUse");
		return pose?.role === "assistant" && pose.provider === ANTIGRAVITY_PROVIDER;
	};
	const currentRecordError = (s: Session): string | undefined => {
		try { assertCurrentRecord(s); } catch { return "Plugin agent record changed or was removed"; }
	};
	const inputToolNames = (d: PluginAgentDefinition) => (d.tools ?? []).filter(tool => tool.kind === "input" && !QUESTION_TOOLS.some(name => name === tool.name)).map(tool => tool.name);
	const pendingAuthorityError = (s: Session, d: PluginAgentDefinition): string | undefined => {
		if (d.model.provider !== ANTIGRAVITY_PROVIDER) return nativePending(s) ? "Native external input cannot change providers" : undefined;
		const pending = s.record.pending[0];
		const messages = canonicalHistory(s.record.messages);
		const unawaited = s.record.status !== "waiting" || s.record.error !== undefined || s.record.pending.length !== 1;
		if (unawaited || !pending || messages.at(-1)?.role !== "assistant"
			|| !verifyAcpExternalInputOccurrence(messages, inputToolNames(d), pending)) return unresolved;
		const tool = d.tools?.find(tool => tool.kind === "input" && tool.name === pending.toolName);
		try { if (tool && Value.Check(tool.parameters, pending.input)) return; }
		catch { /* An unreadable current declaration cannot validate the saved input. */ }
		return unresolved;
	};
	const requirePendingAuthority = (s: Session, d: PluginAgentDefinition) => {
		assertCurrentRecord(s);
		const error = pendingAuthorityError(s, d);
		if (error) throw new Error(error);
	};
	const snapshotAuthorityError = (s: Session): string | undefined => {
		const d = definitions.get(s.record.definitionId);
		if (d?.model.provider !== ANTIGRAVITY_PROVIDER && !(nativeHistory(s) && !d) && !nativePending(s)) return;
		const stale = currentRecordError(s);
		if (stale) return stale;
		if (!d) return `Plugin agent definition unavailable: ${s.record.definitionId}`;
		// Cached metadata and resume compatibility affect the next admission,
		// not whether a persisted output or an exact waiting input exists.
		if (s.record.status === "waiting") {
			const failure = pendingAuthorityError(s, d);
			return failure && (s.record.error ?? failure);
		}
		if (s.record.pending.length) return unresolved;
	};
	return { assertCurrentRecord, nativeSessionKey, nativeOwner, nativeHistory, nativePending, currentRecordError, inputToolNames, requirePendingAuthority, snapshotAuthorityError };
}
export type Authority = ReturnType<typeof createAuthority>;
