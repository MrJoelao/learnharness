import * as fs from "node:fs";
import * as path from "node:path";
import { PLUGIN_ID_PATTERN } from "../../core/plugins.ts";
import { PLUGIN_MODE_ID_PATTERN } from "../../core/plugin-modes.ts";
import type { PluginFrontendContext, PluginInfo, PluginModeMetadata } from "../../core/plugins.ts";
import { parseWorkspaceTitle, type WorkspaceRecord } from "../../core/workspaces.ts";
import { errorText, type PluginHostContext } from "./context.ts";
import { createWorkspaceOps } from "./workspaces.ts";
import { createActivationOps, operationId } from "./activation.ts";
import { createLifecycleOps } from "./lifecycle.ts";
import { createTrustOps, trustedPluginsPathFor } from "./trust.ts";
import { createCatalogOps } from "./catalog.ts";
import { createAgentOps } from "./agents.ts";
import { createUpdateOps } from "./updates.ts";
import { safeSegment, regularFile, readState, writeState, pluginRoot, snapshot } from "./state.ts";
import { PluginHostError, isPluginHostError, type PluginHostDependencies, type Activation, type Package, type QuestionDefinition } from "./types.ts";
import type { NativePluginProblemDefinition } from "../../core/plugin-problems.ts";

export { PluginHostError, isPluginHostError };
export type { PluginHostDependencies };
export { trustedPluginsPathFor, readTrustedCommunityRevisions, recordTrustedCommunityPlugin, computeCommunityPluginRevision } from "./trust.ts";
export type { PluginQuestionContribution, PluginQuestionResolution, PluginProblemResolution, PluginAgentContributions } from "./agents.ts";

const mimeTypes: Record<string, string> = {
	".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
	".woff": "font/woff", ".woff2": "font/woff2", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8",
};

