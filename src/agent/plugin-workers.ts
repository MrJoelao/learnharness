import { randomUUID } from "node:crypto";
import type { PluginTaskOutcome, PluginTaskRecord, PluginTaskSnapshot, PluginWorkerDefinition, PluginWorkerService, PluginWorkerStartOptions } from "../core/plugin-workers.ts";
import { validatePluginSchema } from "../core/plugin-validation.ts";
import { isRestoreSwapping } from "../core/restore-gate.ts";
import { acceptedOptions, canonical, id } from "./plugin-worker-input.ts";
import { execute } from "./plugin-worker-run.ts";
import { type Host, type PluginWorkerServiceDeps, type Task, TIMEOUT_ERROR, clearTimer, clone, expired, finish, newTask, notify, open, snapshot, terminal, text } from "./plugin-worker-task.ts";

export type { PluginWorkerActivityMetadata, PluginWorkerServiceDeps } from "./plugin-worker-task.ts";

const MAX_TIMER_MS = 2147483647;

function restorePersisted(h: Host): void {
	for (const loaded of h.deps.store.list()) {
		id(loaded.id, "task id"); id(loaded.definitionId, "worker id");
		if (typeof loaded.requestId !== "string" || !loaded.requestId.length) throw new Error("Invalid persisted worker requestId");
		if (h.tasks.has(loaded.id) || [...h.tasks.values()].some(t => t.record.requestId === loaded.requestId)) throw new Error("Duplicate persisted task identity");
		const t = newTask(clone(loaded));
		h.tasks.set(loaded.id, t);
		if (!terminal(loaded)) finish(h, t, "interrupted", { code: "interrupted", message: "Task interrupted by restart; no work was replayed" });
	}
}

function task(h: Host, key: string): Task {
	id(key, "task id");
	const t = h.tasks.get(key);
	if (!t) throw new Error(`Plugin task not found: ${key}`);
	return t;
}

function outcome(t: Task): PluginTaskOutcome {
	const r = t.record;
	if (r.status === "succeeded") return { id: r.id, status: r.status, result: clone(r.result) };
	if (r.status === "failed" || r.status === "cancelled" || r.status === "interrupted") return { id: r.id, status: r.status, error: clone(r.error!) };
	throw new Error("Task has not settled");
}

function registerWorker(h: Host, input: PluginWorkerDefinition): () => void {
	open(h); id(input.id, "worker id");
	if (h.definitions.has(input.id)) throw new Error(`Worker already registered: ${input.id}`);
	if (typeof input.instructions !== "string" || (input.tools !== undefined && typeof input.tools !== "function") || (input.validateResult !== undefined && typeof input.validateResult !== "function")) throw new Error("Invalid worker definition");
	validatePluginSchema(input.resultSchema);
	const d = { ...input, resultSchema: clone(input.resultSchema) };
	h.definitions.set(d.id, d);
	return () => {
		if (h.definitions.get(d.id) !== d) return;
		h.definitions.delete(d.id);
		for (const t of h.tasks.values()) if (t.record.definitionId === d.id && !terminal(t.record)) finish(h, t, "interrupted", { code: "interrupted", message: "Worker definition unregistered" });
	};
}

function replayRequest(existing: Task, definitionId: string, options: PluginWorkerStartOptions): PluginTaskSnapshot {
	if (existing.record.definitionId !== definitionId || canonical(acceptedOptions(existing.record)) !== canonical(options)) throw new Error("requestId was already used for a different worker request");
	if (existing.poisoned && !terminal(existing.record)) throw existing.poisoned;
	return snapshot(existing);
}

/** A post-rename fsync failure has an uncertain durable outcome. Stop further
 * acceptance rather than risking duplicate request identities. */
function acceptTask(h: Host, definitionId: string, options: PluginWorkerStartOptions): Task {
	const now = new Date().toISOString();
	const record: PluginTaskRecord = { ...options, version: 1, id: randomUUID(), definitionId, createdAt: now, updatedAt: now, status: "queued", messages: [{ role: "user", content: options.prompt, timestamp: Date.now() }], turns: 0 };
	try { h.deps.store.save(clone(record)); }
	catch (error) { h.acceptanceError = new Error(`Plugin task acceptance storage failed: ${text(error)}`); throw h.acceptanceError; }
	const t = newTask(record);
	h.tasks.set(record.id, t);
	return t;
}

