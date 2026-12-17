import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";
import { PLUGIN_API_VERSION, PLUGIN_ID_PATTERN, parsePluginManifest } from "../../core/plugins.ts";
import { validatePluginSchema } from "../../core/plugin-validation.ts";
import { createPluginQuestionParameters } from "../../core/plugin-questions.ts";
import type { PluginQuestionVariant } from "../../core/plugin-questions.ts";
import type { NativePluginQuestionDefinition } from "../../agent/plugin-question-tools.ts";
import { createPluginProblemParameters, type NativePluginProblemDefinition } from "../../core/plugin-problems.ts";
import type { NativePluginProblemContribution } from "../../agent/plugin-problem-tools.ts";
import type { PluginFrontendContext, PluginInfo, PluginInference, PluginLearningData, PluginManifest, PluginNotification, PluginToolContext } from "../../core/plugins.ts";
import type { AnyAgentTool } from "../../agent/tool-execute.ts";
import type { PluginAgentService } from "../../core/plugin-agents.ts";
import type { PluginWorkerService } from "../../core/plugin-workers.ts";
import type { ServerEvent } from "../../core/events.ts";
import { safePluginDataDirectory } from "../../store/plugin-data-paths.ts";
import { PLUGIN_MODE_ID_PATTERN } from "../../core/plugin-modes.ts";
import type { PluginModeMetadata, PluginWorkspaceCreateContext } from "../../core/plugins.ts";
import { parseWorkspaceId, parseWorkspaceTitle, resolveWorkspaceAvailability, type WorkspaceAvailability, type WorkspaceDeletionJournalEntry, type WorkspaceId, type WorkspaceReconciliation, type WorkspaceRecord } from "../../core/workspaces.ts";
import type { PluginWorkspaceStateStore } from "../../core/ports.ts";
import { compareCommunityVersions, compatibleCommunityRelease, REPOSITORY_PATTERN, SHA256_PATTERN, type CommunityFeed, type CommunityListing, type CommunityRelease } from "../../core/community-catalog.ts";
import type { PluginUpdateSettings } from "../../core/plugin-update-settings.ts";
import { CatalogRollbackError, catalogTreeDigest, publishCatalogFiles, publishCatalogInstall, removeCatalogFiles, retireCatalogRecovery, STORE_SOURCE_FILE, type CatalogRecovery } from "../community-plugin-files.ts";
import { verifyCommunityPluginPackage } from "../community-plugin-package.ts";
import { errorText, type PluginHostContext } from "./context.ts";
import { createWorkspaceOps } from "./workspaces.ts";
import { createActivationOps, operationId, agentKinds } from "./activation.ts";
import { createLifecycleOps } from "./lifecycle.ts";
import { createUpdateOps, type ApprovalCarry } from "./updates.ts";
import { exists, object, safeSegment, regularFile, readStateSource, parseState, readState, writeState, pluginRoot, snapshot, type CatalogInstall, type State } from "./state.ts";
import { PluginHostError, isPluginHostError, type PluginHostDependencies, type Instructions, type Tools, type QuestionDefinition, type Activation, type Package } from "./types.ts";
import { catalogUpdateId, createCommunityUpdateStore, verifyCommunityUpdate, type StagedCommunityUpdate } from "../community-plugin-updates.ts";

/** Frozen per-turn provenance, admitted atomically with ordinary package contributions. */
export { PluginHostError, isPluginHostError };
export type { PluginHostDependencies };
export interface PluginQuestionContribution {
	pluginId: string;
	definition: QuestionDefinition;
	variant: PluginQuestionVariant;
	signal: AbortSignal;
	requireActive(): void;
}
export type PluginQuestionResolution =
	| { status: "available"; definition: QuestionDefinition; signal: AbortSignal; requireActive(): void }
	| { status: "incompatible" }
	| { status: "unavailable" };
export type PluginProblemResolution =
	| { status: "available"; definition: NativePluginProblemDefinition; signal: AbortSignal; requireActive(): void }
	| { status: "incompatible" | "unavailable" };
export interface PluginAgentContributions { instructions: string[]; tools: AnyAgentTool[]; questionTypes?: PluginQuestionContribution[]; problemTypes?: NativePluginProblemContribution[] }
// Common native provider subset: no punctuation, leading digit, or >64-char names.
const nativeToolName = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

const mimeTypes: Record<string, string> = {
	".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
	".woff": "font/woff", ".woff2": "font/woff2", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8",
};

const TrustedPluginsSchema = z.object({
	version: z.literal(1),
	approved: z.record(z.string(), z.object({
		revision: z.string().min(1),
		approvedAt: z.string(),
	})),
});


export function trustedPluginsPathFor(pluginDirectory: string): string {
	return path.resolve(/* turbopackIgnore: true */ pluginDirectory, "..", "sync", "trusted-plugins.json");
}

export function readTrustedCommunityRevisions(trustFile: string): Record<string, string> {
	try {
		const stat = fs.lstatSync(/* turbopackIgnore: true */ trustFile);
		if (stat.isSymbolicLink() || !stat.isFile()) return {};
		const raw = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ trustFile, "utf8"));
		const parsed = TrustedPluginsSchema.safeParse(raw);
		if (!parsed.success) return {};
		const out: Record<string, string> = Object.create(null);
		for (const [id, entry] of Object.entries(parsed.data.approved)) {
			out[id] = entry.revision;
		}
		return out;
	} catch {
		return {};
	}
}

