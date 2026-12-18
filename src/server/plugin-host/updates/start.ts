import type { CommunityFeed } from "../../../core/community-catalog.ts";
import { readState } from "../state.ts";
import { applyPendingUpdate } from "./apply.ts";
import { scheduleAutomaticPass } from "./automatic.ts";
import type { ApprovalCarry, UpdateEnv } from "./env.ts";
import { preflightPendingUpdates } from "./preflight.ts";
import { settleCatalogRecoveries } from "./recovery.ts";

async function applyPendingAtBoot(env: UpdateEnv, gate: AbortSignal, pending: ReadonlyMap<string, string>, catalog: CommunityFeed | undefined) {
	const { ctx } = env;
	if (gate.aborted || ctx.disposed || !ctx.communityEnabled) return;
	const carries: ApprovalCarry[] = [];
	for (const [id, identity] of pending) {
		const carry = catalog ? applyPendingUpdate(env, id, identity, catalog) : undefined;
		if (carry) carries.push(carry);
		if (!catalog) env.waitingUpdates.set(id, { identity, reason: "The catalog was unavailable at startup. The update will wait for another restart." });
	}
	await env.carryApprovals(carries);
	env.bootUpdateHolds.clear();
	ctx.bootUpdatesSettled = true;
	scheduleAutomaticPass(env, { feed: catalog });
	env.change();
	await env.resumeCommunity(readState(env.stateFile), pending);
}

export async function startCommunity(env: UpdateEnv, gate: AbortSignal) {
	const { ctx, enqueue } = env;
	const state = readState(env.stateFile);
	await env.carryApprovals(settleCatalogRecoveries(env, state));
	const pending = preflightPendingUpdates(env, state);
	for (const id of pending.keys()) env.bootUpdateHolds.add(id);
	// The feed request is outside the management queue. Off stays immediate,
	// and packages without a staged artifact can start normally.
	const resume = enqueue(async () => { if (!gate.aborted && !ctx.disposed) await env.resumeCommunity(readState(env.stateFile)); });
	if (!pending.size) {
		ctx.bootUpdatesSettled = true;
		scheduleAutomaticPass(env);
		return resume;
	}
	env.background(resume);
	let catalog: CommunityFeed | undefined;
	try { catalog = await ctx.deps.readCommunityCatalog?.(gate); } catch { /* No catalog decision; preserve pending intent. */ }
	if (gate.aborted || ctx.disposed) return;
	await enqueue(() => applyPendingAtBoot(env, gate, pending, catalog));
}
