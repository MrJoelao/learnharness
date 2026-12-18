import { PLUGIN_API_VERSION } from "../../core/plugins.ts";
import { compareCommunityVersions, compatibleCommunityRelease, type CommunityFeed, type CommunityListing, type CommunityRelease } from "../../core/community-catalog.ts";
import type { PluginUpdateSettings } from "../../core/plugin-update-settings.ts";
import { CatalogRollbackError, catalogTreeDigest, publishCatalogFiles, retireCatalogRecovery } from "../community-plugin-files.ts";
import { verifyCommunityPluginPackage } from "../community-plugin-package.ts";
import { catalogUpdateId, createCommunityUpdateStore, verifyCommunityUpdate, type StagedCommunityUpdate } from "../community-plugin-updates.ts";
import { errorText, type PluginHostContext } from "./context.ts";
import { readState, writeState, pluginRoot, snapshot, type CatalogInstall, type State } from "./state.ts";
import { PluginHostError, isPluginHostError, type Package } from "./types.ts";

/** An applied catalog update keeps this device's approval of the build it replaced. */
export type ApprovalCarry = { id: string; from: string; to: string };

const AUTOMATIC_PERIOD = 24 * 60 * 60 * 1000;
const automaticUpdateClock = {
	now: () => performance.now(),
	schedule(run: () => void, delay: number) { const timer = setTimeout(run, delay); timer.unref(); return () => clearTimeout(timer); },
};