export function recordTrustedCommunityPlugin(trustFile: string, id: string, revision: string): void {
	const syncDir = path.dirname(trustFile);
	try {
		const dirStat = fs.lstatSync(/* turbopackIgnore: true */ syncDir);
		if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
			throw new PluginHostError(500, "Unsafe sync trust directory");
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			if (error instanceof PluginHostError) throw error;
			throw new PluginHostError(500, "Unsafe sync trust directory");
		}
	}
	let data: z.infer<typeof TrustedPluginsSchema> = { version: 1, approved: {} };
	let fileExists = false;
	try {
		const stat = fs.lstatSync(/* turbopackIgnore: true */ trustFile);
		if (stat.isSymbolicLink() || !stat.isFile()) {
			throw new PluginHostError(500, "Unsafe trusted-plugins.json");
		}
		fileExists = true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			if (error instanceof PluginHostError) throw error;
			throw new PluginHostError(500, "Unsafe trusted-plugins.json");
		}
	}
	if (fileExists) {
		try {
			const parsed = TrustedPluginsSchema.safeParse(JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ trustFile, "utf8")));
			if (!parsed.success) throw new PluginHostError(500, "Corrupt trusted-plugins.json");
			data = parsed.data;
		} catch (error) {
			if (error instanceof PluginHostError) throw error;
			throw new PluginHostError(500, "Corrupt trusted-plugins.json");
		}
	}
	data.approved[id] = { revision, approvedAt: new Date().toISOString() };
	fs.mkdirSync(syncDir, { recursive: true });
	writeFileAtomicSync(trustFile, `${JSON.stringify(data, null, 2)}\n`);
}

export function computeCommunityPluginRevision(rootDirectory: string, id: string, appVersion: string): string {
	return snapshot(rootDirectory, id, appVersion, "community").info.revision;
}

