import { compareCommunityVersions } from "../../../core/community-catalog.ts";
import type { StagedCommunityUpdate } from "../../community-plugin-updates.ts";
import { readState, type CatalogInstall } from "../state.ts";
import type { Package } from "../types.ts";
import type { UpdateEnv } from "./env.ts";
import { attestedUpdate, bindsInstalled } from "./evidence.ts";

export function saveStagedUpdate({ updates, waitingUpdates }: UpdateEnv, binding: StagedCommunityUpdate, zip: Buffer, admit: () => void) {
	updates.write(binding, zip, admit);
	waitingUpdates.delete(binding.id);
}

export function recordTerminalFailure({ updates, failedReceiptWrites }: UpdateEnv, binding: StagedCommunityUpdate) {
	try { updates.writeFailure(binding); failedReceiptWrites.delete(binding.id); }
	catch (error) { failedReceiptWrites.add(binding.id); throw error; }
}

export function clearStaleReceipt({ updates }: UpdateEnv, id: string, install: CatalogInstall, newerStage?: string) {
	try {
		const failure = updates.readFailure(id);
		if (failure && (!bindsInstalled(failure, install) || (newerStage && compareCommunityVersions(newerStage, failure.version) > 0))) updates.discardFailure(id);
	} catch { /* An unreadable receipt must not undo an already committed build or stage. */ }
}

export function rejectPendingUpdate({ updates, updateFailures }: UpdateEnv, id: string, identity: string, reason: string) {
	try { if (!updates.discard(id, identity)) return; }
	catch { reason += "; the pending file could not be removed"; }
	updateFailures.set(id, `Could not finish the plugin update: ${reason}.`);
}

export function rejectTerminalPendingUpdate(env: UpdateEnv, binding: StagedCommunityUpdate, pkg: Package, identity: string, reason: string) {
	const { id } = binding;
	try {
		if (env.updates.identity(id) !== identity) return;
		const install = attestedUpdate(env, pkg, readState(env.stateFile));
		if (install && bindsInstalled(binding, install)) recordTerminalFailure(env, binding);
		else reason = "The installed catalog build changed";
	} catch { reason += "; the previous update result could not be saved"; }
	rejectPendingUpdate(env, id, identity, reason);
}
