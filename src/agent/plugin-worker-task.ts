import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import type { PluginTaskRecordStore } from "../core/ports.ts";
import type { PluginCallPurpose, PluginModelSpec } from "../core/plugin-agents.ts";
import type { PluginInferenceOptions } from "../core/plugins.ts";
import type { PluginTaskError, PluginTaskRecord, PluginTaskSnapshot, PluginWorkerDefinition } from "../core/plugin-workers.ts";
import { isRestoreSwapping } from "../core/restore-gate.ts";
import type { PiEngine } from "./models.ts";
import type { RunAcpBinary } from "./antigravity/acp-agent.ts";

/** Host observability only: never project prompts, inputs, transcripts or results. */
export type PluginWorkerActivityMetadata = Pick<PluginTaskRecord,
	"id" | "definitionId" | "status" | "createdAt" | "updatedAt" | "activity" | "model" | "usage">;

export interface PluginWorkerServiceDeps {
	store: PluginTaskRecordStore;
	/** Host-only offline transport fixture. */
	runAcp?: RunAcpBinary;
	engineFor(model: PluginModelSpec, purpose: PluginCallPurpose, options?: PluginInferenceOptions): PiEngine | Promise<PiEngine>;
	onUsage?: (model: PluginModelSpec, usage: Usage) => void;
	signal?: AbortSignal;
	onChange?: (metadata: PluginWorkerActivityMetadata) => void;
}

export interface Task {
	record: PluginTaskRecord;
	controller: AbortController;
	listeners: Set<(snapshot: PluginTaskSnapshot) => void>;
	waiters: Set<() => void>;
	partial?: AssistantMessage;
	timer?: ReturnType<typeof setTimeout>;
	flush?: ReturnType<typeof setTimeout>;
	notifying?: boolean;
	poisoned?: Error;
	closed?: boolean;
	/** A native accepted result is already durable, but its aggregate usage
	 * may arrive while the prompt is still retiring. */
	nativeRunning?: boolean;
	activityRecord?: PluginTaskRecord;
}

/** Everything one service instance owns; every task operation takes it explicitly. */
export interface Host {
	readonly deps: PluginWorkerServiceDeps;
	readonly definitions: Map<string, PluginWorkerDefinition>;
	readonly tasks: Map<string, Task>;
	disposed: boolean;
	acceptanceError?: Error;
}

export const clone = <T>(value: T): T => structuredClone(value);
export const terminal = (r: PluginTaskRecord) => r.status !== "queued" && r.status !== "running";
export const text = (error: unknown) => error instanceof Error ? error.message : String(error);
export const TIMEOUT_ERROR: PluginTaskError = { code: "timeout", message: "Worker task timed out" };
export const expired = (t: Task) => t.record.timeoutMs !== undefined && Date.now() - Date.parse(t.record.createdAt) >= t.record.timeoutMs;
export const newTask = (record: PluginTaskRecord): Task => ({ record, controller: new AbortController(), listeners: new Set(), waiters: new Set() });
export const snapshot = (t: Task): PluginTaskSnapshot => clone({ ...t.record, ...(t.partial ? { partial: t.partial } : {}) });

export function open(h: Host): void {
	if (h.acceptanceError) throw h.acceptanceError;
	if (h.disposed || h.deps.signal?.aborted) throw new Error("Plugin workers are disabled or disposed");
}

export function clearTimer(t: Task, key: "timer" | "flush"): void {
	if (t[key]) clearTimeout(t[key]);
	t[key] = undefined;
}

const wake = (t: Task) => { for (const listener of [...t.waiters]) listener(); };

function reportActivity(h: Host, t: Task): void {
	if (h.disposed || t.activityRecord === t.record) return;
	t.activityRecord = t.record;
	const { id, definitionId, status, createdAt, updatedAt, activity, model, usage } = t.record;
	try { h.deps.onChange?.(clone({ id, definitionId, status, createdAt, updatedAt, activity, model, usage })); } catch { /* Observe only. */ }
}

function deliver(h: Host, t: Task): void {
	t.notifying = false;
	if (h.disposed) return;
	for (const listener of [...t.listeners]) { try { listener(snapshot(t)); } catch { /* Views do not own execution. */ } }
}

export function notify(h: Host, t: Task): void {
	clearTimer(t, "flush");
	wake(t);
	reportActivity(h, t);
	if (h.disposed || t.notifying) return;
	t.notifying = true;
	queueMicrotask(() => deliver(h, t));
}

/** A successful result is authoritative: a later checkpoint failure never replaces it. */
function uncertainSuccess(h: Host, next: PluginTaskRecord): boolean {
	if (next.status !== "succeeded") return false;
	try { return h.deps.store.get(next.id)?.status === "succeeded"; } catch { return true; }
}

function failStorage(h: Host, t: Task, next: PluginTaskRecord, error: unknown): never {
	const poisoned = new Error(`Plugin task storage failed: ${text(error)}`);
	t.poisoned = poisoned;
	t.controller.abort();
	if (!uncertainSuccess(h, next) && !terminal(t.record)) {
		const failed: PluginTaskRecord = { ...t.record, status: "failed", completedAt: new Date().toISOString(), error: { code: "storage_error", message: poisoned.message } };
		try { h.deps.store.save(clone(failed)); t.record = failed; } catch { /* wait rejects, rather than inventing a durable terminal state. */ }
	}
	notify(h, t);
	throw poisoned;
}

export function commit(h: Host, t: Task, record: PluginTaskRecord): void {
	if (h.disposed || t.closed) throw new Error("Task writer is closed");
	if (isRestoreSwapping()) throw new Error("Restore swap in progress");
	if (t.poisoned) throw t.poisoned;
	const next = clone({ ...record, updatedAt: new Date().toISOString() });
	try { h.deps.store.save(next); } catch (error) { failStorage(h, t, next, error); }
	t.record = next;
	if (terminal(next)) clearTimer(t, "timer");
	notify(h, t);
}

export function finish(h: Host, t: Task, status: "failed" | "cancelled" | "interrupted", error: PluginTaskError): void {
	if (terminal(t.record)) return;
	commit(h, t, { ...t.record, status, error, completedAt: new Date().toISOString() });
	t.controller.abort();
	t.partial = undefined;
}