/** Injectable, trusted-local-code host. Importing this module does no IO. */
export function createPluginHost(deps: PluginHostDependencies) {
	// Installed packages/state are runtime inputs, not build-time dependencies.
	// Keep the runtime dist joins annotated too: a dynamic root plus a literal
	// "dist" otherwise picks up test fixture builds in the standalone trace.
	const directory = path.resolve(/* turbopackIgnore: true */ deps.directory);
	const stateFile = path.resolve(/* turbopackIgnore: true */ directory, "..", "plugins-state.json");
	const trustFile = trustedPluginsPathFor(directory);
	const { approveCommunityPlugin, carryApprovals, trustedRevisions } = createTrustOps(deps, trustFile);
	const core = deps.core ? { ...deps.core, ids: Object.freeze([...deps.core.ids]) } : undefined;
	const coreIds = new Set(core?.ids ?? []);
	if (core && (coreIds.size !== core.ids.length || core.ids.some(id => typeof id !== "string" || !PLUGIN_ID_PATTERN.test(id)))) throw new Error("Invalid core plugin catalog");
	if (core) {
		const code = path.resolve(/* turbopackIgnore: true */ core.directory);
		const data = path.resolve(/* turbopackIgnore: true */ core.dataDirectory);
		const relative = path.relative(code, data);
		if (relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) throw new Error("Core plugin data must be outside app-owned code");
	}
	const coreData = core ? { directory: core.dataDirectory, ids: core.ids } : undefined;
	const packages = new Map<string, Package>();
	const retiredCatalogIds = new Set<string>();
	const questionControllers = new WeakMap<QuestionDefinition, AbortController>();
	const problemControllers = new WeakMap<NativePluginProblemDefinition, AbortController>();
	let serial: Promise<unknown> = Promise.resolve();
	let disposing: Promise<void> | undefined;
	const assertOpen = () => { if (ctx.disposed) throw new PluginHostError(503, "Plugin host is disposed"); };
	const change = () => { if (ctx.disposed) return; try { deps.onChange?.(ctx.communityEnabled); } catch { /* Observers do not own host lifecycle. */ } };
	const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
		const result = serial.then(fn); serial = result.catch(() => {}); return result;
	};
	const get = (id: string) => { const pkg = packages.get(id); if (!pkg) throw new PluginHostError(404, `Unknown plugin: ${id}`); return pkg; };
	const live = (pkg: Package, activation: Activation) => {
		const originEnabled = pkg.info.origin === "core" || ctx.communityEnabled;
		return !ctx.disposed && originEnabled && pkg.activation === activation && !activation.controller.signal.aborted;
	};
	const ctx: PluginHostContext = {
		deps, directory, coreData, packages, initialized: false, assertOpen, live,
		disposed: false, communityEnabled: false, communityGeneration: new AbortController(),
		catalogRecoveries: new Map(), catalogRecoveryErrors: Object.create(null), bootstrapErrors: Object.create(null),
		bootUpdatesSettled: false, cancelAutomaticTimer: undefined,
		communityStartup: undefined, communityOffEpoch: 0, communityModeError: undefined, conflicts: [],
	};
	const workspaceOps = createWorkspaceOps(ctx);
	const updateOps = createUpdateOps(ctx, { stateFile, coreIds, get, enqueue, change, background, initializeInternal: () => lifecycleOps.initializeInternal(), resumeCommunity: (state, only) => lifecycleOps.resumeCommunity(state, only), carryApprovals });
	const { bootUpdateHolds, settleCatalogRecoveries, scheduleAutomaticPass } = updateOps;

	const activationOps = createActivationOps(ctx, { change, enqueue, background, bootUpdateHolds, trustedRevisions, questionControllers, problemControllers });
	const { activate, deactivate, stopCommunity } = activationOps;
	const lifecycleOps = createLifecycleOps(ctx, { stateFile, coreIds, coreDirectory: core?.directory, retiredCatalogIds, enqueue, change, background, activate, deactivate, stopCommunity, updateOps, workspaceOps });
	const { discover, resumeCommunity, initializeInternal, disableCommunity } = lifecycleOps;
	const catalogOps = createCatalogOps(ctx, { stateFile, coreIds, retiredCatalogIds, enqueue, change, initializeInternal, lifecycleOps, updateOps });
	const agentOps = createAgentOps(ctx, { change, questionControllers, problemControllers });
	function background(task: Promise<void>) {
		void task.catch(error => { if (!ctx.disposed) console.error("Community plugin lifecycle failed:", errorText(error)); });
	}

	return {
		initialize: (options?: { backgroundCommunity: boolean }) => enqueue(initializeInternal)
			.then(() => options?.backgroundCommunity ? undefined : ctx.communityStartup),
		...agentOps.api,
		conflicts(): { id: string; error: string }[] { assertOpen(); return ctx.conflicts.map(value => ({ ...value })); },
		list(): PluginInfo[] {
			assertOpen();
			return [...packages.values()].map(({ info }) => ({ ...info, ...(info.manifest ? { manifest: { ...info.manifest } } : {}) })).sort((a, b) => a.id.localeCompare(b.id));
		},
		modes(): PluginModeMetadata[] {
			assertOpen();
			if (!ctx.initialized) throw new PluginHostError(503, "Plugin host is not initialized");
			return [...packages.values()].flatMap(pkg => {
				const activation = pkg.activation;
				if (!pkg.info.enabled || pkg.restart || !activation?.ready || !live(pkg, activation)) return [];
				return [...activation.modes.values()].map(mode => ({ ...mode.metadata }));
			}).sort((a, b) => a.name.localeCompare(b.name) || a.pluginId.localeCompare(b.pluginId) || a.id.localeCompare(b.id));
		},
		...catalogOps.api,
		...workspaceOps.api,
		...updateOps.api,
		async createWorkspace(input: { pluginId: string; modeId: string; title?: string }): Promise<WorkspaceRecord> {
			assertOpen();
			if (!ctx.initialized) throw new PluginHostError(503, "Plugin host is not initialized");
			if (!deps.workspaces) throw new PluginHostError(503, "Workspace creation is unavailable");
			if (!input || typeof input !== "object" || typeof input.pluginId !== "string" || !PLUGIN_ID_PATTERN.test(input.pluginId)
				|| typeof input.modeId !== "string" || !PLUGIN_MODE_ID_PATTERN.test(input.modeId)) throw new PluginHostError(400, "Invalid workspace mode identity");
			const pkg = packages.get(input.pluginId), activation = pkg?.activation;
			if (!pkg || !pkg.info.enabled || pkg.restart || !activation?.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
			const mode = activation.modes.get(input.modeId);
			if (!mode) throw new PluginHostError(404, "Mode is not registered or available");
			let title: string;
			try { title = parseWorkspaceTitle(input.title ?? mode.metadata.name); } catch (error) { throw new PluginHostError(400, error instanceof Error ? error.message : "Invalid workspace title"); }
			const workspace = deps.workspaces.create({ pluginId: pkg.info.id, modeId: mode.metadata.id, title });
			try {
				const signal = activation.controller.signal;
				signal.throwIfAborted();
				await mode.initializeWorkspace(Object.freeze({
					workspace: Object.freeze({ ...workspace }), signal,
					storage: deps.workspaceStateStore?.open(activation.dataDirectory, workspace.id) ?? (() => { throw new PluginHostError(503, "Plugin workspace state storage is unavailable"); })(),
				}));
				if (!live(pkg, activation) || activation.modes.get(input.modeId) !== mode) throw new PluginHostError(409, "Mode became unavailable during workspace creation");
				deps.onWorkspaceChanged?.();
				return workspace;
			} catch (error) {
				const rollbackErrors: string[] = [];
				let recordDeleted = false;
				try { deps.workspaceStateStore?.remove(activation.dataDirectory, workspace.id); }
				catch (rollbackError) { rollbackErrors.push(`state namespace rollback failed: ${errorText(rollbackError)}`); }
				if (!rollbackErrors.length) {
					try {
						deps.workspaces.delete(workspace.id);
						recordDeleted = true;
					}
					catch (rollbackError) { rollbackErrors.push(`host record rollback failed: ${errorText(rollbackError)}`); }
				}
				if (!recordDeleted) {
					try { deps.onWorkspaceChanged?.(); } catch { /* ignore */ }
				}
				throw new PluginHostError(500, `Workspace initialization failed (${workspace.id}): ${errorText(error)}${rollbackErrors.length ? `; rollback diagnostics: ${rollbackErrors.join("; ")}${rollbackErrors.some(item => item.startsWith("state namespace")) ? "; host record rollback was skipped to preserve the workspace identity" : ""}; workspace remains identifiable for recovery` : "; workspace record and plugin state namespace were rolled back"}`);
			}
		},
		communityEnabled: () => ctx.communityEnabled,
		communityModeError: () => ctx.communityModeError,
		async setCommunityEnabled(enabled: boolean, options?: { background: boolean }): Promise<void> {
			if (!enabled) return disableCommunity(options?.background);
			const offEpoch = ctx.communityOffEpoch;
			let resume: Promise<void> | undefined;
			await enqueue(async () => {
				assertOpen(); await initializeInternal();
				if (ctx.communityEnabled || offEpoch !== ctx.communityOffEpoch) return;
				const state = readState(stateFile);
				state.communityEnabled = true;
				writeState(stateFile, state);
				// Leaving Restricted can settle terminal local recovery; it never
				// applies a pending update or fetches for it in this session.
				await carryApprovals(settleCatalogRecoveries(state));
				ctx.communityGeneration = new AbortController();
				ctx.communityModeError = undefined;
				ctx.communityEnabled = true;
				scheduleAutomaticPass();
				const gate = ctx.communityGeneration.signal;
				resume = enqueue(async () => {
					if (gate.aborted || ctx.disposed) return;
					const current = readState(stateFile);
					await discover(current, false);
					if (!gate.aborted) await resumeCommunity(current);
				});
				change();
			});
			if (resume) {
				if (options?.background) background(resume);
				else await resume;
			}
		},
		setEnabled(id: string, enabled: boolean, options?: { background: boolean }): Promise<void> {
			// Let a cooperative in-flight activation finish so queued teardown cannot deadlock.
			if (!enabled) {
				const activation = packages.get(id)?.activation;
				if (activation && !activation.ready) activation.controller.abort();
			}
			let retirement: Promise<void> | undefined;
			return enqueue(async () => {
				assertOpen(); await initializeInternal();
				if (!PLUGIN_ID_PATTERN.test(id) || typeof enabled !== "boolean") throw new PluginHostError(400, "Invalid plugin enable request");
				const pkg = get(id), recoveryFailure = ctx.catalogRecoveryErrors[id];
				if (enabled && recoveryFailure) throw new PluginHostError(409, recoveryFailure);
				if (enabled && pkg.info.origin === "community" && (!ctx.communityEnabled || pkg.retiring)) throw new PluginHostError(409, pkg.retiring ? "A previous plugin activation is still stopping." : "Community plugins are off.");
				if (enabled && pkg.info.restartRequired) throw new PluginHostError(409, pkg.restart ?? "Restart required before enabling this build");
				if (enabled) {
					let approvedRevisions: Record<string, string> | undefined;
					if (pkg.info.origin === "community") {
						let candidate: Package | undefined;
						try {
							candidate = (pkg.blocked && !pkg.info.manifest)
								? snapshot(pkg.rootDirectory, id, deps.appVersion, "community")
								: pkg;
						} catch {
							candidate = undefined;
						}
						if (candidate && !candidate.blocked && !candidate.restart && candidate.info.revision.length > 0) {
							await approveCommunityPlugin(id, candidate.info.revision);
							approvedRevisions = { [id]: candidate.info.revision };
						}
					}
					const state = readState(stateFile); // Recheck before overwriting externally changed state.
					state.enabled[id] = true; writeState(stateFile, state);
					if (pkg.activation?.ready) return;
					pkg.info.enabled = true;
					// Discover edits BEFORE first native evaluation or reactivation.
					await discover(state, true, approvedRevisions);
					const current = get(id);
					if (current === pkg) await activate(current);
				} else {
					const state = readState(stateFile); // Recheck before overwriting externally changed state.
					state.enabled[id] = false; writeState(stateFile, state);
					pkg.info.enabled = false;
					if (pkg.info.origin === "community") retirement = stopCommunity(pkg);
					else {
						delete pkg.contributionWarning;
						const failures = await deactivate(pkg);
						pkg.info.status = failures.length || pkg.blocked ? "error" : "disabled";
						pkg.info.error = failures.length ? `Cleanup: ${failures.join("; ")}` : pkg.restart ?? (pkg.blocked ? pkg.info.error : undefined);
					}
				}
				change();
				deps.onWorkspaceChanged?.();
			}).then(() => {
				if (retirement && options?.background) { background(retirement); return; }
				return retirement;
			});
		},
		refresh: () => enqueue(async () => {
			assertOpen();
			await initializeInternal();
			await discover(readState(stateFile));
			change();
			deps.onWorkspaceChanged?.();
		}),
		async call(id: string, operation: string, input?: unknown): Promise<unknown> {
			assertOpen();
			const pkg = get(id), activation = pkg.activation;
			if (!pkg.info.enabled || !activation?.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
			if (!operationId.test(operation)) throw new PluginHostError(400, "Invalid plugin operation id");
			const handler = activation.handlers.get(operation);
			if (!handler) throw new PluginHostError(404, `Unknown plugin operation: ${operation}`);
			return handler(input);
		},
		async convertDocument(id: string, request: Request): ReturnType<PluginFrontendContext["documents"]["toMarkdown"]> {
			assertOpen();
			const pkg = get(id), activation = pkg.activation;
			if (!pkg.info.enabled || !activation?.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
			const requireCurrent = () => {
				assertOpen();
				if (!pkg.info.enabled || !activation.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
				if (request.signal.aborted) throw new PluginHostError(409, "Document conversion was cancelled");
			};
			requireCurrent();
			if (!deps.convertDocument) throw new PluginHostError(503, "Document conversion is unavailable");
			const signal = AbortSignal.any([activation.controller.signal, request.signal]);
			try {
				const result = await deps.convertDocument(request, signal);
				requireCurrent();
				return result;
			} catch (error) { requireCurrent(); throw error; }
		},
		asset(id: string, segments: string[]): { bytes: Uint8Array; contentType: string } {
			assertOpen();
			const pkg = get(id), manifest = pkg.info.manifest;
			if (!pkg.info.enabled || pkg.info.status !== "active" || !manifest || pkg.blocked || !pkg.activation?.ready || !live(pkg, pkg.activation)) throw new PluginHostError(409, "Plugin assets are disabled or unavailable");
			if (!segments.length || !segments.every(safeSegment)) throw new PluginHostError(400, "Invalid plugin asset path");
			const file = segments.join("/");
			if (!(segments.length === 1 && (file === manifest.main || file === manifest.styles || (manifest.image && file === manifest.image))) && !(segments.length > 1 && segments[0] === "assets")) throw new PluginHostError(404, "Plugin asset is not allowlisted");
			if (segments.some(s => s === "data") || file === manifest.backend) throw new PluginHostError(404, "Private plugin file");
			try {
				if (pkg.info.origin === "core") pluginRoot(core!.directory);
				pluginRoot(pkg.rootDirectory); regularFile(pkg.directory, file);
			} catch { throw new PluginHostError(404, "Unknown or unsafe plugin asset"); }
			const bytes = pkg.files.get(file);
			if (!bytes) throw new PluginHostError(404, "Unknown plugin asset");
			return { bytes: Uint8Array.from(bytes), contentType: mimeTypes[path.extname(file).toLowerCase()] ?? "application/octet-stream" };
		},
		readme(id: string): string | null {
			assertOpen();
			const pkg = packages.get(id);
			if (!pkg) throw new PluginHostError(404, "Plugin not found");
			const candidates = [
				pkg.info.manifest?.readme ? path.join(/* turbopackIgnore: true */ pkg.rootDirectory, pkg.info.manifest.readme) : null,
				path.join(/* turbopackIgnore: true */ pkg.rootDirectory, "README.md"),
				path.join(/* turbopackIgnore: true */ pkg.directory, "README.md"),
				path.join(/* turbopackIgnore: true */ pkg.rootDirectory, "readme.md"),
				path.join(/* turbopackIgnore: true */ pkg.directory, "readme.md"),
			].filter(Boolean) as string[];

			for (const file of candidates) {
				try {
					if (fs.existsSync(/* turbopackIgnore: true */ file) && fs.statSync(/* turbopackIgnore: true */ file).isFile()) {
						return fs.readFileSync(/* turbopackIgnore: true */ file, "utf8");
					}
				} catch {}
			}
			return null;
		},
		hasRestartRequired(): boolean {
			for (const pkg of packages.values()) {
				if (pkg.restart) return true;
			}
			return false;
		},
		dispose(): Promise<void> {
			if (disposing) return disposing;
			ctx.disposed = true; // Immediately fence callers, including queued work.
			ctx.communityGeneration.abort();
			ctx.cancelAutomaticTimer?.(); ctx.cancelAutomaticTimer = undefined;
			for (const pkg of packages.values()) pkg.activation?.controller.abort();
			const stopped = [...packages.values()].filter(pkg => pkg.info.origin === "community").map(pkg => stopCommunity(pkg));
			disposing = enqueue(async () => {
				for (const pkg of packages.values()) {
					if (pkg.info.origin === "core") { await deactivate(pkg); pkg.info.status = "disabled"; }
				}
			}).then(async () => { await Promise.all(stopped); });
			return disposing;
		},
	};
}