/** Staged community updates, catalog recovery and automatic update passes. */
export function createUpdateOps(ctx: PluginHostContext, host: {
	stateFile: string;
	coreIds: ReadonlySet<string>;
	get(id: string): Package;
	enqueue<T>(fn: () => Promise<T>): Promise<T>;
	change(): void;
	background(task: Promise<void>): void;
	initializeInternal(): Promise<void>;
	resumeCommunity(state: State, only?: ReadonlyMap<string, string>): Promise<void>;
	carryApprovals(carries: readonly ApprovalCarry[]): Promise<void>;
}) {
	const { deps, directory, packages } = ctx;
	const { stateFile, coreIds, get, enqueue, change, background, initializeInternal, resumeCommunity, carryApprovals } = host;
	const updates = createCommunityUpdateStore(directory);
	const bootUpdateHolds = new Set<string>();
	const updatesInFlight = new Map<string, AbortSignal>();
	const updateFailures = new Map<string, string>();
	const waitingUpdates = new Map<string, { identity: string; reason: string }>();
	const automaticEpochs = new Map<string, AbortController>();
	const automaticDownloads = new Map<string, AbortSignal>();
	const failedReceiptWrites = new Set<string>();
	const clock = deps.automaticUpdateClock ?? automaticUpdateClock;
	let nextAutomaticPass = 0, automaticPassRunning = false;

	function attestedUpdate(pkg: Package, state: State): CatalogInstall | undefined {
		const { id, origin, manifest, revision } = pkg.info;
		const install = state.catalog[id];
		if (origin !== "community" || !manifest || pkg.blocked || !catalogUpdateId(id) || !install || install.revision !== revision) return;
		try { pluginRoot(directory); pluginRoot(pkg.rootDirectory); } catch { return; }
		return catalogTreeDigest(pkg.directory) === install.tree ? install : undefined;
	}
	const matchesInstalled = (pending: StagedCommunityUpdate, installed: CatalogInstall, version: string) =>
		pending.repository === installed.repository && pending.installedRevision === installed.revision && pending.installedTree === installed.tree && compareCommunityVersions(pending.version, version) > 0;
	const bindsInstalled = (binding: Pick<StagedCommunityUpdate, "repository" | "installedRevision" | "installedTree">, install: CatalogInstall) =>
		binding.repository === install.repository && binding.installedRevision === install.revision && binding.installedTree === install.tree;
	const stageBinding = (id: string, install: CatalogInstall, release: CommunityRelease): StagedCommunityUpdate =>
		({ id, repository: install.repository, installedRevision: install.revision, installedTree: install.tree, version: release.version, sha256: release.sha256 });
	function saveStagedUpdate(binding: StagedCommunityUpdate, zip: Buffer, admit: () => void) {
		updates.write(binding, zip, admit);
		waitingUpdates.delete(binding.id);
	}
	function recordTerminalFailure(binding: StagedCommunityUpdate) {
		try { updates.writeFailure(binding); failedReceiptWrites.delete(binding.id); }
		catch (error) { failedReceiptWrites.add(binding.id); throw error; }
	}
	function clearStaleReceipt(id: string, install: CatalogInstall, newerStage?: string) {
		try {
			const failure = updates.readFailure(id);
			if (failure && (!bindsInstalled(failure, install) || (newerStage && compareCommunityVersions(newerStage, failure.version) > 0))) updates.discardFailure(id);
		} catch { /* An unreadable receipt must not undo an already committed build or stage. */ }
	}
	const compatibleUpdate = (release: CommunityRelease) => release.apiVersion === PLUGIN_API_VERSION && compareCommunityVersions(deps.appVersion, release.minAppVersion) >= 0;
	function updateGeneration(): AbortSignal {
		ctx.assertOpen();
		if (!ctx.communityEnabled || !readState(stateFile).communityEnabled) throw new PluginHostError(409, "Community plugins are off.");
		return ctx.communityGeneration.signal;
	}
	function catalogRecoveryIssue(id: string): string | undefined {
		return ctx.catalogRecoveryErrors[id] ?? (ctx.catalogRecoveries.has(id) ? updateFailures.get(id) ?? "An interrupted catalog update still needs recovery." : undefined);
	}
	function catalogUpdateSettings(id: string): PluginUpdateSettings {
		const pkg = get(id), version = pkg.info.manifest?.version ?? null;
		if (pkg.info.origin === "core") return { source: "core", version };
		updateGeneration();
		const recoveryFailure = catalogRecoveryIssue(id);
		if (recoveryFailure) return { source: "unverified", version, failure: recoveryFailure };
		const state = readState(stateFile);
		if (!state.catalog[id]) return { source: "manual", version, failure: updateFailures.get(id) };
		const install = attestedUpdate(pkg, state);
		if (!install || !version) return { source: "modified", version, failure: updateFailures.get(id) };
		const view: PluginUpdateSettings = { source: "catalog", version, repository: install.repository, checking: bootUpdateHolds.has(id), staging: updatesInFlight.has(id), failure: updateFailures.get(id), automaticUpdates: state.automaticUpdates[id] === install.repository };
		try {
			const failure = updates.readFailure(id);
			if (failure && bindsInstalled(failure, install)) view.suppressedVersion = failure.version;
		} catch { view.failure ??= "Could not read the previous plugin update result."; }
		try {
			const metadata = updates.read(id)?.metadata;
			if (metadata && matchesInstalled(metadata, install, version)) {
				const waiting = waitingUpdates.get(id);
				view.pending = { version: metadata.version, sha256: metadata.sha256, waiting: waiting && updates.identity(id) === waiting.identity ? waiting.reason : undefined };
			}
		} catch { view.failure ??= "Could not read the pending plugin update."; }
		return view;
	}
	function rejectPendingUpdate(id: string, identity: string, reason: string) {
		try { if (!updates.discard(id, identity)) return; }
		catch { reason += "; the pending file could not be removed"; }
		updateFailures.set(id, `Could not finish the plugin update: ${reason}.`);
	}
	function rejectTerminalPendingUpdate(binding: StagedCommunityUpdate, pkg: Package, identity: string, reason: string) {
		const { id } = binding;
		try {
			if (updates.identity(id) !== identity) return;
			const install = attestedUpdate(pkg, readState(stateFile));
			if (install && bindsInstalled(binding, install)) recordTerminalFailure(binding);
			else reason = "The installed catalog build changed";
		} catch { reason += "; the previous update result could not be saved"; }
		rejectPendingUpdate(id, identity, reason);
	}

	/** Compare recovered files to the exact persisted ZIP, never a new listing
	 * or merely the manifest version. This is local evidence, not apply admission. */
	function pendingMatchesTree(id: string, metadata: StagedCommunityUpdate, zip: Buffer, target: string): boolean {
		const { files } = verifyCommunityPluginPackage(zip, { expectedId: id, expectedVersion: metadata.version, expectedSha256: metadata.sha256 });
		return !!catalogTreeDigest(target, files);
	}

	function settleCatalogRecoveries(state: State): ApprovalCarry[] {
		const carries: ApprovalCarry[] = [];
		for (const [id, recovery] of ctx.catalogRecoveries) {
			const pkg = packages.get(id), install = pkg && attestedUpdate(pkg, state);
			if (!install || !pkg?.info.manifest) continue;
			try {
				const provedCommittedCopy = recovery.outcome === "committed" && recovery.candidateTree === install.tree;
				// The retained Browse copy proves this commit on its own. Leave
				// unrelated Settings pins for ordinary stale-stage preflight.
				const identity = provedCommittedCopy ? undefined : updates.identity(id);
				const saved = identity && updates.read(id);
				let remainingIdentity = identity;
				let verified = provedCommittedCopy;
				if (saved && identity) {
					const { metadata } = saved;
					const rolledBack = recovery.outcome === "rolled-back" && matchesInstalled(metadata, install, pkg.info.manifest.version);
					const committed = recovery.outcome === "committed" && metadata.installedTree === recovery.backupTree && metadata.repository === install.repository && metadata.version === pkg.info.manifest.version;
					if (rolledBack || committed) {
						const zip = updates.read(id, true)?.zip;
						verified = !!zip && pendingMatchesTree(id, metadata, zip, rolledBack ? recovery.incoming : recovery.live);
						if (!verified) throw new Error("The pending ZIP could not be matched to the recovered build; the pending file was not changed");
						if (updates.identity(id) !== identity) throw new Error("The pending file changed during recovery");
						if (rolledBack) recordTerminalFailure(metadata);
						else carries.push({ id, from: metadata.installedRevision, to: pkg.info.revision });
						if (!updates.discard(id, identity)) throw new Error("The pending file changed during recovery");
						if (rolledBack) {
							remainingIdentity = undefined;
							updateFailures.set(id, "The plugin update was interrupted. The previous build was restored. Use Update now to try again.");
						}
					}
				}
				if (recovery.outcome === "rolled-back" && updates.identity(id) !== remainingIdentity) throw new Error("The pending file changed during recovery");
				retireCatalogRecovery(recovery, install.tree, verified);
				if (recovery.outcome === "committed") clearStaleReceipt(id, install);
				ctx.catalogRecoveries.delete(id);
			} catch (error) {
				// If proof or cleanup failed, don't attempt a publication with
				// unresolved evidence. Leave the storage intact for inspection.
				updateFailures.set(id, `Could not settle the interrupted plugin update: ${errorText(error)}. Close all hosts before inspecting the retained staging folders and plugin build.`);
			}
		}
		return carries;
	}

	function preflightPendingUpdates(state: State): Map<string, string> {
		const eligible = new Map<string, string>();
		let pending: Map<string, string>;
		try { pending = updates.entries(); }
		catch { return eligible; /* Never follow or mutate an unsafe staging folder. */ }
		for (const [id, identity] of pending) {
			if (coreIds.has(id) || ctx.catalogRecoveries.has(id) || Object.hasOwn(ctx.bootstrapErrors, id)) continue;
			try {
				if (updates.identity(id) !== identity) continue;
				const metadata = updates.read(id)?.metadata;
				const pkg = packages.get(id), install = pkg && attestedUpdate(pkg, state);
				if (metadata && pkg?.info.manifest && install && matchesInstalled(metadata, install, pkg.info.manifest.version)) {
					let failure: StagedCommunityUpdate | undefined;
					try { failure = updates.readFailure(id); } catch { /* A manual stage does not depend on reading a receipt. */ }
					// A crash can land after the terminal receipt but before the
					// pending ZIP was removed. Do not replay that exact artifact.
					if (failure && bindsInstalled(failure, install) && failure.version === metadata.version && failure.sha256 === metadata.sha256) updates.discard(id, identity);
					else eligible.set(id, identity);
					continue;
				}
				rejectPendingUpdate(id, identity, "The installed catalog build changed");
			} catch (error) { rejectPendingUpdate(id, identity, errorText(error)); }
		}
		return eligible;
	}

	function applyPendingUpdate(id: string, identity: string, catalog: CommunityFeed): ApprovalCarry | undefined {
		let settled = false, cleanupError: string | undefined;
		let pkg: Package | undefined, binding: StagedCommunityUpdate | undefined;
		const settle = (committed: boolean) => {
			settled = true;
			try {
				if (updates.identity(id) !== identity) return false;
				const restored = !committed && binding && pkg && attestedUpdate(pkg, readState(stateFile));
				if (restored && binding && bindsInstalled(binding, restored)) recordTerminalFailure(binding);
			} catch { cleanupError = "The previous update result could not be saved."; return false; }
			try { return updates.discard(id, identity); }
			catch { cleanupError = "The pending file could not be removed."; return false; }
		};
		try {
			if (updates.identity(id) !== identity) return;
			const pending = updates.read(id, true);
			if (!pending?.zip) throw new Error("Pending update is missing or incomplete");
			const { metadata, zip } = pending;
			const state = readState(stateFile);
			if (!state.communityEnabled) return;
			pkg = packages.get(id);
			const install = pkg && attestedUpdate(pkg, state);
			if (!pkg || !install || !matchesInstalled(metadata, install, pkg.info.manifest!.version) || pkg.everActivated) throw new Error("The installed catalog build changed");
			binding = metadata;
			const listing = catalog.plugins.find(listing => listing.id === id && listing.repository === metadata.repository);
			const release = listing?.releases.find(release => release.version === metadata.version && release.sha256 === metadata.sha256 && compatibleUpdate(release));
			if (!release) throw new Error("The catalog no longer offers this exact compatible release");
			const files = verifyCommunityUpdate(zip, id, release, deps.appVersion), root = pkg.rootDirectory;
			if (updates.identity(id) !== identity) return;
			let candidate: Package | undefined;
			publishCatalogFiles(directory, id, files, tree => {
				candidate = snapshot(root, id, deps.appVersion, "community");
				candidate.info.repository = install.repository;
				candidate.info.enabled = state.enabled[id] === true;
				state.catalog[id] = { repository: install.repository, revision: candidate.info.revision, tree };
				writeState(stateFile, state);
			}, install.tree, settle);
			packages.set(id, candidate!);
			clearStaleReceipt(id, state.catalog[id]!);
			if (cleanupError) updateFailures.set(id, cleanupError);
			else updateFailures.delete(id);
			return { id, from: metadata.installedRevision, to: candidate!.info.revision };
		} catch (error) {
			const reason = errorText(error);
			if (error instanceof CatalogRollbackError && pkg) {
				// Don't activate a package whose on-disk files might no longer
				// match this snapshot. Leave the evidence for restart recovery.
				pkg.blocked = true; pkg.info.status = "error"; pkg.info.error = reason;
				updateFailures.set(id, reason);
			} else if (!settled) {
				if (binding && pkg) rejectTerminalPendingUpdate(binding, pkg, identity, reason);
				else rejectPendingUpdate(id, identity, reason);
			} else updateFailures.set(id, `Could not finish the plugin update: ${reason}.${cleanupError ? ` ${cleanupError}` : ""}`);
		}
	}
	function optInSignal(id: string) {
		let controller = automaticEpochs.get(id);
		if (!controller) { controller = new AbortController(); automaticEpochs.set(id, controller); }
		return controller.signal;
	}
	function cancelOptIn(id: string) {
		automaticEpochs.get(id)?.abort();
		automaticEpochs.delete(id);
		const automatic = automaticDownloads.get(id);
		if (automatic && updatesInFlight.get(id) === automatic) updatesInFlight.delete(id);
		automaticDownloads.delete(id);
	}

	function scheduleAutomaticPass(bootCatalog?: { feed?: CommunityFeed }) {
		if (!ctx.bootUpdatesSettled || !ctx.communityEnabled || ctx.disposed || automaticPassRunning || ctx.cancelAutomaticTimer || !deps.readCommunityCatalog || !deps.downloadCommunityUpdate) return;
		const gate = ctx.communityGeneration.signal;
		ctx.cancelAutomaticTimer = clock.schedule(() => {
			ctx.cancelAutomaticTimer = undefined;
			if (gate.aborted || ctx.disposed) return;
			if (clock.now() < nextAutomaticPass) { scheduleAutomaticPass(); return; }
			automaticPassRunning = true;
			background(runAutomaticPass(gate, bootCatalog).finally(() => { automaticPassRunning = false; scheduleAutomaticPass(); }));
		}, Math.max(0, nextAutomaticPass - clock.now()));
	}

	async function runAutomaticPass(gate: AbortSignal, bootCatalog?: { feed?: CommunityFeed }) {
		const candidates = await enqueue(async () => {
			if (gate.aborted || ctx.disposed || !ctx.communityEnabled) return [];
			// Reserve the cadence slot before I/O so even a storage error
			// cannot re-arm an immediate retry loop.
			nextAutomaticPass = clock.now() + AUTOMATIC_PERIOD;
			const state = readState(stateFile);
			if (!state.communityEnabled) return [];
			return Object.entries(state.automaticUpdates).flatMap(([id, repository]) => {
				const pkg = packages.get(id), install = pkg && attestedUpdate(pkg, state);
				if (!pkg || !install || install.repository !== repository || catalogRecoveryIssue(id) || failedReceiptWrites.has(id) || updatesInFlight.has(id)) return [];
				try { if (updates.identity(id)) return []; } catch { return []; }
				return [{ id, pkg, install, signal: AbortSignal.any([gate, optInSignal(id)]) }];
			});
		});
		if (!candidates.length || gate.aborted) return;
		let feed: CommunityFeed | undefined;
		try { feed = bootCatalog ? bootCatalog.feed : await deps.readCommunityCatalog!(gate); }
		catch { return; }
		if (!feed || gate.aborted) return;
		for (const { id, pkg, install, signal } of candidates) {
			const listing = feed.plugins.find(plugin => plugin.id === id && plugin.repository === install.repository);
			if (!listing) continue;
			const original = { repository: install.repository, installedRevision: install.revision, installedTree: install.tree };
			const stillEligible = () => {
				if (signal.aborted || ctx.disposed || !ctx.communityEnabled || catalogRecoveryIssue(id) || failedReceiptWrites.has(id) || packages.get(id) !== pkg) return false;
				const state = readState(stateFile), current = attestedUpdate(pkg, state);
				return state.communityEnabled && state.automaticUpdates[id] === install.repository && !!current && bindsInstalled(original, current) && !updates.identity(id);
			};
			const release = await enqueue(async () => {
				if (signal.aborted || updatesInFlight.has(id)) return;
				try {
					if (!stillEligible()) return;
					const failure = updates.readFailure(id);
					const excluded = failure && bindsInstalled(failure, install) ? failure.version : undefined;
					const target = compatibleCommunityRelease({ ...listing, releases: listing.releases.filter(release => release.version !== excluded) }, deps.appVersion, PLUGIN_API_VERSION);
					if (!target || compareCommunityVersions(target.version, pkg.info.manifest!.version) <= 0) return;
					updatesInFlight.set(id, signal);
					automaticDownloads.set(id, signal);
					updateFailures.delete(id);
					change();
					return target;
				} catch { return; }
			});
			if (!release) continue;
			const binding = stageBinding(id, install, release);
			try {
				const zip = await deps.downloadCommunityUpdate!(listing, release, signal);
				if (signal.aborted) continue;
				try { verifyCommunityUpdate(zip, id, release, deps.appVersion); }
				catch (error) {
					await enqueue(async () => {
						if (!stillEligible() || updatesInFlight.get(id) !== signal) return;
						recordTerminalFailure(binding);
						updateFailures.set(id, `Cannot stage the automatic update: ${errorText(error)}.`);
					});
					continue;
				}
				await enqueue(async () => {
					const admit = () => {
						if (updatesInFlight.get(id) !== signal || !stillEligible()) throw new Error("The automatic update was cancelled");
					};
					admit();
					saveStagedUpdate(binding, zip, admit);
					clearStaleReceipt(id, install, release.version);
				});
			} catch (error) {
				// Network errors, cancellations and staging I/O are not terminal
				// release outcomes. Never replace an existing receipt for them.
				if (!signal.aborted && packages.get(id) === pkg && updatesInFlight.get(id) === signal) updateFailures.set(id, `Could not download or stage the automatic update: ${errorText(error)}.`);
			} finally {
				if (automaticDownloads.get(id) === signal) automaticDownloads.delete(id);
				if (updatesInFlight.get(id) === signal) { updatesInFlight.delete(id); change(); }
			}
		}
	}

	async function startCommunity(gate: AbortSignal) {
		const state = readState(stateFile);
		await carryApprovals(settleCatalogRecoveries(state));
		const pending = preflightPendingUpdates(state);
		for (const id of pending.keys()) bootUpdateHolds.add(id);
		// The feed request is outside the management queue. Off stays immediate,
		// and packages without a staged artifact can start normally.
		const resume = enqueue(async () => { if (!gate.aborted && !ctx.disposed) await resumeCommunity(readState(stateFile)); });
		if (!pending.size) {
			ctx.bootUpdatesSettled = true;
			scheduleAutomaticPass();
			return resume;
		}
		background(resume);
		let catalog: CommunityFeed | undefined;
		try { catalog = await deps.readCommunityCatalog?.(gate); } catch { /* No catalog decision; preserve pending intent. */ }
		if (gate.aborted || ctx.disposed) return;
		await enqueue(async () => {
			if (gate.aborted || ctx.disposed || !ctx.communityEnabled) return;
			const carries: ApprovalCarry[] = [];
			for (const [id, identity] of pending) {
				const carry = catalog ? applyPendingUpdate(id, identity, catalog) : undefined;
				if (carry) carries.push(carry);
				if (!catalog) waitingUpdates.set(id, { identity, reason: "The catalog was unavailable at startup. The update will wait for another restart." });
			}
			await carryApprovals(carries);
			bootUpdateHolds.clear();
			ctx.bootUpdatesSettled = true;
			scheduleAutomaticPass({ feed: catalog });
			change();
			await resumeCommunity(readState(stateFile), pending);
		});
	}

	const api = {
		setAutomaticUpdates(id: string, enabled: boolean): Promise<void> {
			return enqueue(async () => {
				ctx.assertOpen(); await initializeInternal(); updateGeneration();
				const state = readState(stateFile), pkg = get(id), install = attestedUpdate(pkg, state);
				if (!install || catalogRecoveryIssue(id)) throw new PluginHostError(409, "Only unchanged catalog builds can use automatic updates.");
				if (enabled && state.automaticUpdates[id] === install.repository) return;
				if (!enabled && !Object.hasOwn(state.automaticUpdates, id)) return;
				if (enabled) state.automaticUpdates[id] = install.repository;
				else delete state.automaticUpdates[id];
				writeState(stateFile, state);
				if (!enabled) cancelOptIn(id);
				change(); // Never start an extra automatic pass when a preference changes.
			});
		},
		async stageCatalogUpdate(id: string, sha256: string, requestSignal: AbortSignal, load: (installed: { repository: string; version: string }, signal: AbortSignal) => Promise<{ listing: CommunityListing; release: CommunityRelease; zip: Buffer }>): Promise<void> {
			const admitted = await enqueue(async () => {
				ctx.assertOpen(); await initializeInternal();
				const signal = AbortSignal.any([updateGeneration(), requestSignal]);
				if (signal.aborted) throw new PluginHostError(409, "The plugin update was cancelled.");
				const recoveryFailure = catalogRecoveryIssue(id);
				if (recoveryFailure) throw new PluginHostError(409, recoveryFailure);
				const pkg = get(id), install = attestedUpdate(pkg, readState(stateFile));
				if (!install) throw new PluginHostError(409, "Only unchanged catalog builds can be updated here.");
				if (updatesInFlight.has(id)) throw new PluginHostError(409, "An update is already downloading for this plugin.");
				updates.discardFailure(id); // Explicit retry resets suppression, independent of opt-in.
				failedReceiptWrites.delete(id);
				updatesInFlight.set(id, signal);
				updateFailures.delete(id);
				change();
				return { pkg, install, version: pkg.info.manifest!.version, signal };
			});
			const { pkg, install, version, signal } = admitted;
			const requireInstalled = () => {
				if (signal.aborted || !ctx.communityEnabled || ctx.disposed) throw new PluginHostError(409, "The plugin update was cancelled.");
				const state = readState(stateFile), current = packages.get(id);
				const live = state.communityEnabled && current === pkg && attestedUpdate(pkg, state);
				if (!live || live.repository !== install.repository || live.revision !== install.revision || live.tree !== install.tree) throw new PluginHostError(409, "The installed plugin changed while checking for updates.");
			};
			try {
				const { listing, release, zip } = await load({ repository: install.repository, version }, signal);
				if (signal.aborted) throw new PluginHostError(409, "The plugin update was cancelled.");
				if (listing.id !== id || listing.repository !== install.repository || release.sha256 !== sha256 || !compatibleUpdate(release) || compareCommunityVersions(release.version, version) <= 0) throw new PluginHostError(409, "This exact update is no longer available.");
				try { verifyCommunityUpdate(zip, id, release, deps.appVersion); }
				catch (error) {
					await enqueue(async () => {
						requireInstalled();
						const ready = updates.read(id)?.metadata;
						// A failed fetch/validation must not make an already-verified
						// Ready artifact of the same pin look like a crash tail.
						if (!ready || !matchesInstalled(ready, install, version) || ready.sha256 !== release.sha256 || ready.version !== release.version) {
							recordTerminalFailure(stageBinding(id, install, release));
						}
					});
					throw new PluginHostError(409, `Cannot stage this update: ${errorText(error)}.`);
				}
				await enqueue(async () => {
					requireInstalled();
					saveStagedUpdate(stageBinding(id, install, release), zip, requireInstalled);
				});
			} catch (error) {
				if (signal.aborted || ctx.disposed) throw new PluginHostError(409, "The plugin update was cancelled.");
				const failure = isPluginHostError(error) ? error.message : "Could not save the pending plugin update. No build changed.";
				if (packages.get(id) === pkg) updateFailures.set(id, failure);
				throw isPluginHostError(error) ? error : new PluginHostError(500, failure);
			} finally {
				if (updatesInFlight.get(id) === signal) { updatesInFlight.delete(id); change(); }
			}
		},
	};

	return {
		updates, bootUpdateHolds, updatesInFlight, updateFailures, waitingUpdates, failedReceiptWrites,
		pendingMatchesTree, clearStaleReceipt, cancelOptIn, settleCatalogRecoveries, scheduleAutomaticPass, startCommunity,
		api: { ...api, catalogRecoveryIssue, catalogUpdateSettings, updateGeneration },
	};
}