/** Injectable, trusted-local-code host. Importing this module does no IO. */
export function createPluginHost(deps: PluginHostDependencies) {
	// Installed packages/state are runtime inputs, not build-time dependencies.
	const directory = path.resolve(/* turbopackIgnore: true */ deps.directory);
	const stateFile = path.resolve(/* turbopackIgnore: true */ directory, "..", "plugins-state.json");
	const trustFile = trustedPluginsPathFor(directory);
	const approveCommunityPlugin = async (id: string, revision: string): Promise<void> => {
		if (deps.onApproveCommunityPlugin) {
			await deps.onApproveCommunityPlugin(id, revision);
			return;
		}
		recordTrustedCommunityPlugin(trustFile, id, revision);
	};
	const carryApprovals = async (carries: readonly ApprovalCarry[]): Promise<void> => {
		if (!carries.length) return;
		const trusted = readTrustedCommunityRevisions(trustFile);
		for (const { id, from, to } of carries) if (trusted[id] === from) await approveCommunityPlugin(id, to);
	};
	const core = deps.core ? { ...deps.core, ids: Object.freeze([...deps.core.ids]) } : undefined;
	const coreIds = new Set(core?.ids ?? []);
	if (core && (coreIds.size !== core.ids.length || core.ids.some(id => typeof id !== "string" || !PLUGIN_ID_PATTERN.test(id)))) throw new Error("Invalid core plugin catalog");
	if (core) {
		const code = path.resolve(/* turbopackIgnore: true */ core.directory);
		const data = path.resolve(/* turbopackIgnore: true */ core.dataDirectory);
		const relative = path.relative(code, data);
		if (relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) throw new Error("Core plugin data must be outside app-owned code");
	}
	const coreData = core ? { directory: core.dataDirectory, ids: core.ids } : undefined;
	const packages = new Map<string, Package>();
	const retiredCatalogIds = new Set<string>();
	const questionControllers = new WeakMap<QuestionDefinition, AbortController>();
	const problemControllers = new WeakMap<NativePluginProblemDefinition, AbortController>();
	let serial: Promise<unknown> = Promise.resolve();
	let disposing: Promise<void> | undefined;
	const assertOpen = () => { if (ctx.disposed) throw new PluginHostError(503, "Plugin host is disposed"); };
	const change = () => { if (ctx.disposed) return; try { deps.onChange?.(ctx.communityEnabled); } catch { /* Observers do not own host lifecycle. */ } };
	const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
		const result = serial.then(fn); serial = result.catch(() => {}); return result;
	};
	const get = (id: string) => { const pkg = packages.get(id); if (!pkg) throw new PluginHostError(404, `Unknown plugin: ${id}`); return pkg; };
	const live = (pkg: Package, activation: Activation) => !ctx.disposed && (pkg.info.origin === "core" || ctx.communityEnabled) && pkg.activation === activation && !activation.controller.signal.aborted;
	const ctx: PluginHostContext = {
		deps, directory, coreData, packages, initialized: false, assertOpen, live,
		disposed: false, communityEnabled: false, communityGeneration: new AbortController(),
		catalogRecoveries: new Map(), catalogRecoveryErrors: Object.create(null), bootstrapErrors: Object.create(null),
		bootUpdatesSettled: false, cancelAutomaticTimer: undefined,
		communityStartup: undefined, communityOffEpoch: 0, communityModeError: undefined, conflicts: [],
	};
	const workspaceOps = createWorkspaceOps(ctx);
	const updateOps = createUpdateOps(ctx, { stateFile, coreIds, get, enqueue, change, background, initializeInternal: () => lifecycleOps.initializeInternal(), resumeCommunity: (state, only) => lifecycleOps.resumeCommunity(state, only), carryApprovals });
	const { updates, bootUpdateHolds, updatesInFlight, updateFailures, waitingUpdates, failedReceiptWrites, pendingMatchesTree, clearStaleReceipt, cancelOptIn, settleCatalogRecoveries, scheduleAutomaticPass, startCommunity } = updateOps;

	const activationOps = createActivationOps(ctx, { change, enqueue, background, bootUpdateHolds, trustedRevisions: () => readTrustedCommunityRevisions(trustFile), questionControllers, problemControllers });
	const { activate, deactivate, stopCommunity } = activationOps;
	const lifecycleOps = createLifecycleOps(ctx, { stateFile, coreIds, coreDirectory: core?.directory, retiredCatalogIds, enqueue, change, background, activate, deactivate, stopCommunity, updateOps, workspaceOps });
	const { discover, resumeCommunity, initializeInternal, disableCommunity, retainedCatalogRoot, requireCatalogRestart } = lifecycleOps;
	function background(task: Promise<void>) {
		void task.catch(error => { if (!ctx.disposed) console.error("Community plugin lifecycle failed:", errorText(error)); });
	}

	function catalogAction(listing: CommunityListing, release: CommunityRelease): "Install" | "Update" | null {
		if (!ctx.communityEnabled || coreIds.has(listing.id) || !PLUGIN_ID_PATTERN.test(listing.id) || Object.hasOwn(deps.installationErrors ?? {}, listing.id) || Object.hasOwn(ctx.bootstrapErrors, listing.id) || ctx.catalogRecoveries.has(listing.id)) return null;
		pluginRoot(directory);
		const root = path.join(directory, listing.id);
		const pkg = packages.get(listing.id), state = readState(stateFile), previous = state.catalog[listing.id];
		const retained = retainedCatalogRoot(listing.id, state);
		if (!exists(root) || (retained && previous?.repository === listing.repository)) return pkg && (!pkg.blocked || pkg.info.manifest) ? null : "Install";
		if (!pkg?.info.manifest || pkg.info.enabled || pkg.activation || pkg.restart || pkg.blocked) return null;
		if (previous?.repository !== listing.repository || previous.revision !== pkg.info.revision || state.enabled[listing.id] === true || compareCommunityVersions(release.version, pkg.info.manifest.version) <= 0 || pkg.retiring) return null;
		try { pluginRoot(root); } catch { return null; }
		return catalogTreeDigest(path.join(root, "dist")) === previous.tree ? "Update" : null;
	}
	function catalogUninstallable(id: string, repository: string, state = readState(stateFile)): boolean {
		if (!ctx.communityEnabled || !state.communityEnabled || coreIds.has(id) || !PLUGIN_ID_PATTERN.test(id) || Object.hasOwn(deps.installationErrors ?? {}, id) || Object.hasOwn(ctx.bootstrapErrors, id) || ctx.catalogRecoveries.has(id)) return false;
		const pkg = packages.get(id), previous = state.catalog[id];
		if (!pkg?.info.manifest || pkg.blocked || previous?.repository !== repository || previous.revision !== pkg.info.revision) return false;
		const root = path.join(directory, id);
		try { pluginRoot(directory); pluginRoot(root); }
		catch { return false; }
		return catalogTreeDigest(path.join(root, "dist")) === previous.tree;
	}

	/** Repository installs record no attested tree, only their source marker. */
	function storeUninstallable(id: string, state = readState(stateFile)): boolean {
		if (!ctx.communityEnabled || !state.communityEnabled || coreIds.has(id) || Object.hasOwn(deps.installationErrors ?? {}, id)) return false;
		const pkg = packages.get(id);
		if (!pkg?.info.manifest || pkg.blocked || !pkg.info.storeSource) return false;
		const root = path.join(directory, id);
		try { pluginRoot(directory); pluginRoot(root); }
		catch { return false; }
		return catalogTreeDigest(path.join(root, "dist")) !== undefined;
	}

	function removable(pkg: Package, state: State): boolean {
		return pkg.info.repository ? catalogUninstallable(pkg.info.id, pkg.info.repository, state) : storeUninstallable(pkg.info.id, state);
	}
	function canUninstall(pkg: Package, state: State): boolean {
		return !pkg.info.enabled && !pkg.activation && !pkg.retiring && state.enabled[pkg.info.id] !== true && pkg.info.status === "disabled";
	}
	/** One synchronous per-turn snapshot. Failed packages contribute nothing, not even instructions. */
	function agentContributions(context: PluginToolContext, reservedToolNames: readonly string[]): PluginAgentContributions {
		assertOpen();
		if (!ctx.initialized) throw new PluginHostError(503, "Plugin host is not ctx.initialized");
		if (!context || typeof context.chatId !== "string" || !context.chatId.trim() || !agentKinds.includes(context.agent)) throw new PluginHostError(400, "Invalid plugin tool context");
		const turn = Object.freeze({ chatId: context.chatId, agent: context.agent });
		const names = new Set(reservedToolNames);
		const result: PluginAgentContributions = { instructions: [], tools: [] };
		// Capture ALL registration lists before any factory can change registrations.
		const contributions = [...packages.keys()].sort().flatMap(id => {
			const pkg = packages.get(id)!, activation = pkg.activation;
			return pkg.info.enabled && activation?.ready && live(pkg, activation)
				? [{ pkg, activation, instructions: [...activation.instructions], factories: [...activation.tools], questions: [...activation.questions.values()], problems: [...activation.problems.values()] }]
				: [];
		});
		for (const { pkg, activation, instructions, factories, questions, problems } of contributions) {
			try {
				const texts = instructions.filter(item => item.agents.has(turn.agent)).map(item => item.text);
				const tools: AnyAgentTool[] = [];
				const packageNames = new Set<string>();
				for (const factory of factories.filter(item => item.agents.has(turn.agent))) {
					if (!live(pkg, activation)) break;
					const created: unknown = factory.create(turn);
					if (!Array.isArray(created)) {
						// A contract-violating async factory must not leak an unhandled rejection.
						if (created && typeof (created as { then?: unknown }).then === "function") void Promise.resolve(created).catch(() => {});
						throw new Error("Plugin tool factory must synchronously return a native tool array");
					}
					for (const tool of created as AnyAgentTool[]) {
						if (!tool || typeof tool.name !== "string" || !nativeToolName.test(tool.name)) throw new Error("Invalid native plugin tool name (letter/underscore first, letters/digits/_/-, max 64 characters)");
						if (names.has(tool.name) || packageNames.has(tool.name)) throw new Error(`Plugin tool name collision: ${tool.name}`);
						if (typeof tool.execute !== "function" || typeof tool.label !== "string" || typeof tool.description !== "string" ||
							(tool.prepareArguments !== undefined && typeof tool.prepareArguments !== "function") ||
							(tool.executionMode !== undefined && tool.executionMode !== "parallel" && tool.executionMode !== "sequential") ||
							(tool.replay !== undefined && tool.replay !== "safe" && tool.replay !== "never")) throw new Error(`Invalid native plugin tool definition: ${tool.name}`);
						try {
							validatePluginSchema(tool.parameters);
							if (tool.outputSchema !== undefined) validatePluginSchema(tool.outputSchema);
						} catch (error) { throw new Error(`Invalid native plugin tool schema (${tool.name}): ${errorText(error)}`); }
						packageNames.add(tool.name);
						const execute = tool.execute, prepare = tool.prepareArguments;
						const requireActive = () => { if (!live(pkg, activation)) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`); };
						tools.push({
							...tool,
							...(prepare ? { prepareArguments: args => { requireActive(); return prepare.call(tool, args); } } : {}),
							async execute(toolCallId, input, signal, onUpdate) {
								requireActive();
								const combined = signal ? AbortSignal.any([signal, activation.controller.signal]) : activation.controller.signal;
								combined.throwIfAborted();
								const output = await execute.call(tool, toolCallId, input, combined, onUpdate ? update => {
									if (live(pkg, activation) && !combined.aborted) onUpdate(update);
								} : undefined);
								combined.throwIfAborted();
								return output;
							},
						});
					}
				}
				const questionTypes: PluginQuestionContribution[] = [];
				const variant = turn.agent === "prober" ? "probe" : turn.agent === "teacher" ? "teach" : undefined;
				if (variant) for (const definition of questions) {
					const tool = definition[variant];
					if (!tool) continue;
					if (names.has(tool.toolName) || packageNames.has(tool.toolName)) throw new Error(`Plugin tool name collision: ${tool.toolName}`);
					validatePluginSchema(createPluginQuestionParameters(definition, variant));
					packageNames.add(tool.toolName);
					questionTypes.push(Object.freeze({
						pluginId: pkg.info.id, definition, variant, signal: activation.controller.signal,
						requireActive() { if (!live(pkg, activation)) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`); },
					}));
				}
				const problemTypes: NativePluginProblemContribution[] = [];
				if (turn.agent === "practice") for (const definition of problems) {
					const tool = definition.tool;
					if (names.has(tool.toolName) || packageNames.has(tool.toolName)) throw new Error(`Plugin tool name collision: ${tool.toolName}`);
					validatePluginSchema(createPluginProblemParameters(definition));
					packageNames.add(tool.toolName);
					problemTypes.push(Object.freeze({ pluginId: pkg.info.id, definition,
						signal: AbortSignal.any([activation.controller.signal, problemControllers.get(definition)!.signal]),
						requireActive() {
							if (!live(pkg, activation) || activation.problems.get(definition.id) !== definition) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`);
						} }));
				}
				if (!live(pkg, activation)) continue;
				for (const name of packageNames) names.add(name);
				result.instructions.push(...texts);
				result.tools.push(...tools);
				if (questionTypes.length) (result.questionTypes ??= []).push(...questionTypes);
				if (problemTypes.length) (result.problemTypes ??= []).push(...problemTypes);
				if (pkg.contributionWarning !== undefined) {
					delete pkg.contributionWarning;
					if (pkg.restart) pkg.info.error = pkg.restart;
					else delete pkg.info.error;
					change(); // The current loadout recovered; independent package diagnostics remain.
				}
			} catch (e) {
				if (!live(pkg, activation)) continue;
				const warning = `Agent contributions (${turn.agent}): ${errorText(e)}`;
				if (pkg.contributionWarning !== warning) {
					pkg.contributionWarning = warning;
					pkg.info.error = [pkg.restart, warning].filter(Boolean).join("; ");
					change(); // Activation stays active: views, assets and operations remain usable.
				}
			}
		}
		return result;
	}

	return {
		initialize: (options?: { backgroundCommunity: boolean }) => enqueue(initializeInternal)
			.then(() => options?.backgroundCommunity ? undefined : ctx.communityStartup),
		agentContributions,
		resolveQuestionType(pluginId: string, typeId: string, contractVersion: number): PluginQuestionResolution {
			assertOpen();
			if (!ctx.initialized) throw new PluginHostError(503, "Plugin host is not ctx.initialized");
			const pkg = packages.get(pluginId), activation = pkg?.activation;
			if (!pkg || !pkg.info.enabled || !activation?.ready || !live(pkg, activation)) return { status: "unavailable" };
			const definition = activation.questions.get(typeId);
			if (!definition) return { status: "unavailable" };
			if (definition.incompatibleContractVersions?.includes(contractVersion)) return { status: "incompatible" };
			if (definition.contractVersion !== contractVersion) return { status: "unavailable" };
			return { status: "available", definition, signal: AbortSignal.any([activation.controller.signal, questionControllers.get(definition)!.signal]),
				requireActive() {
					if (!live(pkg, activation) || activation.questions.get(typeId) !== definition) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`);
				} };
		},
		resolveProblemType(pluginId: string, typeId: string, contractVersion: number): PluginProblemResolution {
			assertOpen();
			if (!ctx.initialized) throw new PluginHostError(503, "Plugin host is not ctx.initialized");
			const pkg = packages.get(pluginId), activation = pkg?.activation;
			if (!pkg || !pkg.info.enabled || !activation?.ready || !live(pkg, activation)) return { status: "unavailable" };
			const definition = activation.problems.get(typeId);
			if (!definition) return { status: "unavailable" };
			if (definition.incompatibleContractVersions?.includes(contractVersion)) return { status: "incompatible" };
			if (definition.contractVersion !== contractVersion) return { status: "unavailable" };
			return { status: "available", definition, signal: AbortSignal.any([activation.controller.signal, problemControllers.get(definition)!.signal]),
				requireActive() {
					if (!live(pkg, activation) || activation.problems.get(typeId) !== definition) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`);
				} };
		},
		conflicts(): { id: string; error: string }[] { assertOpen(); return ctx.conflicts.map(value => ({ ...value })); },
		list(): PluginInfo[] {
			assertOpen();
			return [...packages.values()].map(({ info }) => ({ ...info, ...(info.manifest ? { manifest: { ...info.manifest } } : {}) })).sort((a, b) => a.id.localeCompare(b.id));
		},
		modes(): PluginModeMetadata[] {
			assertOpen();
			if (!ctx.initialized) throw new PluginHostError(503, "Plugin host is not ctx.initialized");
			return [...packages.values()].flatMap(pkg => {
				const activation = pkg.activation;
				if (!pkg.info.enabled || pkg.restart || !activation?.ready || !live(pkg, activation)) return [];
				return [...activation.modes.values()].map(mode => ({ ...mode.metadata }));
			}).sort((a, b) => a.name.localeCompare(b.name) || a.pluginId.localeCompare(b.pluginId) || a.id.localeCompare(b.id));
		},
		...workspaceOps.api,
		...updateOps.api,
		async createWorkspace(input: { pluginId: string; modeId: string; title?: string }): Promise<WorkspaceRecord> {
			assertOpen();
			if (!ctx.initialized) throw new PluginHostError(503, "Plugin host is not ctx.initialized");
			if (!deps.workspaces) throw new PluginHostError(503, "Workspace creation is unavailable");
			if (!input || typeof input !== "object" || typeof input.pluginId !== "string" || !PLUGIN_ID_PATTERN.test(input.pluginId)
				|| typeof input.modeId !== "string" || !PLUGIN_MODE_ID_PATTERN.test(input.modeId)) throw new PluginHostError(400, "Invalid workspace mode identity");
			const pkg = packages.get(input.pluginId), activation = pkg?.activation;
			if (!pkg || !pkg.info.enabled || pkg.restart || !activation?.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
			const mode = activation.modes.get(input.modeId);
			if (!mode) throw new PluginHostError(404, "Mode is not registered or available");
			let title: string;
			try { title = parseWorkspaceTitle(input.title ?? mode.metadata.name); } catch (error) { throw new PluginHostError(400, error instanceof Error ? error.message : "Invalid workspace title"); }
			const workspace = deps.workspaces.create({ pluginId: pkg.info.id, modeId: mode.metadata.id, title });
			try {
				const signal = activation.controller.signal;
				signal.throwIfAborted();
				await mode.initializeWorkspace(Object.freeze({
					workspace: Object.freeze({ ...workspace }), signal,
					storage: deps.workspaceStateStore?.open(activation.dataDirectory, workspace.id) ?? (() => { throw new PluginHostError(503, "Plugin workspace state storage is unavailable"); })(),
				}));
				if (!live(pkg, activation) || activation.modes.get(input.modeId) !== mode) throw new PluginHostError(409, "Mode became unavailable during workspace creation");
				deps.onWorkspaceChanged?.();
				return workspace;
			} catch (error) {
				const rollbackErrors: string[] = [];
				let recordDeleted = false;
				try { deps.workspaceStateStore?.remove(activation.dataDirectory, workspace.id); }
				catch (rollbackError) { rollbackErrors.push(`state namespace rollback failed: ${errorText(rollbackError)}`); }
				if (!rollbackErrors.length) {
					try {
						deps.workspaces.delete(workspace.id);
						recordDeleted = true;
					}
					catch (rollbackError) { rollbackErrors.push(`host record rollback failed: ${errorText(rollbackError)}`); }
				}
				if (!recordDeleted) {
					try { deps.onWorkspaceChanged?.(); } catch { /* ignore */ }
				}
				throw new PluginHostError(500, `Workspace initialization failed (${workspace.id}): ${errorText(error)}${rollbackErrors.length ? `; rollback diagnostics: ${rollbackErrors.join("; ")}${rollbackErrors.some(item => item.startsWith("state namespace")) ? "; host record rollback was skipped to preserve the workspace identity" : ""}; workspace remains identifiable for recovery` : "; workspace record and plugin state namespace were rolled back"}`);
			}
		},
		communityEnabled: () => ctx.communityEnabled,
		communityModeError: () => ctx.communityModeError,
		catalogAction,
		catalogUninstallable,
		catalogUninstallableIds(): string[] {
			try {
				const state = readState(stateFile);
				return [...packages.values()].filter(pkg => canUninstall(pkg, state) && removable(pkg, state)).map(pkg => pkg.info.id);
			} catch { return []; } // State failure must never hide the live Off fence.
		},
		/** Plugins that pass every permanent uninstall check; they may still need to be turned off and finish stopping. */
		catalogRemovableIds(): string[] {
			try {
				const state = readState(stateFile);
				return [...packages.values()].filter(pkg => removable(pkg, state)).map(pkg => pkg.info.id);
			} catch { return []; }
		},
		installFromCatalog(listing: CommunityListing, release: CommunityRelease, action: "Install" | "Update", files: ReadonlyMap<string, Buffer>, signal: AbortSignal): Promise<boolean> {
			return enqueue(async () => {
				assertOpen(); await initializeInternal();
				if (signal.aborted || catalogAction(listing, release) !== action) throw new PluginHostError(409, "Plugin availability changed. Refresh the plugin list.");
				const id = listing.id, root = path.join(directory, id), update = action === "Update";
				const previous = readStateSource(stateFile), state = parseState(previous);
				if (previous === undefined || !state.communityEnabled) throw new PluginHostError(409, "Community plugins are off.");
				// Capture the retained directory itself, not just its pathname, at
				// queued admission. No-live publication rechecks it after attesting.
				const retained = update ? undefined : fs.lstatSync(root, { bigint: true, throwIfNoEntry: false });
				if (retained && (!retained.isDirectory() || state.catalog[id]?.repository !== listing.repository || exists(path.join(root, "dist")))) throw new PluginHostError(409, "Plugin availability changed. Refresh the plugin list.");
				if (update && state.enabled[id] !== false) { state.enabled[id] = false; writeState(stateFile, state); }
				let candidate: Package | undefined;
				const attest = (stagedRoot: string, tree: string) => {
					candidate = snapshot(stagedRoot, id, deps.appVersion, "community");
					state.catalog[id] = { repository: listing.repository, revision: candidate.info.revision, tree };
					writeState(stateFile, state);
				};
				try {
					if (update) publishCatalogFiles(directory, id, files, tree => attest(root, tree), state.catalog[id]?.tree);
					else {
						publishCatalogInstall(directory, id, files, retained, (stagedRoot, tree) => {
							state.enabled[id] = false;
							delete state.automaticUpdates[id]; // A no-live install always needs a new opt-in.
							attest(stagedRoot, tree);
							return () => writeState(stateFile, previous);
						});
						// Revision and contents are path-independent; only retarget the
						// in-memory package after the staged bytes become live.
						candidate!.rootDirectory = root;
						candidate!.directory = path.join(root, "dist");
					}
				} catch (error) {
					const pkg = packages.get(listing.id);
					if (error instanceof CatalogRollbackError && pkg) {
						pkg.blocked = true; pkg.info.status = "error"; pkg.info.error = error.message;
						change();
					}
					throw new PluginHostError(500, `Could not publish the plugin build: ${errorText(error)}`);
				}
				candidate!.info.repository = listing.repository;
				if (update || retiredCatalogIds.has(listing.id)) requireCatalogRestart(candidate!, `Restart required before enabling this ${update ? "updated" : "reinstalled"} version`);
				packages.set(listing.id, candidate!);
				clearStaleReceipt(listing.id, state.catalog[listing.id]!);
				updateFailures.delete(listing.id);
				waitingUpdates.delete(listing.id);
				change(); // Deliberately no discovery or activation here.
				return candidate!.info.restartRequired === true;
			});
		},
		uninstallFromCatalog(id: string, repository: string, revision: string, signal: AbortSignal): Promise<void> {
			return enqueue(async () => {
				assertOpen(); await initializeInternal();
				const state = readState(stateFile);
				const pkg = packages.get(id);
				if (signal.aborted || !pkg || pkg.info.revision !== revision || !catalogUninstallable(id, repository, state)) throw new PluginHostError(409, "This catalog build cannot be uninstalled in its current state. Refresh the plugin list.");
				if (!canUninstall(pkg, state)) throw new PluginHostError(409, "Disable the plugin and let it finish stopping before uninstalling.");
				// Keep the disabled choice, provenance and data. Reset update
				// preferences and artifacts when the build removal commits.
				try {
					removeCatalogFiles(directory, id, state.catalog[id]!.tree, () => {
						if (catalogUpdateId(id)) { updates.discard(id); updates.discardFailure(id); }
						if (Object.hasOwn(state.automaticUpdates, id)) { delete state.automaticUpdates[id]; writeState(stateFile, state); }
					});
				} catch (error) { throw new PluginHostError(500, `Could not uninstall the plugin build: ${errorText(error)}`); }
				cancelOptIn(id);
				failedReceiptWrites.delete(id);
				if (pkg.everActivated || pkg.restart) retiredCatalogIds.add(id);
				packages.delete(id);
				updateFailures.delete(id);
				waitingUpdates.delete(id);
				change();
			});
		},
		uninstallFromStore(id: string, revision: string, signal: AbortSignal): Promise<void> {
			return enqueue(async () => {
				assertOpen(); await initializeInternal();
				const state = readState(stateFile);
				const pkg = packages.get(id);
				if (signal.aborted || !pkg || pkg.info.revision !== revision || !storeUninstallable(id, state)) throw new PluginHostError(409, "This catalog build cannot be uninstalled in its current state. Refresh the plugin list.");
				if (!canUninstall(pkg, state)) throw new PluginHostError(409, "Disable the plugin and let it finish stopping before uninstalling.");
				const root = path.join(directory, id);
				try {
					safePluginDataDirectory(directory, id, coreData, true); // Move any legacy in-package data out first.
					removeCatalogFiles(directory, id, catalogTreeDigest(path.join(root, "dist"))!);
					fs.rmSync(path.join(root, STORE_SOURCE_FILE), { force: true });
					if (!fs.readdirSync(root).length) fs.rmdirSync(root);
				} catch (error) { throw new PluginHostError(500, `Could not uninstall the plugin build: ${errorText(error)}`); }
				if (pkg.everActivated || pkg.restart) retiredCatalogIds.add(id);
				packages.delete(id);
				change();
			});
		},
		async setCommunityEnabled(enabled: boolean, options?: { background: boolean }): Promise<void> {
			if (!enabled) return disableCommunity(options?.background);
			const offEpoch = ctx.communityOffEpoch;
			let resume: Promise<void> | undefined;
			await enqueue(async () => {
				assertOpen(); await initializeInternal();
				if (ctx.communityEnabled || offEpoch !== ctx.communityOffEpoch) return;
				const state = readState(stateFile);
				state.communityEnabled = true;
				writeState(stateFile, state);
				// Leaving Restricted can settle terminal local recovery; it never
				// applies a pending update or fetches for it in this session.
				await carryApprovals(settleCatalogRecoveries(state));
				ctx.communityGeneration = new AbortController();
				ctx.communityModeError = undefined;
				ctx.communityEnabled = true;
				scheduleAutomaticPass();
				const gate = ctx.communityGeneration.signal;
				resume = enqueue(async () => {
					if (gate.aborted || ctx.disposed) return;
					const current = readState(stateFile);
					await discover(current, false);
					if (!gate.aborted) await resumeCommunity(current);
				});
				change();
			});
			if (resume) {
				if (options?.background) background(resume);
				else await resume;
			}
		},
		setEnabled(id: string, enabled: boolean, options?: { background: boolean }): Promise<void> {
			// Let a cooperative in-flight activation finish so queued teardown cannot deadlock.
			if (!enabled) {
				const activation = packages.get(id)?.activation;
				if (activation && !activation.ready) activation.controller.abort();
			}
			let retirement: Promise<void> | undefined;
			return enqueue(async () => {
				assertOpen(); await initializeInternal();
				if (!PLUGIN_ID_PATTERN.test(id) || typeof enabled !== "boolean") throw new PluginHostError(400, "Invalid plugin enable request");
				const pkg = get(id), recoveryFailure = ctx.catalogRecoveryErrors[id];
				if (enabled && recoveryFailure) throw new PluginHostError(409, recoveryFailure);
				if (enabled && pkg.info.origin === "community" && (!ctx.communityEnabled || pkg.retiring)) throw new PluginHostError(409, pkg.retiring ? "A previous plugin activation is still stopping." : "Community plugins are off.");
				if (enabled && pkg.info.restartRequired) throw new PluginHostError(409, pkg.restart ?? "Restart required before enabling this build");
				if (enabled) {
					let approvedRevisions: Record<string, string> | undefined;
					if (pkg.info.origin === "community") {
						let candidate: Package | undefined;
						try {
							candidate = (pkg.blocked && !pkg.info.manifest)
								? snapshot(pkg.rootDirectory, id, deps.appVersion, "community")
								: pkg;
						} catch {
							candidate = undefined;
						}
						if (candidate && !candidate.blocked && !candidate.restart && candidate.info.revision.length > 0) {
							await approveCommunityPlugin(id, candidate.info.revision);
							approvedRevisions = { [id]: candidate.info.revision };
						}
					}
					const state = readState(stateFile); // Recheck before overwriting externally changed state.
					state.enabled[id] = true; writeState(stateFile, state);
					if (pkg.activation?.ready) return;
					pkg.info.enabled = true;
					// Discover edits BEFORE first native evaluation or reactivation.
					await discover(state, true, approvedRevisions);
					const current = get(id);
					if (current === pkg) await activate(current);
				} else {
					const state = readState(stateFile); // Recheck before overwriting externally changed state.
					state.enabled[id] = false; writeState(stateFile, state);
					pkg.info.enabled = false;
					if (pkg.info.origin === "community") retirement = stopCommunity(pkg);
					else {
						delete pkg.contributionWarning;
						const failures = await deactivate(pkg);
						pkg.info.status = failures.length || pkg.blocked ? "error" : "disabled";
						pkg.info.error = failures.length ? `Cleanup: ${failures.join("; ")}` : pkg.restart ?? (pkg.blocked ? pkg.info.error : undefined);
					}
				}
				change();
				deps.onWorkspaceChanged?.();
			}).then(() => {
				if (retirement && options?.background) { background(retirement); return; }
				return retirement;
			});
		},
		refresh: () => enqueue(async () => {
			assertOpen();
			await initializeInternal();
			await discover(readState(stateFile));
			change();
			deps.onWorkspaceChanged?.();
		}),
		async call(id: string, operation: string, input?: unknown): Promise<unknown> {
			assertOpen();
			const pkg = get(id), activation = pkg.activation;
			if (!pkg.info.enabled || !activation?.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
			if (!operationId.test(operation)) throw new PluginHostError(400, "Invalid plugin operation id");
			const handler = activation.handlers.get(operation);
			if (!handler) throw new PluginHostError(404, `Unknown plugin operation: ${operation}`);
			return handler(input);
		},
		async convertDocument(id: string, request: Request): ReturnType<PluginFrontendContext["documents"]["toMarkdown"]> {
			assertOpen();
			const pkg = get(id), activation = pkg.activation;
			if (!pkg.info.enabled || !activation?.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
			const requireCurrent = () => {
				assertOpen();
				if (!pkg.info.enabled || !activation.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
				if (request.signal.aborted) throw new PluginHostError(409, "Document conversion was cancelled");
			};
			requireCurrent();
			if (!deps.convertDocument) throw new PluginHostError(503, "Document conversion is unavailable");
			const signal = AbortSignal.any([activation.controller.signal, request.signal]);
			try {
				const result = await deps.convertDocument(request, signal);
				requireCurrent();
				return result;
			} catch (error) { requireCurrent(); throw error; }
		},
		asset(id: string, segments: string[]): { bytes: Uint8Array; contentType: string } {
			assertOpen();
			const pkg = get(id), manifest = pkg.info.manifest;
			if (!pkg.info.enabled || pkg.info.status !== "active" || !manifest || pkg.blocked || !pkg.activation?.ready || !live(pkg, pkg.activation)) throw new PluginHostError(409, "Plugin assets are disabled or unavailable");
			if (!segments.length || !segments.every(safeSegment)) throw new PluginHostError(400, "Invalid plugin asset path");
			const file = segments.join("/");
			if (!(segments.length === 1 && (file === manifest.main || file === manifest.styles || (manifest.image && file === manifest.image))) && !(segments.length > 1 && segments[0] === "assets")) throw new PluginHostError(404, "Plugin asset is not allowlisted");
			if (segments.some(s => s === "data") || file === manifest.backend) throw new PluginHostError(404, "Private plugin file");
			try {
				if (pkg.info.origin === "core") pluginRoot(core!.directory);
				pluginRoot(pkg.rootDirectory); regularFile(pkg.directory, file);
			} catch { throw new PluginHostError(404, "Unknown or unsafe plugin asset"); }
			const bytes = pkg.files.get(file);
			if (!bytes) throw new PluginHostError(404, "Unknown plugin asset");
			return { bytes: Uint8Array.from(bytes), contentType: mimeTypes[path.extname(file).toLowerCase()] ?? "application/octet-stream" };
		},
		readme(id: string): string | null {
			assertOpen();
			const pkg = packages.get(id);
			if (!pkg) throw new PluginHostError(404, "Plugin not found");
			const candidates = [
				pkg.info.manifest?.readme ? path.join(/* turbopackIgnore: true */ pkg.rootDirectory, pkg.info.manifest.readme) : null,
				path.join(/* turbopackIgnore: true */ pkg.rootDirectory, "README.md"),
				path.join(/* turbopackIgnore: true */ pkg.directory, "README.md"),
				path.join(/* turbopackIgnore: true */ pkg.rootDirectory, "readme.md"),
				path.join(/* turbopackIgnore: true */ pkg.directory, "readme.md"),
			].filter(Boolean) as string[];

			for (const file of candidates) {
				try {
					if (fs.existsSync(/* turbopackIgnore: true */ file) && fs.statSync(/* turbopackIgnore: true */ file).isFile()) {
						return fs.readFileSync(/* turbopackIgnore: true */ file, "utf8");
					}
				} catch {}
			}
			return null;
		},
		hasRestartRequired(): boolean {
			for (const pkg of packages.values()) {
				if (pkg.restart) return true;
			}
			return false;
		},
		dispose(): Promise<void> {
			if (disposing) return disposing;
			ctx.disposed = true; // Immediately fence callers, including queued work.
			ctx.communityGeneration.abort();
			ctx.cancelAutomaticTimer?.(); ctx.cancelAutomaticTimer = undefined;
			for (const pkg of packages.values()) pkg.activation?.controller.abort();
			const stopped = [...packages.values()].filter(pkg => pkg.info.origin === "community").map(pkg => stopCommunity(pkg));
			disposing = enqueue(async () => {
				for (const pkg of packages.values()) {
					if (pkg.info.origin === "core") { await deactivate(pkg); pkg.info.status = "disabled"; }
				}
			}).then(async () => { await Promise.all(stopped); });
			return disposing;
		},
	};
}
