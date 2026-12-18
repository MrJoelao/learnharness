import { retireCatalogRecovery, catalogTreeDigest, type CatalogRecovery } from "../../community-plugin-files.ts";
import { verifyCommunityPluginPackage } from "../../community-plugin-package.ts";
import type { StagedCommunityUpdate } from "../../community-plugin-updates.ts";
import { errorText } from "../context.ts";
import type { CatalogInstall, State } from "../state.ts";
import type { Package } from "../types.ts";
import type { ApprovalCarry, UpdateEnv } from "./env.ts";
import { attestedUpdate, matchesInstalled } from "./evidence.ts";
import { clearStaleReceipt, recordTerminalFailure } from "./receipts.ts";

/** Compare recovered files to the exact persisted ZIP, never a new listing
 * or merely the manifest version. This is local evidence, not apply admission. */
export function pendingMatchesTree(id: string, metadata: StagedCommunityUpdate, zip: Buffer, target: string): boolean {
	const { files } = verifyCommunityPluginPackage(zip, { expectedId: id, expectedVersion: metadata.version, expectedSha256: metadata.sha256 });
	return !!catalogTreeDigest(target, files);
}

interface RecoveryJob { id: string; recovery: CatalogRecovery; pkg: Package; install: CatalogInstall; carries: ApprovalCarry[] }

function matchesCommittedPending(recovery: CatalogRecovery, install: CatalogInstall, metadata: StagedCommunityUpdate, version: string) {
	return metadata.installedTree === recovery.backupTree && metadata.repository === install.repository && metadata.version === version;
}

/** Proves a saved pending ZIP against the recovered build and discards it. Returns the proven outcome, if the pending file belongs to this recovery. */
function settleSavedPending(env: UpdateEnv, { id, recovery, pkg, install, carries }: RecoveryJob, metadata: StagedCommunityUpdate, identity: string): "rolled-back" | "committed" | undefined {
	const { updates, updateFailures } = env;
	const rolledBack = recovery.outcome === "rolled-back" && matchesInstalled(metadata, install, pkg.info.manifest!.version);
	const committed = recovery.outcome === "committed" && matchesCommittedPending(recovery, install, metadata, pkg.info.manifest!.version);
	if (!rolledBack && !committed) return;
	const zip = updates.read(id, true)?.zip;
	if (!zip || !pendingMatchesTree(id, metadata, zip, rolledBack ? recovery.incoming : recovery.live)) throw new Error("The pending ZIP could not be matched to the recovered build; the pending file was not changed");
	if (updates.identity(id) !== identity) throw new Error("The pending file changed during recovery");
	if (rolledBack) recordTerminalFailure(env, metadata);
	else carries.push({ id, from: metadata.installedRevision, to: pkg.info.revision });
	if (!updates.discard(id, identity)) throw new Error("The pending file changed during recovery");
	if (rolledBack) updateFailures.set(id, "The plugin update was interrupted. The previous build was restored. Use Update now to try again.");
	return rolledBack ? "rolled-back" : "committed";
}

function settleRecovery(env: UpdateEnv, job: RecoveryJob) {
	const { id, recovery, install } = job;
	const { updates, ctx } = env;
	const provedCommittedCopy = recovery.outcome === "committed" && recovery.candidateTree === install.tree;
	// The retained Browse copy proves this commit on its own. Leave
	// unrelated Settings pins for ordinary stale-stage preflight.
	const identity = provedCommittedCopy ? undefined : updates.identity(id);
	const saved = identity && updates.read(id);
	let remainingIdentity = identity, verified = provedCommittedCopy;
	if (saved && identity) {
		const outcome = settleSavedPending(env, job, saved.metadata, identity);
		if (outcome) verified = true;
		if (outcome === "rolled-back") remainingIdentity = undefined;
	}
	if (recovery.outcome === "rolled-back" && updates.identity(id) !== remainingIdentity) throw new Error("The pending file changed during recovery");
	retireCatalogRecovery(recovery, install.tree, verified);
	if (recovery.outcome === "committed") clearStaleReceipt(env, id, install);
	ctx.catalogRecoveries.delete(id);
}

export function settleCatalogRecoveries(env: UpdateEnv, state: State): ApprovalCarry[] {
	const carries: ApprovalCarry[] = [];
	for (const [id, recovery] of env.ctx.catalogRecoveries) {
		const pkg = env.ctx.packages.get(id), install = pkg && attestedUpdate(env, pkg, state);
		if (!install || !pkg?.info.manifest) continue;
		try { settleRecovery(env, { id, recovery, pkg, install, carries }); }
		catch (error) {
			// If proof or cleanup failed, don't attempt a publication with
			// unresolved evidence. Leave the storage intact for inspection.
			env.updateFailures.set(id, `Could not settle the interrupted plugin update: ${errorText(error)}. Close all hosts before inspecting the retained staging folders and plugin build.`);
		}
	}
	return carries;
}
