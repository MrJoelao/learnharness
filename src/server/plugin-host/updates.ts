import { createCommunityUpdateStore } from "../community-plugin-updates.ts";
import { type PluginHostContext } from "./context.ts";
import { automaticUpdateClock, cancelOptIn, scheduleAutomaticPass } from "./updates/automatic.ts";
import type { UpdateEnv, UpdateHost } from "./updates/env.ts";
import { setAutomaticUpdates } from "./updates/preferences.ts";
import { clearStaleReceipt } from "./updates/receipts.ts";
import { pendingMatchesTree, settleCatalogRecoveries } from "./updates/recovery.ts";
import { catalogRecoveryIssue, catalogUpdateSettings, updateGeneration } from "./updates/settings.ts";
import { stageCatalogUpdate, type StageLoader } from "./updates/stage.ts";
import { startCommunity } from "./updates/start.ts";

export type { ApprovalCarry } from "./updates/env.ts";

/** Staged community updates, catalog recovery and automatic update passes. */
export function createUpdateOps(ctx: PluginHostContext, host: UpdateHost) {
	const env: UpdateEnv = {
		...host,
		ctx,
		updates: createCommunityUpdateStore(ctx.directory),
		bootUpdateHolds: new Set(),
		updatesInFlight: new Map(),
		updateFailures: new Map(),
		waitingUpdates: new Map(),
		automaticEpochs: new Map(),
		automaticDownloads: new Map(),
		failedReceiptWrites: new Set(),
		clock: ctx.deps.automaticUpdateClock ?? automaticUpdateClock,
		automatic: { next: 0, running: false },
	};
	const { updates, bootUpdateHolds, updatesInFlight, updateFailures, waitingUpdates, failedReceiptWrites } = env;

	const api = {
		setAutomaticUpdates: (id: string, enabled: boolean) => setAutomaticUpdates(env, id, enabled),
		stageCatalogUpdate: (id: string, sha256: string, requestSignal: AbortSignal, load: StageLoader) => stageCatalogUpdate(env, id, sha256, requestSignal, load),
		catalogRecoveryIssue: (id: string) => catalogRecoveryIssue(env, id),
		catalogUpdateSettings: (id: string) => catalogUpdateSettings(env, id),
		updateGeneration: () => updateGeneration(env),
	};

	return {
		updates, bootUpdateHolds, updatesInFlight, updateFailures, waitingUpdates, failedReceiptWrites,
		pendingMatchesTree,
		clearStaleReceipt: (id: string, install: Parameters<typeof clearStaleReceipt>[2], newerStage?: string) => clearStaleReceipt(env, id, install, newerStage),
		cancelOptIn: (id: string) => cancelOptIn(env, id),
		settleCatalogRecoveries: (state: Parameters<typeof settleCatalogRecoveries>[1]) => settleCatalogRecoveries(env, state),
		scheduleAutomaticPass: (bootCatalog?: Parameters<typeof scheduleAutomaticPass>[1]) => scheduleAutomaticPass(env, bootCatalog),
		startCommunity: (gate: AbortSignal) => startCommunity(env, gate),
		api,
	};
}
