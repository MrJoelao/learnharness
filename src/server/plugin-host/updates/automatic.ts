import { PLUGIN_API_VERSION } from "../../../core/plugins.ts";
import { compareCommunityVersions, compatibleCommunityRelease, type CommunityFeed, type CommunityListing, type CommunityRelease } from "../../../core/community-catalog.ts";
import { verifyCommunityUpdate } from "../../community-plugin-updates.ts";
import { errorText } from "../context.ts";
import { readState, type CatalogInstall, type State } from "../state.ts";
import type { Package } from "../types.ts";
import type { BootCatalog, UpdateClock, UpdateEnv } from "./env.ts";
import { attestedUpdate, bindsInstalled, stageBinding, type StagedBinding } from "./evidence.ts";
import { clearStaleReceipt, recordTerminalFailure, saveStagedUpdate } from "./receipts.ts";
import { catalogRecoveryIssue } from "./settings.ts";

const AUTOMATIC_PERIOD = 24 * 60 * 60 * 1000;

export const automaticUpdateClock: UpdateClock = {
	now: () => performance.now(),
	schedule(run, delay) { const timer = setTimeout(run, delay); timer.unref(); return () => clearTimeout(timer); },
};

interface Candidate { id: string; pkg: Package; install: CatalogInstall; original: StagedBinding; signal: AbortSignal }

function optInSignal({ automaticEpochs }: UpdateEnv, id: string) {
	let controller = automaticEpochs.get(id);
	if (!controller) { controller = new AbortController(); automaticEpochs.set(id, controller); }
	return controller.signal;
}

export function cancelOptIn({ automaticEpochs, automaticDownloads, updatesInFlight }: UpdateEnv, id: string) {
	automaticEpochs.get(id)?.abort();
	automaticEpochs.delete(id);
	const automatic = automaticDownloads.get(id);
	if (automatic && updatesInFlight.get(id) === automatic) updatesInFlight.delete(id);
	automaticDownloads.delete(id);
}

function canSchedule({ ctx, automatic }: UpdateEnv): boolean {
	const { deps } = ctx;
	const hostReady = ctx.bootUpdatesSettled && ctx.communityEnabled && !ctx.disposed;
	const idle = !automatic.running && !ctx.cancelAutomaticTimer;
	return hostReady && idle && !!deps.readCommunityCatalog && !!deps.downloadCommunityUpdate;
}

export function scheduleAutomaticPass(env: UpdateEnv, bootCatalog?: BootCatalog) {
	const { ctx, clock, automatic, background } = env;
	if (!canSchedule(env)) return;
	const gate = ctx.communityGeneration.signal;
	ctx.cancelAutomaticTimer = clock.schedule(() => {
		ctx.cancelAutomaticTimer = undefined;
		if (gate.aborted || ctx.disposed) return;
		if (clock.now() < automatic.next) { scheduleAutomaticPass(env); return; }
		automatic.running = true;
		background(runAutomaticPass(env, gate, bootCatalog).finally(() => { automatic.running = false; scheduleAutomaticPass(env); }));
	}, Math.max(0, automatic.next - clock.now()));
}

function candidateFor(env: UpdateEnv, gate: AbortSignal, state: State, id: string, repository: string): Candidate[] {
	const pkg = env.ctx.packages.get(id), install = pkg && attestedUpdate(env, pkg, state);
	if (!pkg || !install || install.repository !== repository) return [];
	if (catalogRecoveryIssue(env, id) || env.failedReceiptWrites.has(id) || env.updatesInFlight.has(id)) return [];
	try { if (env.updates.identity(id)) return []; } catch { return []; }
	const original = { repository: install.repository, installedRevision: install.revision, installedTree: install.tree };
	return [{ id, pkg, install, original, signal: AbortSignal.any([gate, optInSignal(env, id)]) }];
}

function collectCandidates(env: UpdateEnv, gate: AbortSignal): Promise<Candidate[]> {
	const { ctx, clock, automatic, stateFile, updates, updatesInFlight, failedReceiptWrites } = env;
	return env.enqueue(async () => {
		if (gate.aborted || ctx.disposed || !ctx.communityEnabled) return [];
		// Reserve the cadence slot before I/O so even a storage error
		// cannot re-arm an immediate retry loop.
		automatic.next = clock.now() + AUTOMATIC_PERIOD;
		const state = readState(stateFile);
		if (!state.communityEnabled) return [];
		return Object.entries(state.automaticUpdates).flatMap(([id, repository]) => candidateFor(env, gate, state, id, repository));
	});
}

