import { errorText } from "../context.ts";
import type { State } from "../state.ts";
import type { UpdateEnv } from "./env.ts";
import { attestedUpdate, bindsInstalled, matchesInstalled } from "./evidence.ts";
import { rejectPendingUpdate } from "./receipts.ts";

function readFailureReceipt({ updates }: UpdateEnv, id: string) {
	try { return updates.readFailure(id); } catch { return undefined; /* A manual stage does not depend on reading a receipt. */ }
}

/** Returns true when the pending update may still be applied at boot. */
function preflightOne(env: UpdateEnv, state: State, id: string, identity: string): boolean {
	const { updates, ctx } = env;
	if (updates.identity(id) !== identity) return false;
	const metadata = updates.read(id)?.metadata;
	const pkg = ctx.packages.get(id), install = pkg && attestedUpdate(env, pkg, state);
	if (!metadata || !pkg?.info.manifest || !install || !matchesInstalled(metadata, install, pkg.info.manifest.version)) {
		rejectPendingUpdate(env, id, identity, "The installed catalog build changed");
		return false;
	}
	const failure = readFailureReceipt(env, id);
	// A crash can land after the terminal receipt but before the
	// pending ZIP was removed. Do not replay that exact artifact.
	if (failure && bindsInstalled(failure, install) && failure.version === metadata.version && failure.sha256 === metadata.sha256) {
		updates.discard(id, identity);
		return false;
	}
	return true;
}

export function preflightPendingUpdates(env: UpdateEnv, state: State): Map<string, string> {
	const { updates, ctx, coreIds } = env;
	const eligible = new Map<string, string>();
	let pending: Map<string, string>;
	try { pending = updates.entries(); }
	catch { return eligible; /* Never follow or mutate an unsafe staging folder. */ }
	for (const [id, identity] of pending) {
		if (coreIds.has(id) || ctx.catalogRecoveries.has(id) || Object.hasOwn(ctx.bootstrapErrors, id)) continue;
		try { if (preflightOne(env, state, id, identity)) eligible.set(id, identity); }
		catch (error) { rejectPendingUpdate(env, id, identity, errorText(error)); }
	}
	return eligible;
}
