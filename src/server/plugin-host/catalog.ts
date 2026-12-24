import * as fs from "node:fs";
import * as path from "node:path";
import { PLUGIN_ID_PATTERN } from "../../core/plugins.ts";
import { compareCommunityVersions, type CommunityListing, type CommunityRelease } from "../../core/community-catalog.ts";
import { safePluginDataDirectory } from "../../store/plugin-data-paths.ts";
import { CatalogRollbackError, catalogTreeDigest, publishCatalogFiles, publishCatalogInstall, removeCatalogFiles, STORE_SOURCE_FILE } from "../community-plugin-files.ts";
import { catalogUpdateId } from "../community-plugin-updates.ts";
import { errorText, type PluginHostContext } from "./context.ts";
import type { createLifecycleOps } from "./lifecycle.ts";
import type { createUpdateOps } from "./updates.ts";
import { exists, parseState, pluginRoot, readState, readStateSource, snapshot, writeState, type State } from "./state.ts";
import { PluginHostError, type Package } from "./types.ts";

/** Catalog install/uninstall and the permanent-removal checks. */
export function createCatalogOps(ctx: PluginHostContext, host: {
	stateFile: string;
	coreIds: ReadonlySet<string>;
	retiredCatalogIds: Set<string>;
	enqueue<T>(fn: () => Promise<T>): Promise<T>;
	change(): void;
	initializeInternal(): Promise<void>;
	lifecycleOps: Pick<ReturnType<typeof createLifecycleOps>, "retainedCatalogRoot" | "requireCatalogRestart">;
	updateOps: Pick<ReturnType<typeof createUpdateOps>, "updates" | "updateFailures" | "waitingUpdates" | "failedReceiptWrites" | "clearStaleReceipt" | "cancelOptIn">;
}) {
	const { deps, directory, packages, coreData, assertOpen } = ctx;
	const { stateFile, coreIds, retiredCatalogIds, enqueue, change, initializeInternal, lifecycleOps, updateOps } = host;
	const { retainedCatalogRoot, requireCatalogRestart } = lifecycleOps;
	const { updates, updateFailures, waitingUpdates, failedReceiptWrites, clearStaleReceipt, cancelOptIn } = updateOps;

	const hasRecordedFailure = (id: string) => Object.hasOwn(deps.installationErrors ?? {}, id) || Object.hasOwn(ctx.bootstrapErrors, id) || ctx.catalogRecoveries.has(id);
	function catalogAction(listing: CommunityListing, release: CommunityRelease): "Install" | "Update" | null {
		if (!ctx.communityEnabled || coreIds.has(listing.id) || !PLUGIN_ID_PATTERN.test(listing.id) || hasRecordedFailure(listing.id)) return null;
		pluginRoot(directory);
		const root = path.join(directory, listing.id);
		const pkg = packages.get(listing.id), state = readState(stateFile), previous = state.catalog[listing.id];
		const retained = retainedCatalogRoot(listing.id, state);
		if (!exists(root) || (retained && previous?.repository === listing.repository)) return pkg && (!pkg.blocked || pkg.info.manifest) ? null : "Install";
		if (!pkg?.info.manifest || pkg.info.enabled || pkg.activation || pkg.restart || pkg.blocked) return null;
		const replaced = previous?.repository !== listing.repository || previous.revision !== pkg.info.revision || state.enabled[listing.id] === true;
		if (replaced || compareCommunityVersions(release.version, pkg.info.manifest.version) <= 0 || pkg.retiring) return null;
		try { pluginRoot(root); } catch { return null; }
		return catalogTreeDigest(path.join(/* turbopackIgnore: true */ root, "dist")) === previous.tree ? "Update" : null;
	}
	function catalogUninstallable(id: string, repository: string, state = readState(stateFile)): boolean {
		if (!ctx.communityEnabled || !state.communityEnabled || coreIds.has(id) || !PLUGIN_ID_PATTERN.test(id) || hasRecordedFailure(id)) return false;
		const pkg = packages.get(id), previous = state.catalog[id];
		if (!pkg?.info.manifest || pkg.blocked || previous?.repository !== repository || previous.revision !== pkg.info.revision) return false;
		const root = path.join(directory, id);
		try { pluginRoot(directory); pluginRoot(root); }
		catch { return false; }
		return catalogTreeDigest(path.join(/* turbopackIgnore: true */ root, "dist")) === previous.tree;
	}

	/** Repository installs record no attested tree, only their source marker. */
	function storeUninstallable(id: string, state = readState(stateFile)): boolean {
		if (!ctx.communityEnabled || !state.communityEnabled || coreIds.has(id) || Object.hasOwn(deps.installationErrors ?? {}, id)) return false;
		const pkg = packages.get(id);
		if (!pkg?.info.manifest || pkg.blocked || !pkg.info.storeSource) return false;
		const root = path.join(directory, id);
		try { pluginRoot(directory); pluginRoot(root); }
		catch { return false; }
		return catalogTreeDigest(path.join(/* turbopackIgnore: true */ root, "dist")) !== undefined;
	}

	function removable(pkg: Package, state: State): boolean {
		return pkg.info.repository ? catalogUninstallable(pkg.info.id, pkg.info.repository, state) : storeUninstallable(pkg.info.id, state);
	}
	function canUninstall(pkg: Package, state: State): boolean {
		const idle = !pkg.info.enabled && !pkg.activation && !pkg.retiring;
		return idle && state.enabled[pkg.info.id] !== true && pkg.info.status === "disabled";
	}

	const api = {
		catalogAction,
		catalogUninstallable,
		catalogUninstallableIds(): string[] {
			try {
				const state = readState(stateFile);
				return [...packages.values()].filter(pkg => canUninstall(pkg, state) && removable(pkg, state)).map(pkg => pkg.info.id);
			} catch { return []; } // State failure must never hide the live Off fence.
		},
		/** Plugins that pass every permanent uninstall check; they may still need to be turned off and finish stopping. */
		catalogRemovableIds(): string[] {
			try {
				const state = readState(stateFile);
				return [...packages.values()].filter(pkg => removable(pkg, state)).map(pkg => pkg.info.id);
			} catch { return []; }
		},
		installFromCatalog(listing: CommunityListing, release: CommunityRelease, action: "Install" | "Update", files: ReadonlyMap<string, Buffer>, signal: AbortSignal): Promise<boolean> {
			return enqueue(async () => {
				assertOpen(); await initializeInternal();
				if (signal.aborted || catalogAction(listing, release) !== action) throw new PluginHostError(409, "Plugin availability changed. Refresh the plugin list.");
				const id = listing.id, root = path.join(directory, id), update = action === "Update";
				const previous = readStateSource(stateFile), state = parseState(previous);
				if (previous === undefined || !state.communityEnabled) throw new PluginHostError(409, "Community plugins are off.");
				// Capture the retained directory itself, not just its pathname, at
				// queued admission. No-live publication rechecks it after attesting.
				const retained = update ? undefined : fs.lstatSync(root, { bigint: true, throwIfNoEntry: false });
				if (retained && (!retained.isDirectory() || state.catalog[id]?.repository !== listing.repository || exists(path.join(/* turbopackIgnore: true */ root, "dist")))) throw new PluginHostError(409, "Plugin availability changed. Refresh the plugin list.");
				if (update && state.enabled[id] !== false) { state.enabled[id] = false; writeState(stateFile, state); }
				let candidate: Package | undefined;
				const attest = (stagedRoot: string, tree: string) => {
					candidate = snapshot(stagedRoot, id, deps.appVersion, "community");
					state.catalog[id] = { repository: listing.repository, revision: candidate.info.revision, tree };
					writeState(stateFile, state);
				};
				try {
					if (update) publishCatalogFiles(directory, id, files, tree => attest(root, tree), state.catalog[id]?.tree);
					else {
						publishCatalogInstall(directory, id, files, retained, (stagedRoot, tree) => {
							state.enabled[id] = false;
							delete state.automaticUpdates[id]; // A no-live install always needs a new opt-in.
							attest(stagedRoot, tree);
							return () => writeState(stateFile, previous);
						});
						// Revision and contents are path-independent; only retarget the
						// in-memory package after the staged bytes become live.
						candidate!.rootDirectory = root;
						candidate!.directory = path.join(/* turbopackIgnore: true */ root, "dist");
					}
				} catch (error) {
					const pkg = packages.get(listing.id);
					if (error instanceof CatalogRollbackError && pkg) {
						pkg.blocked = true; pkg.info.status = "error"; pkg.info.error = error.message;
						change();
					}
					throw new PluginHostError(500, `Could not publish the plugin build: ${errorText(error)}`);
				}
				candidate!.info.repository = listing.repository;
				if (update || retiredCatalogIds.has(listing.id)) requireCatalogRestart(candidate!, `Restart required before enabling this ${update ? "updated" : "reinstalled"} version`);
				packages.set(listing.id, candidate!);
				clearStaleReceipt(listing.id, state.catalog[listing.id]!);
				updateFailures.delete(listing.id);
				waitingUpdates.delete(listing.id);
				change(); // Deliberately no discovery or activation here.
				return candidate!.info.restartRequired === true;
			});
		},
		uninstallFromCatalog(id: string, repository: string, revision: string, signal: AbortSignal): Promise<void> {
			return enqueue(async () => {
				assertOpen(); await initializeInternal();
				const state = readState(stateFile);
				const pkg = packages.get(id);
				if (signal.aborted || !pkg || pkg.info.revision !== revision || !catalogUninstallable(id, repository, state)) throw new PluginHostError(409, "This catalog build cannot be uninstalled in its current state. Refresh the plugin list.");
				if (!canUninstall(pkg, state)) throw new PluginHostError(409, "Disable the plugin and let it finish stopping before uninstalling.");
				// Keep the disabled choice, provenance and data. Reset update
				// preferences and artifacts when the build removal commits.
				try {
					removeCatalogFiles(directory, id, state.catalog[id]!.tree, () => {
						if (catalogUpdateId(id)) { updates.discard(id); updates.discardFailure(id); }
						if (Object.hasOwn(state.automaticUpdates, id)) { delete state.automaticUpdates[id]; writeState(stateFile, state); }
					});
				} catch (error) { throw new PluginHostError(500, `Could not uninstall the plugin build: ${errorText(error)}`); }
				cancelOptIn(id);
				failedReceiptWrites.delete(id);
				if (pkg.everActivated || pkg.restart) retiredCatalogIds.add(id);
				packages.delete(id);
				updateFailures.delete(id);
				waitingUpdates.delete(id);
				change();
			});
		},
		uninstallFromStore(id: string, revision: string, signal: AbortSignal): Promise<void> {
			return enqueue(async () => {
				assertOpen(); await initializeInternal();
				const state = readState(stateFile);
				const pkg = packages.get(id);
				if (signal.aborted || !pkg || pkg.info.revision !== revision || !storeUninstallable(id, state)) throw new PluginHostError(409, "This catalog build cannot be uninstalled in its current state. Refresh the plugin list.");
				if (!canUninstall(pkg, state)) throw new PluginHostError(409, "Disable the plugin and let it finish stopping before uninstalling.");
				const root = path.join(directory, id);
				try {
					safePluginDataDirectory(directory, id, coreData, true); // Move any legacy in-package data out first.
					removeCatalogFiles(directory, id, catalogTreeDigest(path.join(/* turbopackIgnore: true */ root, "dist"))!);
					fs.rmSync(path.join(root, STORE_SOURCE_FILE), { force: true });
					if (!fs.readdirSync(root).length) fs.rmdirSync(root);
				} catch (error) { throw new PluginHostError(500, `Could not uninstall the plugin build: ${errorText(error)}`); }
				if (pkg.everActivated || pkg.restart) retiredCatalogIds.add(id);
				packages.delete(id);
				change();
			});
		},
	};
	return { api };
}
