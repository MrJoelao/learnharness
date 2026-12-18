import { compareCommunityVersions, type CommunityListing, type CommunityRelease } from "../../../core/community-catalog.ts";
import { verifyCommunityUpdate } from "../../community-plugin-updates.ts";
import { errorText } from "../context.ts";
import { readState, type CatalogInstall } from "../state.ts";
import { PluginHostError, isPluginHostError, type Package } from "../types.ts";
import type { UpdateEnv } from "./env.ts";
import { attestedUpdate, compatibleUpdate, matchesInstalled, stageBinding } from "./evidence.ts";
import { recordTerminalFailure, saveStagedUpdate } from "./receipts.ts";
import { catalogRecoveryIssue, updateGeneration } from "./settings.ts";

export type StageLoader = (installed: { repository: string; version: string }, signal: AbortSignal) => Promise<{ listing: CommunityListing; release: CommunityRelease; zip: Buffer }>;

interface Admitted { pkg: Package; install: CatalogInstall; version: string; signal: AbortSignal }

const cancelled = () => new PluginHostError(409, "The plugin update was cancelled.");

function admitStage(env: UpdateEnv, id: string, requestSignal: AbortSignal): Promise<Admitted> {
	const { stateFile, updates, updatesInFlight, updateFailures, failedReceiptWrites } = env;
	return env.enqueue(async () => {
		env.ctx.assertOpen(); await env.initializeInternal();
		const signal = AbortSignal.any([updateGeneration(env), requestSignal]);
		if (signal.aborted) throw cancelled();
		const recoveryFailure = catalogRecoveryIssue(env, id);
		if (recoveryFailure) throw new PluginHostError(409, recoveryFailure);
		const pkg = env.get(id), install = attestedUpdate(env, pkg, readState(stateFile));
		if (!install) throw new PluginHostError(409, "Only unchanged catalog builds can be updated here.");
		if (updatesInFlight.has(id)) throw new PluginHostError(409, "An update is already downloading for this plugin.");
		updates.discardFailure(id); // Explicit retry resets suppression, independent of opt-in.
		failedReceiptWrites.delete(id);
		updatesInFlight.set(id, signal);
		updateFailures.delete(id);
		env.change();
		return { pkg, install, version: pkg.info.manifest!.version, signal };
	});
}

function assertInstalledUnchanged(env: UpdateEnv, id: string, { pkg, install, signal }: Admitted) {
	if (signal.aborted || !env.ctx.communityEnabled || env.ctx.disposed) throw cancelled();
	const state = readState(env.stateFile), current = env.ctx.packages.get(id);
	const live = state.communityEnabled && current === pkg && attestedUpdate(env, pkg, state);
	if (!live || live.repository !== install.repository || live.revision !== install.revision || live.tree !== install.tree) throw new PluginHostError(409, "The installed plugin changed while checking for updates.");
}

async function loadAndStage(env: UpdateEnv, id: string, sha256: string, load: StageLoader, admitted: Admitted) {
	const { install, version, signal } = admitted;
	const requireInstalled = () => assertInstalledUnchanged(env, id, admitted);
	const { listing, release, zip } = await load({ repository: install.repository, version }, signal);
	if (signal.aborted) throw cancelled();
	const offered = listing.id === id && listing.repository === install.repository && release.sha256 === sha256;
	if (!offered || !compatibleUpdate(env, release) || compareCommunityVersions(release.version, version) <= 0) throw new PluginHostError(409, "This exact update is no longer available.");
	try { verifyCommunityUpdate(zip, id, release, env.ctx.deps.appVersion); }
	catch (error) {
		await env.enqueue(async () => {
			requireInstalled();
			const ready = env.updates.read(id)?.metadata;
			// A failed fetch/validation must not make an already-verified
			// Ready artifact of the same pin look like a crash tail.
			if (!ready || !matchesInstalled(ready, install, version) || ready.sha256 !== release.sha256 || ready.version !== release.version) {
				recordTerminalFailure(env, stageBinding(id, install, release));
			}
		});
		throw new PluginHostError(409, `Cannot stage this update: ${errorText(error)}.`);
	}
	await env.enqueue(async () => {
		requireInstalled();
		saveStagedUpdate(env, stageBinding(id, install, release), zip, requireInstalled);
	});
}

export async function stageCatalogUpdate(env: UpdateEnv, id: string, sha256: string, requestSignal: AbortSignal, load: StageLoader): Promise<void> {
	const admitted = await admitStage(env, id, requestSignal);
	const { pkg, signal } = admitted;
	try { await loadAndStage(env, id, sha256, load, admitted); }
	catch (error) {
		if (signal.aborted || env.ctx.disposed) throw cancelled();
		const failure = isPluginHostError(error) ? error.message : "Could not save the pending plugin update. No build changed.";
		if (env.ctx.packages.get(id) === pkg) env.updateFailures.set(id, failure);
		throw isPluginHostError(error) ? error : new PluginHostError(500, failure);
	} finally {
		if (env.updatesInFlight.get(id) === signal) { env.updatesInFlight.delete(id); env.change(); }
	}
}