function armTimeout(h: Host, t: Task, timeoutMs: number): void {
	const remaining = timeoutMs - (Date.now() - Date.parse(t.record.createdAt));
	t.timer = setTimeout(() => {
		if (terminal(t.record)) return;
		if (!expired(t)) { armTimeout(h, t, timeoutMs); return; }
		try { finish(h, t, "failed", TIMEOUT_ERROR); } catch { /* Storage poison is exposed to waiters. */ }
	}, Math.max(0, Math.min(MAX_TIMER_MS, remaining)));
	t.timer.unref?.();
}

function startTask(h: Host, definitionId: string, input: PluginWorkerStartOptions): PluginTaskSnapshot {
	open(h); if (isRestoreSwapping()) throw new Error("Restore swap in progress"); id(definitionId, "worker id");
	const options = acceptedOptions(input);
	const existing = [...h.tasks.values()].find(t => t.record.requestId === options.requestId);
	if (existing) return replayRequest(existing, definitionId, options);
	const d = h.definitions.get(definitionId);
	if (!d) throw new Error(`Worker definition unavailable: ${definitionId}`);
	const t = acceptTask(h, definitionId, options);
	if (options.timeoutMs !== undefined) armTimeout(h, t, options.timeoutMs);
	notify(h, t); queueMicrotask(() => { void execute(h, t, d); });
	return snapshot(t);
}

function subscribe(h: Host, key: string, listener: (snapshot: PluginTaskSnapshot) => void): () => void {
	const t = task(h, key);
	if (h.disposed) throw new Error("Plugin workers disposed");
	t.listeners.add(listener);
	try { listener(snapshot(t)); } catch (error) { t.listeners.delete(listener); throw error; }
	return () => { t.listeners.delete(listener); };
}

function waitFor(t: Task, signal?: AbortSignal): Promise<PluginTaskOutcome> {
	return new Promise((resolve, reject) => {
		const aborted = () => { cleanup(); reject(Object.assign(new Error("Task wait aborted"), { name: "AbortError" })); };
		const changed = () => {
			// Native submit_result checkpoints success before the terminal ACP
			// usage arrives. A waiter that immediately disposes the service must
			// not truncate that final accounting.
			if (terminal(t.record)) {
				if (t.nativeRunning && t.record.status === "succeeded" && !t.closed) return;
				cleanup(); resolve(outcome(t));
			} else if (t.poisoned) { cleanup(); reject(t.poisoned); }
		};
		const cleanup = () => { t.waiters.delete(changed); signal?.removeEventListener("abort", aborted); };
		if (signal?.aborted) { aborted(); return; }
		t.waiters.add(changed); signal?.addEventListener("abort", aborted, { once: true }); changed();
	});
}

/** Stops every task and marks the host disposed; returns the first storage failure. */
function retireAll(h: Host): unknown {
	let failure: unknown;
	for (const t of h.tasks.values()) {
		try { if (!terminal(t.record)) finish(h, t, "interrupted", { code: "interrupted", message: "Task interrupted by plugin disposal" }); } catch (error) { failure ??= error; }
		t.controller.abort(); t.closed = true; t.partial = undefined;
		clearTimer(t, "timer"); clearTimer(t, "flush"); t.listeners.clear();
		for (const waiter of [...t.waiters]) waiter();
	}
	h.disposed = true; h.definitions.clear();
	return failure;
}

/** Standalone result tasks. One service/writer per directory; no admission pool,
 * replay, DAG, transport, or dependence on a subscribed view. */
export function createPluginWorkerService(deps: PluginWorkerServiceDeps): PluginWorkerService {
	const h: Host = { deps, definitions: new Map(), tasks: new Map(), disposed: false };
	restorePersisted(h);
	const service: PluginWorkerService = {
		register: input => registerWorker(h, input),
		start: (definitionId, input) => startTask(h, definitionId, input),
		list: () => [...h.tasks.values()].map(snapshot),
		get: key => snapshot(task(h, key)),
		subscribe: (key, listener) => subscribe(h, key, listener),
		wait: (key, signal) => waitFor(task(h, key), signal),
		cancel(key) { const t = task(h, key); if (!terminal(t.record)) finish(h, t, "cancelled", { code: "cancelled", message: "Task cancelled" }); },
		async dispose() {
			if (h.disposed) return;
			const failure = retireAll(h);
			deps.signal?.removeEventListener("abort", disabled);
			if (failure) throw failure;
		},
	};
	const disabled = () => { void service.dispose().catch(() => { /* Storage failures remain poisoned, never hidden as success. */ }); };
	deps.signal?.addEventListener("abort", disabled, { once: true }); if (deps.signal?.aborted) disabled();
	return service;
}
