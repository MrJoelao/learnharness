import * as fs from "node:fs";
import * as path from "node:path";
import { COMMUNITY_STAGE_PREFIX } from "../../core/plugins.ts";
import { catalogTreeDigest, readStoreSourceMetadata, recoverCatalogPublications } from "../community-plugin-files.ts";
import { errorText, type PluginHostContext } from "./context.ts";
import { exists, pluginRoot, readState, snapshot, writeState, type State } from "./state.ts";
import type { createUpdateOps } from "./updates.ts";
import type { createWorkspaceOps } from "./workspaces.ts";
import { PluginHostError, type Package } from "./types.ts";

/** Discovery, startup and the community on/off switch: the lifecycle driver. */
export function createLifecycleOps(ctx: PluginHostContext, host: {
	stateFile: string;
	coreIds: ReadonlySet<string>;
	coreDirectory: string | undefined;
	retiredCatalogIds: ReadonlySet<string>;
	enqueue<T>(fn: () => Promise<T>): Promise<T>;
	change(): void;
	background(task: Promise<void>): void;
	activate(pkg: Package): Promise<void>;
	deactivate(pkg: Package): Promise<string[]>;
	stopCommunity(pkg: Package, failure?: string): Promise<void>;
	updateOps: Pick<ReturnType<typeof createUpdateOps>, "bootUpdateHolds" | "updatesInFlight" | "updates" | "pendingMatchesTree" | "startCommunity">;
	workspaceOps: Pick<ReturnType<typeof createWorkspaceOps>, "getJournalEntries" | "deleteWorkspaceInternal">;
}) {
	const { deps, directory, packages, assertOpen } = ctx;
	const { stateFile, coreIds, coreDirectory, retiredCatalogIds, enqueue, change, background, activate, deactivate, stopCommunity, updateOps, workspaceOps } = host;
	const { bootUpdateHolds, updatesInFlight, updates, pendingMatchesTree, startCommunity } = updateOps;

	// The existing catalog provenance is retained when only dist is removed.
	// A data-only catalog directory is not an installed plugin, and remains
	// available for explicit reinstallation from the same repository.
	function retainedCatalogRoot(id: string, state: State): boolean {
		if (!state.catalog[id]) return false;
		const root = path.join(directory, id);
		try { pluginRoot(root); return !exists(path.join(/* turbopackIgnore: true */ root, "dist")); }
		catch { return false; }
	}
	function requireCatalogRestart(pkg: Package, message: string) {
		pkg.restart = message; pkg.info.error = message; pkg.info.restartRequired = true;
	}
	async function discover(state: State, resumeCommunity = true, approvedRevisions?: Record<string, string>): Promise<void> {
		const installationErrors = { ...deps.installationErrors, ...ctx.bootstrapErrors };
		const failed = (id: string) => Object.hasOwn(installationErrors, id);
		const communityIds = fs.readdirSync(/* turbopackIgnore: true */ directory).filter(id => {
			if (id.startsWith(COMMUNITY_STAGE_PREFIX)) return false;
			const stat = fs.lstatSync(path.join(/* turbopackIgnore: true */ directory, id));
			return stat.isDirectory() || stat.isSymbolicLink();
		});
		ctx.conflicts = communityIds.filter(id => coreIds.has(id)).sort().map(id => ({ id, error: `Community package ${id} was skipped: this ID is reserved for a Core plugin. Its files were not changed.` }));
		const ids = new Set([...communityIds.filter(id => !coreIds.has(id) && !retainedCatalogRoot(id, state)), ...coreIds, ...Object.keys(installationErrors).filter(id => !id.startsWith(COMMUNITY_STAGE_PREFIX))]);
		for (const id of [...ids].sort()) {
			const origin = coreIds.has(id) ? "core" : "community";
			const root = path.join(/* turbopackIgnore: true */ origin === "core" ? coreDirectory! : directory, id);
			let candidate: Package;
			try {
				// An unverified interrupted catalog publication must never run; task-recovery errors only warn.
				if (Object.hasOwn(ctx.catalogRecoveryErrors, id)) throw new Error("unverified catalog publication");
				if (origin === "core") pluginRoot(coreDirectory!);
				candidate = snapshot(root, id, deps.appVersion, origin);
				if (failed(id)) candidate.contributionWarning = installationErrors[id];
			} catch (e) {
				const errorMsg = failed(id) ? `Plugin startup failed: ${installationErrors[id]}` : errorText(e);
				candidate = { rootDirectory: root, directory: origin === "core" ? root : path.join(/* turbopackIgnore: true */ root, "dist"), files: new Map(), info: { id, origin, enabled: false, status: "error", error: errorMsg, revision: "" }, blocked: true };
			}
			const install = state.catalog[id];
			const repository = origin === "community" && candidate.info.revision && install?.revision === candidate.info.revision ? install.repository : undefined;
			const storeSource = origin === "community" && !repository ? readStoreSourceMetadata(directory, id)?.sourceUrl : undefined;
			const current = packages.get(id);
			if (current && storeSource && !current.info.repository) current.info.storeSource = storeSource;
			// An unbuilt/invalid package has never admitted executable code. Its
			// first valid build is ordinary discovery, not a code reload.
			if (current && !(current.blocked && !current.info.manifest)) {
				if (failed(id) && candidate.blocked) {
					current.blocked = true; current.info.status = "error";
					current.info.error = candidate.info.error;
					if (current.info.origin === "community") void stopCommunity(current);
					else await deactivate(current);
				} else if (candidate.info.revision !== current.info.revision || candidate.info.error !== undefined) {
					current.restart = `Restart required: plugin package changed${candidate.info.error ? ` (${candidate.info.error})` : ""}`;
					current.info.error = [current.restart, current.contributionWarning].filter(Boolean).join("; ");
				}
				continue;
			}
			if (repository) candidate.info.repository = repository;
			if (storeSource) candidate.info.storeSource = storeSource;
			candidate.info.enabled = state.enabled[id] === true && (origin === "core" || ctx.communityEnabled);
			if (origin === "community" && retiredCatalogIds.has(id)) {
				requireCatalogRestart(candidate, "Restart required before enabling this reinstalled version");
				candidate.info.enabled = false;
			}
			packages.set(id, candidate);
			if (approvedRevisions && Object.hasOwn(approvedRevisions, id) && candidate.info.revision !== approvedRevisions[id]) {
				candidate.blocked = true;
				candidate.info.status = "error";
				candidate.info.error = "Community plugin package changed during approval; re-enable to trust the current version.";
			} else if (candidate.info.enabled && !candidate.blocked && (origin === "core" || resumeCommunity)) await activate(candidate);
		}
		for (const [id, pkg] of packages) if (!ids.has(id)) {
			pkg.restart = "Restart required: plugin package removed";
			pkg.info.error = [pkg.restart, pkg.contributionWarning].filter(Boolean).join("; ");
		}
	}
	async function resumeCommunity(state: State, only?: ReadonlyMap<string, string>) {
		const gate = ctx.communityGeneration.signal;
		for (const pkg of packages.values()) {
			if (gate.aborted || !ctx.communityEnabled || ctx.disposed) break;
			const excluded = (only && !only.has(pkg.info.id)) || bootUpdateHolds.has(pkg.info.id) || state.enabled[pkg.info.id] !== true;
			const busy = pkg.activation || pkg.blocked || pkg.restart;
			if (pkg.info.origin !== "community" || excluded || busy) continue;
			pkg.info.enabled = true;
			if (!pkg.retiring) await activate(pkg);
			if (!gate.aborted) { change(); deps.onWorkspaceChanged?.(); }
		}
	}
	async function initializeInternal(): Promise<void> {
		assertOpen();
		if (ctx.initialized) return;
		const state = readState(stateFile); // Never hide corrupt/future state or execute code first.
		fs.mkdirSync(directory, { recursive: true });
		pluginRoot(directory);
		// Pre-opt-in state: someone already running community plugins stays on.
		if (state.communityEnabled === undefined && Object.entries(state.enabled).some(([id, on]) => on && !coreIds.has(id))) {
			state.communityEnabled = true;
			writeState(stateFile, state);
		}
		const recovery = recoverCatalogPublications(directory, state.catalog, coreIds, {
			allowCompletion: state.communityEnabled === true,
			proveSettingsCandidate(id, live) {
				const install = state.catalog[id], pending = updates.read(id, true);
				if (!install || !pending?.zip) return false;
				const sameInstall = pending.metadata.repository === install.repository &&
					pending.metadata.installedRevision === install.revision && pending.metadata.installedTree === install.tree;
				return sameInstall && pendingMatchesTree(id, pending.metadata, pending.zip, live);
			},
			commit(id, live, tree) {
				const installed = state.catalog[id]!;
				const candidate = snapshot(path.dirname(live), id, deps.appVersion, "community");
				if (catalogTreeDigest(live) !== tree) throw new Error("The live candidate changed before recovery committed");
				const install = { repository: installed.repository, revision: candidate.info.revision, tree };
				writeState(stateFile, { ...state, catalog: { ...state.catalog, [id]: install } });
				state.catalog[id] = install;
			},
		});
		ctx.catalogRecoveries = recovery.publications;
		ctx.catalogRecoveryErrors = recovery.errors;
		ctx.bootstrapErrors = { ...deps.recoverTaskRecords?.(), ...ctx.catalogRecoveryErrors };
		ctx.communityEnabled = state.communityEnabled === true;
		await discover(state, false);
		if (deps.workspaces) {
			const pendingJournal = workspaceOps.getJournalEntries();
			for (const entry of pendingJournal) {
				try {
					await workspaceOps.deleteWorkspaceInternal(entry.workspaceId, entry);
				} catch (error) {
					console.warn(`[plugin-host] failed to resume interrupted deletion for workspace ${entry.workspaceId}: ${errorText(error)}`);
				}
			}
		}
		ctx.initialized = true;
		if (ctx.communityEnabled) {
			ctx.communityStartup = startCommunity(ctx.communityGeneration.signal);
			background(ctx.communityStartup);
		} else ctx.bootUpdatesSettled = true;
		change();
	}

	function disableCommunity(backgroundCleanup = false): Promise<void> {
		assertOpen();
		if (!ctx.initialized) return enqueue(initializeInternal).then(() => disableCommunity(backgroundCleanup));
		ctx.communityOffEpoch++;
		ctx.communityEnabled = false; // Fence admission before even attempting persistence.
		const community = [...packages.values()].filter(pkg => pkg.info.origin === "community");
		for (const pkg of community) {
			pkg.info.enabled = false;
			if (!pkg.blocked) pkg.info.status = "disabled";
		}
		ctx.communityGeneration.abort();
		ctx.bootUpdatesSettled = true;
		ctx.cancelAutomaticTimer?.(); ctx.cancelAutomaticTimer = undefined;
		bootUpdateHolds.clear();
		updatesInFlight.clear();
		// Abort every generation before invoking any registered cleanup. Each
		// package owns its retirement; a stuck cleanup cannot hold the queue.
		for (const pkg of community) pkg.activation?.controller.abort();
		const stopped = Promise.all(community.map(pkg => stopCommunity(pkg))).then(() => {});
		try {
			const state = readState(stateFile);
			if (state.communityEnabled) { state.communityEnabled = false; writeState(stateFile, state); }
			ctx.communityModeError = undefined;
		} catch (error) {
			ctx.communityModeError = `Community plugins are off in this process, but Restricted mode could not be saved: ${errorText(error)}. They may resume after restart; retry saving Restricted mode before restarting.`;
			change();
			return Promise.reject(new PluginHostError(500, ctx.communityModeError));
		}
		change();
		deps.onWorkspaceChanged?.();
		if (backgroundCleanup) { background(stopped); return Promise.resolve(); }
		return stopped;
	}

	return { discover, resumeCommunity, initializeInternal, disableCommunity, retainedCatalogRoot, requireCatalogRestart };
}
