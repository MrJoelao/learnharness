import { safePluginDataDirectory } from "../../store/plugin-data-paths.ts";
import { parseWorkspaceId, parseWorkspaceTitle, resolveWorkspaceAvailability, type WorkspaceAvailability, type WorkspaceDeletionJournalEntry, type WorkspaceId, type WorkspaceReconciliation, type WorkspaceRecord } from "../../core/workspaces.ts";
import { errorText, type PluginHostContext } from "./context.ts";
import { PluginHostError } from "./types.ts";

/** Workspace deletion journal and the public workspace API of the plugin host. */
export function createWorkspaceOps(ctx: PluginHostContext) {
	const inMemoryJournal = new Map<WorkspaceId, WorkspaceDeletionJournalEntry>();

	function getJournalEntries(): WorkspaceDeletionJournalEntry[] {
		if (ctx.deps.workspaces?.readDeletionJournal) {
			try {
				return ctx.deps.workspaces.readDeletionJournal();
			} catch {
				return [...inMemoryJournal.values()];
			}
		}
		return [...inMemoryJournal.values()];
	}

	function recordJournal(entry: WorkspaceDeletionJournalEntry): void {
		inMemoryJournal.set(entry.workspaceId, entry);
		if (ctx.deps.workspaces?.recordPendingDeletion) {
			try {
				ctx.deps.workspaces.recordPendingDeletion(entry);
			} catch (error) {
				console.warn(`[plugin-host] failed to persist deletion journal for ${entry.workspaceId}: ${errorText(error)}`);
			}
		}
	}

	function clearJournal(id: WorkspaceId): void {
		inMemoryJournal.delete(id);
		if (ctx.deps.workspaces?.clearPendingDeletion) {
			try {
				ctx.deps.workspaces.clearPendingDeletion(id);
			} catch (error) {
				console.warn(`[plugin-host] failed to clear deletion journal for ${id}: ${errorText(error)}`);
			}
		}
	}

	async function deleteWorkspaceInternal(id: WorkspaceId, existingEntry?: WorkspaceDeletionJournalEntry): Promise<void> {
		const pendingEntry = existingEntry ?? getJournalEntries().find((e) => e.workspaceId === id);
		const workspace = ctx.deps.workspaces?.read(id);

		if (!workspace && !pendingEntry) {
			// Workspace record not found and no deletion was in progress.
			// Clean up any dangling placement in directory.
			if (ctx.deps.onWorkspaceDeleted) {
				try { ctx.deps.onWorkspaceDeleted(id); } catch { /* ignore */ }
			}
			throw new PluginHostError(404, "Workspace not found");
		}

		const pluginId = workspace ? workspace.pluginId : pendingEntry!.pluginId;
		let stage: "started" | "state-deleted" | "metadata-deleted" = pendingEntry ? pendingEntry.stage : "started";

		if (!pendingEntry) {
			recordJournal({ workspaceId: id, pluginId, stage: "started", startedAt: new Date().toISOString() });
		}

		let stateRemoved = stage === "state-deleted" || stage === "metadata-deleted";
		if (!stateRemoved) {
			const dataDirectory = safePluginDataDirectory(ctx.directory, pluginId, ctx.coreData, false);
			if (ctx.deps.workspaceStateStore && dataDirectory) {
				try {
					ctx.deps.workspaceStateStore.remove(dataDirectory, id);
					stateRemoved = true;
					stage = "state-deleted";
					recordJournal({ workspaceId: id, pluginId, stage: "state-deleted", startedAt: pendingEntry?.startedAt || new Date().toISOString() });
				} catch (error) {
					throw new PluginHostError(500, `Failed to delete plugin workspace state: ${errorText(error)} (workspace metadata remains intact)`);
				}
			} else {
				stateRemoved = true;
				stage = "state-deleted";
				recordJournal({ workspaceId: id, pluginId, stage: "state-deleted", startedAt: pendingEntry?.startedAt || new Date().toISOString() });
			}
		}

		let metadataRemoved = stage === "metadata-deleted";
		if (!metadataRemoved) {
			try {
				ctx.deps.workspaces!.delete(id);
				metadataRemoved = true;
				stage = "metadata-deleted";
				recordJournal({ workspaceId: id, pluginId, stage: "metadata-deleted", startedAt: pendingEntry?.startedAt || new Date().toISOString() });
				ctx.deps.onWorkspaceChanged?.();
			} catch (error) {
				const stateNote = stateRemoved ? " (plugin state was already deleted; metadata remains)" : "";
				throw new PluginHostError(500, `Failed to delete workspace metadata: ${errorText(error)}${stateNote}`);
			}
		}

		if (ctx.deps.onWorkspaceDeleted) {
			try {
				ctx.deps.onWorkspaceDeleted(id);
			} catch (error) {
				throw new PluginHostError(500, `Failed to remove workspace placement from directory: ${errorText(error)} (workspace metadata and state were deleted)`);
			}
		}

		clearJournal(id);
	}

	function workspaceAvailability(workspace: WorkspaceRecord) {
				const snapshots = [...ctx.packages.values()].map(candidate => ({
					id: candidate.info.id,
					enabled: candidate.info.enabled && !!candidate.activation?.ready && !candidate.restart,
					modeIds: candidate.activation?.ready ? [...candidate.activation.modes.keys()] : [],
				}));
				return resolveWorkspaceAvailability(workspace, snapshots);
			}

	return {
		getJournalEntries,
		deleteWorkspaceInternal,
		api: {
			workspaceAvailability,
			workspaceState(idValue: string, key: string, operation: "get" | "set" | "delete", value?: unknown): { found: boolean; value?: unknown } {
				ctx.assertOpen();
				if (!ctx.initialized) throw new PluginHostError(503, "Plugin host is not initialized");
				if (!ctx.deps.workspaces) throw new PluginHostError(503, "Workspace storage is unavailable");
				let id: WorkspaceId;
				try { id = parseWorkspaceId(idValue); } catch { throw new PluginHostError(400, "Invalid workspace ID"); }
				if (typeof key !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(key)) throw new PluginHostError(400, "Invalid workspace state key");
				const workspace = ctx.deps.workspaces.read(id);
				if (!workspace) throw new PluginHostError(404, "Workspace not found");
				const pkg = ctx.packages.get(workspace.pluginId), activation = pkg?.activation;
				if (!pkg || !pkg.info.enabled || pkg.restart || !activation?.ready || !ctx.live(pkg, activation)) throw new PluginHostError(409, "Workspace plugin is disabled or unavailable");
				if (!activation.modes.has(workspace.modeId)) throw new PluginHostError(409, "Workspace mode is unavailable");
				const storage = ctx.deps.workspaceStateStore?.open(activation.dataDirectory, id);
				if (!storage) throw new PluginHostError(503, "Plugin workspace state storage is unavailable");
				if (operation === "get") { const stored = storage.get(key); return stored === undefined ? { found: false } : { found: true, value: stored }; }
				if (operation === "set") { storage.set(key, value); return { found: true }; }
				storage.delete(key); return { found: false };
			},
			getWorkspace(idValue: string): { workspace: WorkspaceRecord; availability: WorkspaceAvailability } {
				ctx.assertOpen();
				if (!ctx.initialized) throw new PluginHostError(503, "Plugin host is not initialized");
				if (!ctx.deps.workspaces) throw new PluginHostError(503, "Workspace storage is unavailable");
				let id: WorkspaceId;
				try { id = parseWorkspaceId(idValue); } catch { throw new PluginHostError(400, "Invalid workspace ID"); }
				const workspace = ctx.deps.workspaces.read(id);
				if (!workspace) throw new PluginHostError(404, "Workspace not found");
				const availability = workspaceAvailability(workspace);
				return { workspace, availability };
			},
			renameWorkspace(idValue: string, title: string): WorkspaceRecord {
				ctx.assertOpen();
				if (!ctx.initialized) throw new PluginHostError(503, "Plugin host is not initialized");
				if (!ctx.deps.workspaces) throw new PluginHostError(503, "Workspace metadata is unavailable");
				let id: WorkspaceId;
				try { id = parseWorkspaceId(idValue); } catch { throw new PluginHostError(400, "Invalid workspace ID"); }
				if (!ctx.deps.workspaces.read(id)) throw new PluginHostError(404, "Workspace not found");
				try {
					const workspace = ctx.deps.workspaces.rename(id, parseWorkspaceTitle(title));
					ctx.deps.onWorkspaceChanged?.();
					return workspace;
				}
				catch (error) { if (error instanceof PluginHostError) throw error; throw new PluginHostError(400, error instanceof Error ? error.message : "Invalid workspace title"); }
			},
			async deleteWorkspace(idValue: string): Promise<void> {
				ctx.assertOpen();
				if (!ctx.initialized) throw new PluginHostError(503, "Plugin host is not initialized");
				if (!ctx.deps.workspaces) throw new PluginHostError(503, "Workspace storage is unavailable");
				let id: WorkspaceId;
				try { id = parseWorkspaceId(idValue); } catch { throw new PluginHostError(400, "Invalid workspace ID"); }
				await deleteWorkspaceInternal(id);
			},
			inspectWorkspaces(): WorkspaceReconciliation & { interruptedDeletions: WorkspaceDeletionJournalEntry[] } {
				ctx.assertOpen();
				if (!ctx.deps.workspaces) throw new PluginHostError(503, "Workspace storage is unavailable");
				const reconciliation = ctx.deps.workspaces.inspect ? ctx.deps.workspaces.inspect() : { orphanIds: [], missingIds: [], invalidOrphanIds: [], invalidRecordIds: [], unreadableRecordIds: [] };
				const journal = getJournalEntries();
				return {
					...reconciliation,
					interruptedDeletions: journal,
				};
			},
			async recoverWorkspace(input: { id: string; action: "recover-orphan" | "remove-missing-reference" | "resume-deletion" }): Promise<{ ok: boolean; message: string; reconciliation: WorkspaceReconciliation }> {
				ctx.assertOpen();
				if (!ctx.deps.workspaces) throw new PluginHostError(503, "Workspace storage is unavailable");
				let id: WorkspaceId;
				try { id = parseWorkspaceId(input.id); } catch { throw new PluginHostError(400, "Invalid workspace ID"); }

				switch (input.action) {
					case "recover-orphan": {
						if (!ctx.deps.workspaces.recoverOrphan) throw new PluginHostError(501, "Orphan recovery is not supported");
						try {
							ctx.deps.workspaces.recoverOrphan(id);
							ctx.deps.onWorkspaceChanged?.();
							const reconciliation = ctx.deps.workspaces.inspect ? ctx.deps.workspaces.inspect() : { orphanIds: [], missingIds: [], invalidOrphanIds: [], invalidRecordIds: [], unreadableRecordIds: [] };
							return { ok: true, message: `Orphan workspace ${id} successfully recovered`, reconciliation };
						} catch (error) {
							throw new PluginHostError(400, error instanceof Error ? error.message : "Failed to recover orphan workspace");
						}
					}
					case "remove-missing-reference": {
						if (!ctx.deps.workspaces.removeMissingReference) throw new PluginHostError(501, "Missing reference removal is not supported");
						try {
							ctx.deps.workspaces.removeMissingReference(id);
							if (ctx.deps.onWorkspaceDeleted) {
								try { ctx.deps.onWorkspaceDeleted(id); } catch { /* ignore */ }
							}
							ctx.deps.onWorkspaceChanged?.();
							const reconciliation = ctx.deps.workspaces.inspect ? ctx.deps.workspaces.inspect() : { orphanIds: [], missingIds: [], invalidOrphanIds: [], invalidRecordIds: [], unreadableRecordIds: [] };
							return { ok: true, message: `Missing reference for workspace ${id} successfully removed`, reconciliation };
						} catch (error) {
							throw new PluginHostError(400, error instanceof Error ? error.message : "Failed to remove missing reference");
						}
					}
					case "resume-deletion": {
						await deleteWorkspaceInternal(id);
						const reconciliation = ctx.deps.workspaces.inspect ? ctx.deps.workspaces.inspect() : { orphanIds: [], missingIds: [], invalidOrphanIds: [], invalidRecordIds: [], unreadableRecordIds: [] };
						return { ok: true, message: `Interrupted deletion for workspace ${id} successfully completed`, reconciliation };
					}
					default: {
						const action = typeof input === "object" && input !== null && "action" in input ? String((input as { action: unknown }).action) : String(input);
						throw new PluginHostError(400, `Unknown recovery action: ${action}`);
					}
				}
			},
		},
	};
}