function stillEligible(env: UpdateEnv, { id, pkg, install, original, signal }: Candidate): boolean {
	const { ctx, failedReceiptWrites, stateFile, updates } = env;
	if (signal.aborted || ctx.disposed || !ctx.communityEnabled || ctx.packages.get(id) !== pkg) return false;
	if (catalogRecoveryIssue(env, id) || failedReceiptWrites.has(id)) return false;
	const state = readState(stateFile), current = attestedUpdate(env, pkg, state);
	if (!state.communityEnabled || state.automaticUpdates[id] !== install.repository || !current) return false;
	return bindsInstalled(original, current) && !updates.identity(id);
}

/** Picks the release to download and reserves the in-flight slot for it. */
function reserveRelease(env: UpdateEnv, candidate: Candidate, listing: CommunityListing): Promise<CommunityRelease | undefined> {
	const { id, pkg, install, signal } = candidate;
	const { updates, updatesInFlight, automaticDownloads, updateFailures } = env;
	return env.enqueue(async () => {
		if (signal.aborted || updatesInFlight.has(id)) return;
		try {
			if (!stillEligible(env, candidate)) return;
			const failure = updates.readFailure(id);
			const excluded = failure && bindsInstalled(failure, install) ? failure.version : undefined;
			const target = compatibleCommunityRelease({ ...listing, releases: listing.releases.filter(release => release.version !== excluded) }, env.ctx.deps.appVersion, PLUGIN_API_VERSION);
			if (!target || compareCommunityVersions(target.version, pkg.info.manifest!.version) <= 0) return;
			updatesInFlight.set(id, signal);
			automaticDownloads.set(id, signal);
			updateFailures.delete(id);
			env.change();
			return target;
		} catch { return; }
	});
}

async function downloadAndStage(env: UpdateEnv, candidate: Candidate, listing: CommunityListing, release: CommunityRelease) {
	const { id, pkg, install, signal } = candidate;
	const { ctx, updatesInFlight, automaticDownloads, updateFailures } = env;
	const { deps } = ctx;
	const binding = stageBinding(id, install, release);
	try {
		const zip = await deps.downloadCommunityUpdate!(listing, release, signal);
		if (signal.aborted) return;
		try { verifyCommunityUpdate(zip, id, release, deps.appVersion); }
		catch (error) {
			await env.enqueue(async () => {
				if (!stillEligible(env, candidate) || updatesInFlight.get(id) !== signal) return;
				recordTerminalFailure(env, binding);
				updateFailures.set(id, `Cannot stage the automatic update: ${errorText(error)}.`);
			});
			return;
		}
		await env.enqueue(async () => {
			const admit = () => {
				if (updatesInFlight.get(id) !== signal || !stillEligible(env, candidate)) throw new Error("The automatic update was cancelled");
			};
			admit();
			saveStagedUpdate(env, binding, zip, admit);
			clearStaleReceipt(env, id, install, release.version);
		});
	} catch (error) {
		// Network errors, cancellations and staging I/O are not terminal
		// release outcomes. Never replace an existing receipt for them.
		if (!signal.aborted && ctx.packages.get(id) === pkg && updatesInFlight.get(id) === signal) updateFailures.set(id, `Could not download or stage the automatic update: ${errorText(error)}.`);
	} finally {
		if (automaticDownloads.get(id) === signal) automaticDownloads.delete(id);
		if (updatesInFlight.get(id) === signal) { updatesInFlight.delete(id); env.change(); }
	}
}

async function runAutomaticPass(env: UpdateEnv, gate: AbortSignal, bootCatalog?: BootCatalog) {
	const candidates = await collectCandidates(env, gate);
	if (!candidates.length || gate.aborted) return;
	let feed: CommunityFeed | undefined;
	try { feed = bootCatalog ? bootCatalog.feed : await env.ctx.deps.readCommunityCatalog!(gate); }
	catch { return; }
	if (!feed || gate.aborted) return;
	for (const candidate of candidates) {
		const { id, install } = candidate;
		const listing = feed.plugins.find(plugin => plugin.id === id && plugin.repository === install.repository);
		if (!listing) continue;
		const release = await reserveRelease(env, candidate, listing);
		if (release) await downloadAndStage(env, candidate, listing, release);
	}
}
