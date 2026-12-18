import type { PluginUpdateSettings } from "../../../core/plugin-update-settings.ts";
import { readState } from "../state.ts";
import { PluginHostError } from "../types.ts";
import type { UpdateEnv } from "./env.ts";
import { attestedUpdate, bindsInstalled, matchesInstalled } from "./evidence.ts";

type CatalogView = Extract<PluginUpdateSettings, { source: "catalog" }>;
type Install = NonNullable<ReturnType<typeof attestedUpdate>>;

export function updateGeneration({ ctx, stateFile }: UpdateEnv): AbortSignal {
	ctx.assertOpen();
	if (!ctx.communityEnabled || !readState(stateFile).communityEnabled) throw new PluginHostError(409, "Community plugins are off.");
	return ctx.communityGeneration.signal;
}

export function catalogRecoveryIssue({ ctx, updateFailures }: UpdateEnv, id: string): string | undefined {
	return ctx.catalogRecoveryErrors[id] ?? (ctx.catalogRecoveries.has(id) ? updateFailures.get(id) ?? "An interrupted catalog update still needs recovery." : undefined);
}

function readSuppressedVersion(env: UpdateEnv, view: CatalogView, id: string, install: Install) {
	try {
		const failure = env.updates.readFailure(id);
		if (failure && bindsInstalled(failure, install)) view.suppressedVersion = failure.version;
	} catch { view.failure ??= "Could not read the previous plugin update result."; }
}

function readPending(env: UpdateEnv, view: CatalogView, id: string, install: Install, version: string) {
	const { updates, waitingUpdates } = env;
	try {
		const metadata = updates.read(id)?.metadata;
		if (metadata && matchesInstalled(metadata, install, version)) {
			const waiting = waitingUpdates.get(id);
			view.pending = { version: metadata.version, sha256: metadata.sha256, waiting: waiting && updates.identity(id) === waiting.identity ? waiting.reason : undefined };
		}
	} catch { view.failure ??= "Could not read the pending plugin update."; }
}

export function catalogUpdateSettings(env: UpdateEnv, id: string): PluginUpdateSettings {
	const { get, stateFile, updateFailures, bootUpdateHolds, updatesInFlight } = env;
	const pkg = get(id), version = pkg.info.manifest?.version ?? null;
	if (pkg.info.origin === "core") return { source: "core", version };
	updateGeneration(env);
	const recoveryFailure = catalogRecoveryIssue(env, id);
	if (recoveryFailure) return { source: "unverified", version, failure: recoveryFailure };
	const state = readState(stateFile);
	if (!state.catalog[id]) return { source: "manual", version, failure: updateFailures.get(id) };
	const install = attestedUpdate(env, pkg, state);
	if (!install || !version) return { source: "modified", version, failure: updateFailures.get(id) };
	const view: CatalogView = { source: "catalog", version, repository: install.repository, checking: bootUpdateHolds.has(id), staging: updatesInFlight.has(id), failure: updateFailures.get(id), automaticUpdates: state.automaticUpdates[id] === install.repository };
	readSuppressedVersion(env, view, id, install);
	readPending(env, view, id, install, version);
	return view;
}
