import type { PluginModeRenderer, WorkspaceRecord } from "@/src/core";

type WorkspaceUpdater = (workspace: WorkspaceRecord) => void;
type WorkspaceJson = (url: string, init?: RequestInit) => Promise<unknown>;
type WorkspaceMountContext = Parameters<PluginModeRenderer["mount"]>[1];

export interface WorkspaceTracker {
	read(): WorkspaceRecord;
	replace(workspace: WorkspaceRecord): void;
	detach(): void;
}

/** Follows one mounted workspace: the host supplier wins while it names the same record. */
export function trackWorkspace(initial: WorkspaceRecord, supplier: (() => WorkspaceRecord) | undefined, registry: Map<string, Set<WorkspaceUpdater>>): WorkspaceTracker {
	let current = Object.freeze({ ...initial });
	const updater: WorkspaceUpdater = next => { if (next.id === initial.id) current = Object.freeze({ ...next }); };
	let updaters = registry.get(initial.id);
	if (!updaters) {
		updaters = new Set();
		registry.set(initial.id, updaters);
	}
	updaters.add(updater);
	return {
		read() {
			const supplied = supplier?.();
			return supplied && supplied.id === initial.id ? supplied : current;
		},
		replace(workspace) { current = Object.freeze({ ...workspace }); },
		detach() {
			updaters.delete(updater);
			if (updaters.size === 0) registry.delete(initial.id);
		},
	};
}

function workspaceStorage(json: WorkspaceJson, workspaceId: string, signal: AbortSignal): WorkspaceMountContext["storage"] {
	const url = (key: string) => `/api/workspaces/${encodeURIComponent(workspaceId)}/state/${encodeURIComponent(key)}`;
	return {
		async get<T>(key: string) { signal.throwIfAborted(); const response = await json(url(key), { signal }) as { value?: T; found: boolean }; signal.throwIfAborted(); return response.found ? response.value : undefined; },
		async set(key: string, value: unknown) { signal.throwIfAborted(); await json(url(key), { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value }), signal }); signal.throwIfAborted(); },
		async delete(key: string) { signal.throwIfAborted(); await json(url(key), { method: "DELETE", signal }); signal.throwIfAborted(); },
	};
}

export function createWorkspaceMountContext(
	json: WorkspaceJson, tracker: WorkspaceTracker, workspaceId: string, signal: AbortSignal, publishUpdate: (workspace: WorkspaceRecord) => void,
): WorkspaceMountContext {
	return {
		get workspace() { return tracker.read(); },
		signal,
		storage: workspaceStorage(json, workspaceId, signal),
		async setTitle(title: string) {
			signal.throwIfAborted();
			const response = await json(`/api/workspaces/${encodeURIComponent(workspaceId)}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }), signal }) as { workspace: WorkspaceRecord };
			signal.throwIfAborted();
			tracker.replace(response.workspace);
			publishUpdate(response.workspace);
			if (typeof window !== "undefined") {
				window.dispatchEvent(new CustomEvent("lh:workspace-renamed", { detail: { id: workspaceId, title: response.workspace.title } }));
			}
		},
	};
}
