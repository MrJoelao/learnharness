import type { CommunityFeed } from "../../../core/community-catalog.ts";
import { CatalogRollbackError, publishCatalogFiles } from "../../community-plugin-files.ts";
import { verifyCommunityUpdate, type StagedCommunityUpdate } from "../../community-plugin-updates.ts";
import { errorText } from "../context.ts";
import { readState, snapshot, writeState } from "../state.ts";
import type { Package } from "../types.ts";
import type { ApprovalCarry, UpdateEnv } from "./env.ts";
import { attestedUpdate, bindsInstalled, compatibleUpdate, matchesInstalled } from "./evidence.ts";
import { clearStaleReceipt, recordTerminalFailure, rejectPendingUpdate, rejectTerminalPendingUpdate } from "./receipts.ts";

/** Progress of one apply attempt, read by the failure path. */
interface ApplyRun { settled: boolean; cleanupError?: string; pkg?: Package; binding?: StagedCommunityUpdate }

/** Settles the pending file once the publication committed or rolled back. */
function settleApply(env: UpdateEnv, run: ApplyRun, id: string, identity: string, committed: boolean): boolean {
	const { updates, stateFile } = env;
	run.settled = true;
	try {
		if (updates.identity(id) !== identity) return false;
		const restored = !committed && run.binding && run.pkg && attestedUpdate(env, run.pkg, readState(stateFile));
		if (restored && run.binding && bindsInstalled(run.binding, restored)) recordTerminalFailure(env, run.binding);
	} catch { run.cleanupError = "The previous update result could not be saved."; return false; }
	try { return updates.discard(id, identity); }
	catch { run.cleanupError = "The pending file could not be removed."; return false; }
}

function failApply(env: UpdateEnv, run: ApplyRun, id: string, identity: string, error: unknown) {
	const { pkg, binding, settled, cleanupError } = run;
	const reason = errorText(error);
	if (error instanceof CatalogRollbackError && pkg) {
		// Don't activate a package whose on-disk files might no longer
		// match this snapshot. Leave the evidence for restart recovery.
		pkg.blocked = true; pkg.info.status = "error"; pkg.info.error = reason;
		env.updateFailures.set(id, reason);
	} else if (!settled) {
		if (binding && pkg) rejectTerminalPendingUpdate(env, binding, pkg, identity, reason);
		else rejectPendingUpdate(env, id, identity, reason);
	} else env.updateFailures.set(id, `Could not finish the plugin update: ${reason}.${cleanupError ? ` ${cleanupError}` : ""}`);
}

/** Finds the exact compatible release the pending file was staged from. */
function pendingRelease(env: UpdateEnv, catalog: CommunityFeed, id: string, metadata: StagedCommunityUpdate) {
	const listing = catalog.plugins.find(listing => listing.id === id && listing.repository === metadata.repository);
	const release = listing?.releases.find(release => release.version === metadata.version && release.sha256 === metadata.sha256 && compatibleUpdate(env, release));
	if (!release) throw new Error("The catalog no longer offers this exact compatible release");
	return release;
}

export function applyPendingUpdate(env: UpdateEnv, id: string, identity: string, catalog: CommunityFeed): ApprovalCarry | undefined {
	const { updates, ctx, stateFile } = env;
	const { packages, directory, deps } = ctx;
	const run: ApplyRun = { settled: false };
	try {
		if (updates.identity(id) !== identity) return;
		const pending = updates.read(id, true);
		if (!pending?.zip) throw new Error("Pending update is missing or incomplete");
		const { metadata, zip } = pending;
		const state = readState(stateFile);
		if (!state.communityEnabled) return;
		const pkg = run.pkg = packages.get(id);
		const install = pkg && attestedUpdate(env, pkg, state);
		if (!pkg || !install || !matchesInstalled(metadata, install, pkg.info.manifest!.version) || pkg.everActivated) throw new Error("The installed catalog build changed");
		run.binding = metadata;
		const release = pendingRelease(env, catalog, id, metadata);
		const files = verifyCommunityUpdate(zip, id, release, deps.appVersion), root = pkg.rootDirectory;
		if (updates.identity(id) !== identity) return;
		let candidate: Package | undefined;
		publishCatalogFiles(directory, id, files, tree => {
			candidate = snapshot(root, id, deps.appVersion, "community");
			candidate.info.repository = install.repository;
			candidate.info.enabled = state.enabled[id] === true;
			state.catalog[id] = { repository: install.repository, revision: candidate.info.revision, tree };
			writeState(stateFile, state);
		}, install.tree, committed => settleApply(env, run, id, identity, committed));
		packages.set(id, candidate!);
		clearStaleReceipt(env, id, state.catalog[id]!);
		if (run.cleanupError) env.updateFailures.set(id, run.cleanupError);
		else env.updateFailures.delete(id);
		return { id, from: metadata.installedRevision, to: candidate!.info.revision };
	} catch (error) { failApply(env, run, id, identity, error); }
}
