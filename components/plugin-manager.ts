import type {
	PluginAction, PluginCleanup, PluginFrontendModule, PluginInfo,
	PluginNotification, PluginView, ServerEvent, PluginCodeBlockRenderer, PluginToolRenderer,
	PluginActionContext, PluginActionPlacement, PluginSettingsRegistration, PluginPageActionContext, PluginActionShortcut, CommunityOffer,
	PluginModeRenderer, PluginModeMetadata, StoreCatalogPlugin,
	PluginSelection, PluginSelectionAction, PluginTranscriptEntry, PluginTranscriptEntryAction, PluginTranscriptEntryButton,
	PluginRegisteredPageWindow, PluginPageWindowRegistration,
	PluginSidePanelContext, PluginSidePanelRegistration, PluginSurfaceTarget, PluginTopBarItem, PluginTopBarMountContext,
} from "@/src/core";

import { copyPluginSubmissionTarget, type PluginSubmissionTarget } from "../src/core/index.ts";
import { orderSubmissionInterceptors, type SubmissionInterceptorRegistration } from "./plugin-submission-runner.ts";
import { pluginAssetUrl } from "./plugin-manager/paths.ts";
import { createLifecycle, type Lifecycle } from "./plugin-manager/lifecycle.ts";
import { createFrontendContext } from "./plugin-manager/context.ts";
import type { ActivationOwner } from "./plugin-manager/owner.ts";
import { parseModesResponse, validateSelectionAction } from "./plugin-manager/validation.ts";
import { frozenSelectionSnapshot, readDisabledReason, readVisible } from "./plugin-manager/selection.ts";
import { createWorkspaceMountContext, trackWorkspace } from "./plugin-manager/workspace.ts";
import { bindPluginContentScope } from "./plugin-content-scope.ts";
import { TranscriptEntryActions } from "./plugin-manager/transcript-entries.ts";
import type { SurfaceBoundary } from "./plugin-surface-targets.ts";

export type PluginMount = (container: HTMLElement, signal: AbortSignal) => ReturnType<PluginView["mount"]>;
export interface PluginRendererRegistration<T> {
	readonly pluginId: string;
	readonly renderer: T;
}
export type CodeBlockRegistration = PluginRendererRegistration<PluginCodeBlockRenderer>;
export type ToolRendererRegistration = PluginRendererRegistration<PluginToolRenderer>;
export interface SavedRendererRegistration<T> extends PluginRendererRegistration<T> {
	readonly isCurrent?: () => boolean;
	readonly report?: (error: unknown) => void;
}
export type QuestionRendererRegistration = SavedRendererRegistration<import("@/src/core").PluginQuestionRenderer>;
export type ProblemRendererRegistration = SavedRendererRegistration<import("@/src/core").PluginProblemRenderer>;
export interface SelectionActionRegistration {
	readonly key: string;
	readonly action: Readonly<PluginSelectionAction>;
	readonly signal: AbortSignal;
}
export interface SelectionActionAvailability {
	readonly disabledLabel: string | null;
	readonly busy: boolean;
}
/** Private handle for one committed entry occurrence in an exact session page.
 * Keep its signal stable across row refreshes and rail modes; abort it on removal. */
export interface TranscriptEntryActionTarget {
	readonly id: string;
	readonly sessionId: string;
	readonly surfaceTarget: PluginSurfaceTarget;
	readonly signal: AbortSignal;
	readEntry(): PluginTranscriptEntry | undefined;
}
export interface TranscriptEntryActionRegistration {
	readonly key: string;
	readonly pluginId: string;
	/** Targeted invalidation, independent of the window's plugin snapshot. */
	subscribe(entryId: string, listener: () => void): () => void;
}
export interface TranscriptEntryActionAvailability extends PluginTranscriptEntryButton {
	readonly busy: boolean;
}
/** The physical control's eligibility (which can be an overflow menu item). */
export interface TranscriptEntryActionOrigin {
	isEligible(boundary: SurfaceBoundary): boolean;
	readText?(): string | undefined;
}
/** Exact activation/registration generation, never serialized in layout memory. */
export interface RegisteredSidePanelSource {
	readonly pluginId: string;
	readonly id: string;
	readonly title: string;
	readonly signal: AbortSignal;
	mount(container: HTMLElement, readContext: (signal: AbortSignal) => PluginSidePanelContext | undefined, onError: (error: string) => void): () => void;
}
export interface RegisteredPageWindowSource extends RegisteredSidePanelSource {
	readonly presentation: "floating" | "surface";
	readonly background: PluginRegisteredPageWindow["background"];
	readonly dockable: boolean;
	report(error: unknown): void;
}
type TopBarPage = { target: PluginSurfaceTarget; signal: AbortSignal };
export interface RegisteredTopBarItem {
	readonly key: string;
	readonly pluginId: string;
	readonly label: string;
	readonly width: number;
	readonly sessions: Readonly<NonNullable<PluginTopBarItem["sessions"]>>;
	readonly views: readonly string[];
	mount(container: HTMLElement, page: TopBarPage, readContext: PluginTopBarMountContext["readContext"], onError: (error: string) => void): () => void;
}
export interface RegisteredDashboardCard {
	readonly pluginId: string;
	readonly id: string;
	readonly key: string;
	readonly title: string;
	readonly description?: string;
	readonly icon?: string;
	readonly defaultSize: import("@/src/core").PluginDashboardCardSize;
	readonly allowedSizes: readonly import("@/src/core").PluginDashboardCardSize[];
	mount(
		container: HTMLElement,
		options: {
			readSize: () => import("@/src/core").PluginDashboardCardSize;
			subscribeSize: (listener: (size: import("@/src/core").PluginDashboardCardSize) => void) => () => void;
		},
		onError: (error: string) => void,
	): () => void;
}
export interface ModeRendererRegistration extends PluginRendererRegistration<PluginModeRenderer> { readonly modeId: string }
export interface FrontendPlugin {
	info: PluginInfo;
	phase: "disabled" | "loading" | "active" | "error";
	error?: string;
	views: PluginView[];
	actions: PluginAction[];
	shortcuts?: readonly { actionId: string; shortcut: PluginActionShortcut }[];
	placements: PluginActionPlacement[];
	topBarItems?: readonly RegisteredTopBarItem[];
	dashboardCards?: readonly RegisteredDashboardCard[];
	actionBusy: string[];
	selectionActions: readonly SelectionActionRegistration[];
	transcriptEntryActions?: readonly TranscriptEntryActionRegistration[];
	settings?: PluginSettingsRegistration;
	busy: boolean;
}
interface MountSlot {
	alive: boolean;
	readonly child: HTMLElement;
	readonly controller: AbortController;
	returned?: PluginCleanup;
}
type UninstallStep = { kind: "ready"; info: PluginInfo } | { kind: "abandon" } | { kind: "disposed" } | { kind: "fail"; reason: string };
interface PluginListBody {
	plugins: PluginInfo[];
	directory: string;
	conflicts?: { id: string; error: string }[];
	communityEnabled?: boolean;
	communityModeError?: string;
	catalogUninstallableIds?: string[];
	catalogRemovableIds?: string[];
}
export type CatalogOperation = { id: string; phase: "pending" | "success" | "error"; message: string };
export interface PluginSnapshot {
	plugins: FrontendPlugin[];
	readonly codeBlocks: readonly CodeBlockRegistration[];
	readonly toolRenderers: readonly ToolRendererRegistration[];
	readonly questionRenderers?: readonly QuestionRendererRegistration[];
	readonly problemRenderers?: readonly ProblemRendererRegistration[];
	readonly modeRenderers?: readonly ModeRendererRegistration[];
	readonly modes?: readonly PluginModeMetadata[];
	directory: string;
	conflicts: readonly { id: string; error: string }[];
	loading: boolean;
	refreshing: boolean;
	communityEnabled?: boolean;
	communityChanging?: boolean;
	communityModeError?: string;
	catalogUninstallableIds?: readonly string[];
	catalogRemovableIds?: readonly string[];
	catalogOperation?: CatalogOperation;
	error?: string;
}
/** Run-scoped tag: `onOpenView` fires when the plugin calls `app.openView` while this action run is pending. */
export interface PluginActionLaunch {
	onOpenView(viewId: string): void;
}
export interface PluginHost {
	/** Exclusive claims supplied by the actual host UI, not backend tool lists. */
	reservedCodeBlockLanguages?: readonly string[];
	reservedToolNames?: readonly string[];
	fetch: typeof fetch;
	importModule(url: string): Promise<PluginFrontendModule>;
	pathname(): string;
	navigate(path: string): void;
	openSettings?(pluginId: string): void;
	createUi?(options: { signal: AbortSignal; pluginId?: string; onError: (error: unknown) => void }): import("@/src/core").PluginUi;
	openRegisteredSidePanel?(source: RegisteredSidePanelSource, target?: PluginSurfaceTarget): ReturnType<PluginSidePanelRegistration["open"]>;
	pruneSidePanelIntents?(keep: (pluginId: string, panelId: string) => boolean): void;
	openRegisteredPageWindow?(source: RegisteredPageWindowSource, target?: PluginSurfaceTarget): ReturnType<PluginPageWindowRegistration["open"]>;
	closeRegisteredPageWindow?(source: RegisteredPageWindowSource, target?: PluginSurfaceTarget): void;
	prunePageWindowIntents?(keep: (pluginId: string, windowId: string) => boolean): void;
	style?(url: string, onError: () => void): PluginCleanup;
	/** Test seam for the bounded wait after a disable; defaults to setTimeout. */
	sleep?(ms: number): Promise<void>;
}

export { pluginViewPath, pluginAssetUrl } from "./plugin-manager/paths.ts";
function message(error: unknown, fallback = "Unknown plugin error"): string {
	try {
		const detail = error instanceof Error ? error.message : String(error);
		return typeof detail === "string" ? detail : fallback;
	} catch { return fallback; }
}

/** Pure per-window lifecycle owner. No React, polling, or additional SSE source.
 * A lifecycle object IS its activation generation: every async continuation must
 * still own that exact object before registering or publishing anything. */
export class PluginFrontendManager {
	private infos: PluginInfo[] = [];
	private backendModes: PluginModeMetadata[] = [];
	private lives = new Map<string, Lifecycle>();
	private teardowns = new Map<string, Promise<void>>();
	private listeners = new Set<() => void>();
	private pending = new Set<string>();
	private uninstalling = new Set<string>();
	private cleanupErrors = new Map<string, string>();
	private rendererMounts = new WeakMap<object, Set<() => void>>();
	private submissionPredicateErrors = new WeakMap<object, string>();
	private selectionPredicateErrors = new WeakSet<SelectionActionRegistration>();
	private selectionSerial = 0;
	private readonly transcriptEntries: TranscriptEntryActions;
	private requestGeneration = 0;
	private communityOffEpoch = 0;
	private mutations = 0;
	private disposed = false;
	private started = false;
	private shortcutPages = new Map<string, { read: () => PluginPageActionContext | undefined }>();
	private workspaceUpdaters = new Map<string, Set<(ws: import("@/src/core").WorkspaceRecord) => void>>();
	private snapshot: PluginSnapshot = { plugins: [], codeBlocks: [], toolRenderers: [], modeRenderers: [], modes: [], directory: "", conflicts: [], loading: true, refreshing: false };
	private readonly owner: ActivationOwner;
	constructor(private host: PluginHost) {
		this.owner = {
			host,
			backendModes: () => this.backendModes,
			current: life => this.current(life),
			publish: () => this.publish(),
			report: (life, error) => this.report(life, error),
			json: (url, init) => this.json(url, init),
			addCleanup: (life, cleanup) => this.addCleanup(life, cleanup),
			mount: (id, mount, container, onError) => this.mount(id, mount, container, onError),
			rendererMountsFor: registration => {
				const mounts = new Set<() => void>();
				this.rendererMounts.set(registration, mounts);
				return mounts;
			},
			registerSavedRenderer: (life, entries, renderer, failure) => this.registerSavedRenderer(life, entries, renderer, failure),
			registerSelectionAction: (life, action) => this.registerSelectionAction(life, action),
			registerTranscriptEntryAction: (life, action) => this.transcriptEntries.register(life, action),
			getCodeBlock: language => this.getCodeBlock(language),
			getToolRenderer: toolName => this.getToolRenderer(toolName),
		};
		this.transcriptEntries = new TranscriptEntryActions(this.owner, pluginId => this.lives.get(pluginId));
	}
	getSnapshot = () => this.snapshot;
	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => { this.listeners.delete(listener); };
	};
	private publish(patch: Partial<PluginSnapshot> = {}) {
		if (this.disposed) return;
		this.snapshot = { ...this.snapshot, ...patch,
			codeBlocks: Object.freeze([...this.lives.values()].flatMap(life => [...life.codeBlocks.values()])),
			toolRenderers: Object.freeze([...this.lives.values()].flatMap(life => [...life.toolRenderers.values()])),
			questionRenderers: Object.freeze([...this.lives.values()].flatMap(life => [...life.questionRenderers.values()])),
			problemRenderers: Object.freeze([...this.lives.values()].flatMap(life => [...life.problemRenderers.values()])),
			modeRenderers: Object.freeze([...this.lives.values()].flatMap(life => [...life.modeRenderers.values()])),
			plugins: this.infos.map(info => {
			const life = this.lives.get(info.id);
			return {
				info, phase: life?.phase ?? (info.enabled ? (info.status === "error" ? "error" : "active") : "disabled"),
				error: life?.error ?? this.cleanupErrors.get(info.id) ?? info.error, views: [...(life?.views.values() ?? [])],
				actions: [...(life?.actions.values() ?? [])], shortcuts: [...(life?.shortcuts ?? [])].map(([actionId, shortcut]) => ({ actionId, shortcut })), placements: [...(life?.placements.values() ?? [])],
				topBarItems: [...(life?.topBarItems.values() ?? [])],
				dashboardCards: [...(life?.dashboardCards.values() ?? [])],
				actionBusy: [...(life?.actionBusy ?? [])], selectionActions: Object.freeze([...(life?.selectionActions.values() ?? [])]),
				transcriptEntryActions: life?.transcriptEntryActions.size ? Object.freeze([...life.transcriptEntryActions.values()]) : undefined,
				settings: life?.settings, busy: this.pending.has(info.id),
			};
		}) };
		for (const listener of [...this.listeners]) listener();
	}
	start() {
		if (this.started || this.disposed) return;
		this.started = true;
		void this.reload();
	}
	private current(life: Lifecycle): boolean {
		return !this.disposed && !life.controller.signal.aborted && this.lives.get(life.id) === life;
	}
	private report(life: Lifecycle, error: unknown) {
		if (!this.current(life)) return;
		life.error = message(error);
		this.publish();
	}
	private registerSavedRenderer<T extends { id: string }>(life: Lifecycle, entries: Map<string, SavedRendererRegistration<T>>, renderer: T, failure?: { error: unknown }): () => void {
		// Optional lookup/binding can run plugin code before we publish the registration.
		if (!this.current(life) || entries.has(renderer.id)) return () => {};
		const isCurrent = () => this.current(life) && entries.get(renderer.id) === registration;
		const report = (error: unknown) => {
			if (!isCurrent()) return;
			const detail = message(error, "");
			// Error coercion can itself unregister this renderer.
			if (isCurrent()) this.report(life, detail.trim() ? `Badge formatter failed: ${detail}` : "Badge formatter failed.");
		};
		const registration: SavedRendererRegistration<T> = Object.freeze({ pluginId: life.id, renderer, isCurrent, report });
		entries.set(renderer.id, registration);
		if (failure) report(failure.error); else this.publish();
		return () => { if (entries.get(renderer.id) === registration) { entries.delete(renderer.id); this.publish(); } };
	}
	private disposeCallback(life: Lifecycle, cleanup: PluginCleanup) {
		const failed = (error: unknown) => {
			// Teardown errors remain visible while a replacement is waiting,
			// but an old orphan must not overwrite a newer active generation.
			const current = this.lives.get(life.id);
			if (this.disposed || (current && current !== life && current.phase !== "loading")) return;
			this.cleanupErrors.set(life.id, message(error)); this.publish();
		};
		try { this.track(life, Promise.resolve(cleanup()).catch(failed)); }
		catch (error) { failed(error); }
	}
	private track(life: Lifecycle, task: Promise<void>) {
		const settled = task.catch(error => this.report(life, error));
		life.tasks.add(settled);
		void settled.then(() => { life.tasks.delete(settled); });
	}
	private addCleanup(life: Lifecycle, cleanup: PluginCleanup): () => void {
		if (!this.current(life)) {
			this.disposeCallback(life, cleanup);
			return () => {};
		}
		life.cleanups.add(cleanup);
		return () => {
			if (life.cleanups.delete(cleanup)) this.disposeCallback(life, cleanup);
		};
	}
	private stop(life: Lifecycle) {
		// Invalidate synchronously BEFORE abort dispatches plugin listeners.
		// An inert activation-error placeholder may be stopped a second time.
		if (this.lives.get(life.id) === life) this.lives.delete(life.id);
		if (life.teardown) return life.teardown;
		life.controller.abort();
		life.views.clear(); life.sidePanels.clear(); life.pageWindows.clear(); life.actions.clear(); life.placements.clear(); life.topBarItems.clear(); life.dashboardCards.clear(); life.actionBusy.clear(); life.settings = undefined;
		life.selectionActions.clear(); life.selectionBusy.clear(); life.transcriptEntryActions.clear();
		life.codeBlocks.clear(); life.toolRenderers.clear(); life.questionRenderers.clear(); life.problemRenderers.clear(); life.modeRenderers.clear(); life.submissionInterceptors.clear();
		life.notifications.clear(); life.events.clear(); life.resyncs.clear();
		const cleanups = [...life.cleanups].reverse();
		life.cleanups.clear();
		for (const cleanup of cleanups) this.disposeCallback(life, cleanup);
		// Activation may still RETURN a cleanup after abort, and mounts may
		// likewise finish late. Their continuations immediately dispose orphan
		// callbacks and add those promises to this generation's task set.
		const teardown = (async () => {
			await life.activation;
			while (life.tasks.size) await Promise.all([...life.tasks]);
		})();
		life.teardown = teardown;
		this.teardowns.set(life.id, teardown);
		void teardown.then(() => {
			if (this.teardowns.get(life.id) === teardown) this.teardowns.delete(life.id);
		});
		return teardown;
	}
	/** Drops saved side panel and page window intents of plugins that are gone. */
	private pruneIntents(keep: (pluginId: string) => boolean) {
		this.host.pruneSidePanelIntents?.(keep);
		this.host.prunePageWindowIntents?.(keep);
	}
	private async json(url: string, init?: RequestInit): Promise<unknown> {
		const response = await this.host.fetch(url, init);
		const body = await response.json();
		if (!response.ok) throw new Error((body as { error?: string }).error ?? `Request failed (${response.status})`);
		return body;
	}
	private fenceCommunity(confirmed = false) {
		this.communityOffEpoch++;
		this.requestGeneration++;
		if (confirmed) {
			const community = new Set(this.infos.filter(info => info.origin === "community").map(info => info.id));
			this.pruneIntents(pluginId => !community.has(pluginId));
		}
		this.reconcile(this.infos.map(info => info.origin === "community" ? { ...info, enabled: false, status: "disabled" } : info), false);
		this.publish({ communityEnabled: false });
	}
	async reload(clearError = true) {
		if (this.disposed) return;
		const generation = ++this.requestGeneration;
		try {
			const [pluginsResult, modesResult] = await Promise.allSettled([
				this.json("/api/plugins") as Promise<PluginListBody>,
				this.json("/api/plugins/modes") as Promise<{ modes?: unknown }>,
			]);
			if (this.disposed || generation !== this.requestGeneration) return;
			if (pluginsResult.status === "rejected") throw pluginsResult.reason;
			const body = pluginsResult.value;
			let modesError: string | undefined;
			if (modesResult.status === "fulfilled") {
				try {
					this.backendModes = parseModesResponse(modesResult.value);
					this.pruneUnavailableModeRenderers();
				} catch (err) {
					modesError = message(err);
				}
			} else {
				modesError = message(modesResult.reason);
			}
			if (this.disposed || generation !== this.requestGeneration) return;
			// Off is not ordinary reconciliation: it wins even while a local
			// mutation owns an optimistic row. Never adopt stale enabled rows.
			if (body.communityEnabled === false) this.fenceCommunity(true);
			if (this.mutations) {
				if (body.communityEnabled === false) this.publish({ communityModeError: body.communityModeError });
				return;
			}
			this.reconcile(body.communityEnabled === false ? body.plugins.map(info => info.origin === "community" ? { ...info, enabled: false } : info) : body.plugins);
			const managementError = clearError ? undefined : this.snapshot.error;
			this.publish(this.listPatch(body, managementError ?? modesError));
		} catch (error) {
			if (generation === this.requestGeneration) this.publish({ loading: false, error: message(error) });
		}
	}
	private listPatch(body: PluginListBody, error: string | undefined): Partial<PluginSnapshot> {
		return { directory: body.directory, conflicts: body.conflicts ?? [], modes: Object.freeze([...this.backendModes]), communityEnabled: body.communityEnabled === true, communityModeError: body.communityModeError, catalogUninstallableIds: body.catalogUninstallableIds ?? [], catalogRemovableIds: body.catalogRemovableIds ?? [], loading: false, error };
	}
	private pruneUnavailableModeRenderers() {
		for (const life of this.lives.values()) for (const [modeId, registration] of life.modeRenderers) {
			if (this.backendModes.some(mode => mode.pluginId === life.id && mode.id === modeId)) continue;
			life.modeRenderers.delete(modeId);
			for (const off of [...(this.rendererMounts.get(registration) ?? [])]) off();
		}
	}
	/** Also the test seam for server-truth lifecycle transitions. */
	reconcile(infos: PluginInfo[], confirmed = true) {
		if (this.disposed) return;
		this.infos = infos;
		if (confirmed) {
			const enabled = new Set(infos.filter(info => info.enabled && !(info.status === "active" && info.manifest && !info.manifest.main)).map(info => info.id));
			this.pruneIntents(pluginId => enabled.has(pluginId));
		}
		for (const life of [...this.lives.values()]) {
			const info = infos.find(item => item.id === life.id);
			if (!info?.enabled || info.status !== "active" || !info.manifest?.main || info.revision !== life.revision) this.stop(life);
		}
		for (const info of infos) {
			if (!info.enabled || info.status !== "active" || !info.manifest?.main || this.lives.has(info.id)) continue;
			const life = createLifecycle(info);
			this.cleanupErrors.delete(info.id);
			this.lives.set(info.id, life);
			const previousTeardown = this.teardowns.get(info.id);
			// Store the task before executing ANY plugin code (even styles can
			// throw). Serialization is per package, never a window-wide queue.
			life.activation = Promise.resolve().then(async () => {
				await previousTeardown;
				if (!this.current(life)) return;
				await this.activate(info, life);
			});
		}
		this.publish();
	}
	private async activate(info: PluginInfo, life: Lifecycle) {
		const manifest = info.manifest!;
		const context = createFrontendContext(this.owner, info, manifest, life);
		try {
			if (manifest.styles && this.host.style) {
				this.addCleanup(life, this.host.style(pluginAssetUrl(info, manifest.styles), () => this.report(life, new Error("Plugin stylesheet could not be loaded"))));
			}
			const frontend = await this.host.importModule(pluginAssetUrl(info, manifest.main!));
			if (!this.current(life)) return;
			if (typeof frontend.activate !== "function") throw new Error("Plugin frontend must export activate(context)");
			const cleanup = await frontend.activate(context);
			if (typeof cleanup === "function") this.addCleanup(life, cleanup);
			if (!this.current(life)) return;
			life.phase = "active";
			const registered = new Set(life.sidePanels.keys());
			this.host.pruneSidePanelIntents?.((pluginId, panelId) => pluginId !== life.id || registered.has(panelId));
			const windows = new Set(life.pageWindows.keys());
			this.host.prunePageWindowIntents?.((pluginId, windowId) => pluginId !== life.id || windows.has(windowId));
			this.publish();
		} catch (error) {
			if (!this.current(life)) return;
			// A failed activation is not retried on every SSE/refetch. Keep an
			// inert error generation until explicitly disabled or revised.
			this.stop(life);
			life.phase = "error"; life.error = message(error);
			this.lives.set(life.id, life); this.publish();
		}
	}
	async setEnabled(id: string, enabled: boolean) {
		if (this.disposed || this.pending.has(id)) return;
		this.pending.add(id); this.mutations++; this.requestGeneration++;
		if (!enabled) this.reconcile(this.infos.map(info => info.id === id ? { ...info, enabled: false, status: "disabled" } : info), false);
		this.publish({ error: undefined });
		try {
			await this.json(`/api/plugins/${encodeURIComponent(id)}`, {
				method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled }),
			});
			if (!enabled) this.pruneIntents(pluginId => pluginId !== id);
		} catch (error) { this.publish({ error: message(error) }); }
		finally {
			this.requestGeneration++; this.pending.delete(id); this.mutations--;
			this.publish(); await this.reload(false);
		}
	}
	async setCommunityEnabled(enabled: boolean) {
		if (this.disposed || this.snapshot.communityChanging || (enabled && this.mutations)) return;
		this.mutations++; this.requestGeneration++;
		if (!enabled) this.fenceCommunity();
		const offEpoch = this.communityOffEpoch;
		this.publish({ communityChanging: true, error: undefined });
		try {
			const body = await this.json("/api/plugins", {
				method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled }),
			}) as { communityEnabled: boolean };
			if (body.communityEnabled === false) this.fenceCommunity(true);
			else if (offEpoch === this.communityOffEpoch) this.publish({ communityEnabled: true });
		} catch (error) { this.publish({ error: message(error) }); }
		finally {
			this.requestGeneration++; this.mutations--;
			// Off must be actionable as soon as opt-in is acknowledged, not
			// after a truth reload or completion of any plugin activation.
			this.publish({ communityChanging: false });
			await this.reload(false);
		}
	}
	async installFromCatalog({ listing, release, action }: CommunityOffer) {
		if (this.catalogUnavailable() || !release || !action) return;
		const { id, name } = listing;
		// Owned by this window, not by Browse. Dismissing the dialog neither
		// cancels the request nor claims to undo a completed publication.
		this.publish({ catalogOperation: { id, phase: "pending", message: `${action === "Update" ? "Updating" : "Installing"} ${name}…` } });
		try {
			const { restartRequired } = await this.json(`/api/plugin-catalog/${encodeURIComponent(id)}`, {
				method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, sha256: release.sha256 }),
			}) as { restartRequired: boolean };
			this.publish({ catalogOperation: { id, phase: "success", message: restartRequired
				? `${name} was updated and is off. Restart LearnHarness before enabling it.`
				: `${name} was installed and is off. Enable it from Installed if you trust it.` } });
			await this.reload(false);
		} catch (error) {
			this.publish({ catalogOperation: { id, phase: "error", message: `Could not ${action.toLowerCase()} ${name}: ${message(error)}` } });
		}
	}
	/** Installs from a configured plugin repository. Same window-owned
	 * operation and opt-in fence as catalog installs; the build stays off. */
	async installFromStore(plugin: StoreCatalogPlugin) {
		if (this.catalogUnavailable() || !plugin.installable) return;
		const { id, name, sourceUrl } = plugin;
		const action = plugin.installedVersion ? "Update" : "Install";
		this.publish({ catalogOperation: { id, phase: "pending", message: `${action === "Update" ? "Updating" : "Installing"} ${name}…` } });
		try {
			const { restartRequired } = await this.json("/api/plugins/store/install", {
				method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sourceUrl, pluginId: id }),
			}) as { restartRequired: boolean };
			this.publish({ catalogOperation: { id, phase: "success", message: restartRequired
				? `${name} was updated. Restart LearnHarness to load the new version.`
				: `${name} was installed and is off. Enable it from Installed if you trust it.` } });
			await this.reload(false);
		} catch (error) {
			this.publish({ catalogOperation: { id, phase: "error", message: `Could not ${action.toLowerCase()} ${name}: ${message(error)}` } });
		}
	}
	private async removeFromCatalog(info: PluginInfo) {
		const { id, repository, storeSource, revision } = info;
		const name = info.manifest?.name ?? id;
		this.publish({ catalogOperation: { id, phase: "pending", message: `Uninstalling ${name}…` } });
		try {
			await this.json(repository ? `/api/plugin-catalog/${encodeURIComponent(id)}` : "/api/plugins/store/install", {
				method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify(repository ? { repository, revision } : { pluginId: id, revision }),
			});
			this.pruneIntents(pluginId => pluginId !== id);
			this.publish({ catalogOperation: { id, phase: "success", message: `${name} was uninstalled. Its saved data was kept.` } });
			await this.reload(false);
		} catch (error) {
			this.publish({ catalogOperation: { id, phase: "error", message: `Could not uninstall ${name}: ${message(error)}` } });
		}
	}
	private catalogUnavailable() {
		return this.disposed || !this.snapshot.communityEnabled || !!this.snapshot.communityChanging || this.snapshot.catalogOperation?.phase === "pending";
	}
	private operationInProgress() { return !!this.snapshot.communityChanging || this.snapshot.catalogOperation?.phase === "pending"; }
	private installed(id: string): PluginInfo | undefined {
		return this.snapshot.plugins.find(entry => entry.info.id === id)?.info;
	}
	private uninstallRefusal(id: string): string | undefined {
		if (!this.snapshot.communityEnabled) return "community plugins are off";
		if (!this.snapshot.catalogRemovableIds?.includes(id)) return "this build cannot be uninstalled";
		if (this.operationInProgress()) return "another plugin operation is in progress";
	}
	private retirementStep(id: string): UninstallStep {
		const info = this.installed(id);
		if (!info || info.enabled) return { kind: "abandon" };
		if (!this.snapshot.communityEnabled) return { kind: "fail", reason: "community plugins are off" };
		return { kind: "ready", info };
	}
	/** The server can report the plugin disabled while it is still retiring,
	 * and reload() skips reconciliation while a mutation is in flight. Poll. */
	private async awaitUninstallable(id: string): Promise<UninstallStep> {
		const sleep = this.host.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
		let waited = 0;
		for (let delay = 100; !this.snapshot.catalogUninstallableIds?.includes(id); delay = Math.min(delay * 2, 2000)) {
			if (waited >= 10_000) return { kind: "fail", reason: "it is still stopping. Try again in a moment" };
			await sleep(delay); waited += delay;
			if (this.disposed) return { kind: "disposed" };
			await this.reload(false);
			if (this.disposed) return { kind: "disposed" };
			const step = this.retirementStep(id);
			if (step.kind !== "ready") return step;
		}
		return this.retirementStep(id);
	}
	private uninstallBlocker(id: string): UninstallStep | undefined {
		if (this.snapshot.communityChanging) return { kind: "fail", reason: "another plugin operation is in progress" };
		if (this.pending.has(id)) return { kind: "fail", reason: "the plugin is busy" };
	}
	async disableAndUninstall(info: PluginInfo): Promise<void> {
		const { id } = info;
		if (this.disposed || !(info.repository || info.storeSource) || this.uninstalling.has(id)) return;
		const name = info.manifest?.name ?? id;
		const fail = (reason: string) => {
			const text = `Could not uninstall ${name}: ${reason}.`;
			const operation = this.snapshot.catalogOperation;
			if (operation?.phase === "pending" && operation.id !== id) this.publish({ error: text });
			else this.publish({ catalogOperation: { id, phase: "error", message: text } });
		};
		const refusal = this.uninstallRefusal(id);
		if (refusal) return fail(refusal);
		this.uninstalling.add(id);
		try {
			this.publish({ catalogOperation: { id, phase: "pending", message: `Uninstalling ${name}…` } });
			if (info.enabled) {
				await this.setEnabled(id, false);
				if (this.disposed) return;
			}
			let step = this.retirementStep(id);
			if (step.kind === "ready" && !this.snapshot.catalogUninstallableIds?.includes(id)) step = await this.awaitUninstallable(id);
			if (step.kind === "ready") step = this.uninstallBlocker(id) ?? step;
			if (step.kind === "fail") fail(step.reason);
			else if (step.kind === "abandon" && this.snapshot.catalogOperation?.id === id && this.snapshot.catalogOperation.phase === "pending") this.publish({ catalogOperation: undefined });
			else if (step.kind === "ready") await this.removeFromCatalog(step.info);
		} catch (error) { fail(message(error)); }
		finally { this.uninstalling.delete(id); }
	}
	async refresh() {
		if (this.disposed || this.snapshot.refreshing || this.mutations) return;
		this.mutations++; this.requestGeneration++;
		this.publish({ refreshing: true, error: undefined });
		try { await this.json("/api/plugins", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "refresh" }) }); }
		catch (error) { this.publish({ error: message(error) }); }
		finally {
			this.requestGeneration++; this.mutations--; this.publish({ refreshing: false }); await this.reload(false);
		}
	}
	private deliver<T>(life: Lifecycle, listeners: Set<(event: T) => void>, event: T) {
		for (const listener of [...listeners]) {
			if (!this.current(life)) break;
			try { void Promise.resolve(listener(event)).catch(error => this.report(life, error)); }
			catch (error) { this.report(life, error); }
		}
	}
	notify(event: PluginNotification) {
		const life = this.lives.get(event.pluginId);
		if (life) this.deliver(life, life.notifications, event);
	}
	appEvent(event: ServerEvent) {
		// Plugin messages have their own scoped channel, not a second delivery
		// through onAppEvent (nor a cross-plugin notification leak).
		if (event.type === "plugin-message") return;
		if (event.type === "plugins-changed") {
			if (event.communityEnabled === false) this.fenceCommunity(true);
			void this.reload(false);
		}
		for (const life of this.lives.values()) this.deliver(life, life.events, event);
	}
	resync() {
		void this.reload();
		for (const life of this.lives.values()) {
			for (const listener of [...life.resyncs]) {
				if (!this.current(life)) break;
				try { void Promise.resolve(listener()).catch(error => this.report(life, error)); }
				catch (error) { this.report(life, error); }
			}
		}
	}
	/** Route-keyed readers cannot expose retained/hidden pages or stale cleanup. */
	registerShortcutPage(pathname: string, read: () => PluginPageActionContext | undefined) {
		const entry = { read };
		this.shortcutPages.set(pathname, entry);
		return () => { if (this.shortcutPages.get(pathname) === entry) this.shortcutPages.delete(pathname); };
	}
	shortcutPageContext(): PluginPageActionContext | undefined {
		if (this.disposed) return;
		const pathname = this.host.pathname(), page = this.shortcutPages.get(pathname);
		if (page) return page.read();
		// A session/plugin page must supply its actual context, never a guessed one.
		if (/^\/(chat|plugins)\//.test(pathname) && pathname !== "/chat/new") return;
		return { surface: "app", pathname };
	}
	async runAction(id: string, action: PluginAction, context: PluginActionContext | (() => PluginActionContext | undefined), launch?: PluginActionLaunch) {
		await this.startAction(id, action, context, launch);
	}
	/** Synchronous admission lets the keyboard claim only an invoked action.
	 * `onAdmit` runs for an admitted action only, before it starts. */
	tryRunAction(id: string, action: PluginAction, context: () => PluginActionContext | undefined, onAdmit?: () => void): boolean {
		return this.startAction(id, action, context, undefined, onAdmit) !== undefined;
	}
	private startAction(id: string, action: PluginAction, context: PluginActionContext | (() => PluginActionContext | undefined), launch?: PluginActionLaunch, onAdmit?: () => void): Promise<void> | undefined {
		const life = this.lives.get(id);
		if (!life || !this.current(life) || life.actions.get(action.id) !== action || life.actionBusy.has(action.id)) return;
		try {
			const captured = typeof context === "function" ? context() : context;
			if (!captured || (typeof action.disabled === "function" ? action.disabled(captured) : action.disabled)) return;
			onAdmit?.();
			life.actionBusy.add(action.id);
			return (async () => {
				if (launch) life.launches.add(launch);
				try { this.publish(); await action.run(captured); }
				catch (error) { this.report(life, error); }
				finally { if (launch) life.launches.delete(launch); if (life.actionBusy.delete(action.id) && this.current(life)) this.publish(); }
			})();
		} catch (error) { this.report(life, error); }
	}
	private registerSelectionAction(life: Lifecycle, action: PluginSelectionAction): () => void {
		if (!this.current(life)) return () => {};
		validateSelectionAction(action);
		if (life.selectionActions.has(action.id)) throw new Error(`Duplicate plugin selection action: ${action.id}`);
		const controller = new AbortController();
		const owned = Object.freeze({ id: action.id, name: action.name, ariaLabel: action.ariaLabel, icon: action.icon,
			visible: action.visible?.bind(action), disabledLabel: action.disabledLabel?.bind(action), run: action.run.bind(action) });
		const registration: SelectionActionRegistration = Object.freeze({ key: `plugin/${life.id}/${owned.id}/${++this.selectionSerial}`, action: owned,
			signal: AbortSignal.any([life.controller.signal, controller.signal]) });
		life.selectionActions.set(owned.id, registration);
		this.publish();
		return () => {
			if (life.selectionActions.get(owned.id) !== registration) return;
			life.selectionActions.delete(owned.id);
			life.selectionBusy.delete(registration);
			controller.abort();
			this.publish();
		};
	}
	private selectionOwner(id: string, registration: SelectionActionRegistration): Lifecycle | undefined {
		const life = this.lives.get(id);
		return life && this.current(life) && life.phase === "active" && life.selectionActions.get(registration.action.id) === registration ? life : undefined;
	}
	private selectionPageCurrent(selection: PluginSelection) {
		return !selection.signal.aborted && this.host.pathname() === `/chat/${encodeURIComponent(selection.sessionId)}`;
	}
	/** The host adapter supplies the current page lifetime and detached quote.
	 * The registration contributes its own lifetime, not the toolbar's lifetime. */
	private selectionContext(registration: SelectionActionRegistration, pageSelection: PluginSelection): PluginSelection {
		return frozenSelectionSnapshot(registration.signal, pageSelection);
	}
	private readSelectionAvailability(life: Lifecycle, registration: SelectionActionRegistration, selection: PluginSelection): SelectionActionAvailability | null {
		const { action } = registration;
		try {
			if (!readVisible(action, selection)) return null;
			const reason = readDisabledReason(action, selection);
			if (!this.selectionOwner(life.id, registration) || !this.selectionPageCurrent(selection)) return null;
			return { disabledLabel: reason?.trim() ? reason : null, busy: life.selectionBusy.has(registration) };
		} catch (error) {
			// Predicates can run during React render. Deduplicate failures before
			// publishing on a later microtask, and never report to a successor.
			const failure = `Selection action ${action.id}: ${message(error)}`;
			if (!this.selectionPredicateErrors.has(registration)) {
				this.selectionPredicateErrors.add(registration);
				queueMicrotask(() => { if (this.selectionOwner(life.id, registration)) this.report(life, failure); });
			}
			return null;
		}
	}
	selectionActionAvailability(id: string, registration: SelectionActionRegistration, pageSelection: PluginSelection): SelectionActionAvailability | null {
		const life = this.selectionOwner(id, registration);
		if (!life || !this.selectionPageCurrent(pageSelection)) return null;
		return this.readSelectionAvailability(life, registration, this.selectionContext(registration, pageSelection));
	}
	/** Synchronous admission; the toolbar closes on acceptance, not settlement.
	 * A pending run cannot claim its registration again (even before React paints). */
	tryRunSelectionAction(id: string, registration: SelectionActionRegistration, pageSelection: PluginSelection, getMarkdown?: () => string | undefined): boolean {
		const life = this.selectionOwner(id, registration);
		if (!life || life.selectionBusy.has(registration) || !this.selectionPageCurrent(pageSelection)) return false;
		const selection = this.selectionContext(registration, pageSelection);
		const available = this.readSelectionAvailability(life, registration, selection);
		if (!available || available.disabledLabel || available.busy) return false;
		life.selectionBusy.add(registration);
		const finish = () => {
			if (life.selectionBusy.delete(registration) && this.selectionOwner(id, registration)) this.publish();
		};
		const failed = (error: unknown) => { if (this.selectionOwner(id, registration)) this.report(life, error); };
		try {
			this.publish();
			if (!this.selectionOwner(id, registration) || !this.selectionPageCurrent(selection)) { finish(); return false; }
			const markdown = getMarkdown?.();
			const result = registration.action.run(markdown ? Object.freeze({ ...selection, markdown }) : selection);
			if (result === undefined) finish();
			else void Promise.resolve(result).then(finish, error => { failed(error); finish(); });
		} catch (error) { failed(error); finish(); }
		return true;
	}
	transcriptEntryActionAvailability(registration: TranscriptEntryActionRegistration, target: TranscriptEntryActionTarget, entry: PluginTranscriptEntry): TranscriptEntryActionAvailability | null {
		return this.transcriptEntries.availability(registration, target, entry);
	}
	/** The private row supplies its committed reader and control. Nothing retargets. */
	tryRunTranscriptEntryAction(registration: TranscriptEntryActionRegistration, target: TranscriptEntryActionTarget, origin: TranscriptEntryActionOrigin): boolean {
		return this.transcriptEntries.tryRun(registration, target, origin);
	}
	captureSubmissionInterceptors(): readonly SubmissionInterceptorRegistration[] {
		return Object.freeze([...this.lives.values()].filter(life => this.current(life)).flatMap(life => [...life.submissionInterceptors.values()]).sort(orderSubmissionInterceptors));
	}
	hasPendingSubmissionInput(target: PluginSubmissionTarget): boolean {
		let pending = false;
		const frozen = copyPluginSubmissionTarget(target);
		for (const owner of this.captureSubmissionInterceptors()) {
			try { if (owner.interceptor.hasPendingInput?.(frozen) === true) pending = true; this.submissionPredicateErrors.delete(owner); }
			catch (error) {
				// Readiness is queried during render. Report after render, and do
				// not make one consistently failing predicate a render loop.
				if (this.submissionPredicateErrors.get(owner) !== message(error)) {
					this.submissionPredicateErrors.set(owner, message(error));
					queueMicrotask(() => { if (owner.isCurrent()) owner.report(error); });
				}
			}
		}
		return pending;
	}
	/** Restoration waits for successful activation, never guesses from loading or failed registrations. */
	getRegisteredSidePanel(pluginId: string, id: string): RegisteredSidePanelSource | undefined {
		const life = this.lives.get(pluginId);
		if (life?.phase === "active" && this.current(life)) return life.sidePanels.get(id);
	}
	getRegisteredPageWindow(pluginId: string, id: string): RegisteredPageWindowSource | undefined {
		const life = this.lives.get(pluginId);
		if (life?.phase === "active" && this.current(life)) return life.pageWindows.get(id);
	}
	getCodeBlock(language: string): CodeBlockRegistration | undefined {
		for (const life of this.lives.values()) {
			const registration = life.codeBlocks.get(language);
			if (this.current(life) && registration) return registration;
		}
	}
	getToolRenderer(toolName: string): ToolRendererRegistration | undefined {
		for (const life of this.lives.values()) {
			const registration = life.toolRenderers.get(toolName);
			if (this.current(life) && registration) return registration;
		}
	}
	getModeRenderer(pluginId: string, modeId: string): ModeRendererRegistration | undefined {
		const life = this.lives.get(pluginId);
		if (!life || !this.current(life)) return;
		return life.modeRenderers.get(modeId);
	}
	async createWorkspace(pluginId: string, modeId: string, title?: string): Promise<import("@/src/core").WorkspaceRecord> {
		if (!this.backendModes.some(mode => mode.pluginId === pluginId && mode.id === modeId)) throw new Error("Mode is not registered or available");
		const body = await this.json("/api/workspaces", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pluginId, modeId, ...(title === undefined ? {} : { title }) }) }) as { workspace: import("@/src/core").WorkspaceRecord };
		return body.workspace;
	}
	updateWorkspace(workspace: import("@/src/core").WorkspaceRecord): void {
		const updaters = this.workspaceUpdaters.get(workspace.id);
		if (updaters) {
			for (const update of [...updaters]) update(workspace);
		}
	}
	/** Resolve a registered browser renderer for persisted workspace identity. */
	mountWorkspace(
		workspace: import("@/src/core").WorkspaceRecord | (() => import("@/src/core").WorkspaceRecord),
		container: HTMLElement,
		onError: (error: string) => void,
	): () => void {
		const initialWorkspace = typeof workspace === "function" ? workspace() : workspace;
		const registration = this.getModeRenderer(initialWorkspace.pluginId, initialWorkspace.modeId);
		if (!registration) { onError("Workspace renderer is unavailable"); return () => {}; }
		const modes = this.rendererMounts.get(registration) ?? new Set<() => void>();
		this.rendererMounts.set(registration, modes);
		const tracker = trackWorkspace(initialWorkspace, typeof workspace === "function" ? workspace : undefined, this.workspaceUpdaters);
		const json = (url: string, init?: RequestInit) => this.json(url, init);
		const off = this.mount(initialWorkspace.pluginId, (child, signal) => registration.renderer.mount(child,
			createWorkspaceMountContext(json, tracker, initialWorkspace.id, signal, record => this.updateWorkspace(record))), container, onError);
		const release = () => {
			modes.delete(release);
			tracker.detach();
			off();
		};
		modes.add(release);
		return release;
	}
	/** Bind a renderer mount to the registration as well as its activation.
	 * Unregistering aborts these mounts immediately, not just after React renders. */
	mountRenderer(registration: CodeBlockRegistration | ToolRendererRegistration, mount: PluginMount, container: HTMLElement, onError: (error: string) => void): () => void {
		const isRegistered = () => "language" in registration.renderer
			? this.getCodeBlock(registration.renderer.language) === registration
			: this.getToolRenderer(registration.renderer.toolName) === registration;
		if (!isRegistered()) return () => {};
		const mounts = this.rendererMounts.get(registration)!;
		const off = this.mount(registration.pluginId, (child, signal) => {
			if (isRegistered()) return mount(child, signal);
		}, container, onError);
		const release = () => { mounts.delete(release); off(); };
		mounts.add(release);
		return release;
	}
	/** Each mount gets a private child. A late cleanup can never erase a new
	 * view's DOM, including when navigating away and immediately back. */
	mount(id: string, mount: PluginMount, container: HTMLElement, onError: (error: string) => void): () => void {
		const life = this.lives.get(id);
		if (!life || !this.current(life)) return () => {};
		const slot: MountSlot = { alive: true, child: container.ownerDocument.createElement("div"), controller: new AbortController() };
		slot.child.className = "min-h-0 min-w-0 flex-1";
		container.appendChild(slot.child);
		const unbind = bindPluginContentScope(slot.child, slot.controller.signal, life.controller.signal, false);
		const off = this.addCleanup(life, () => {
			slot.alive = false; slot.controller.abort(); unbind(); slot.child.remove();
			if (slot.returned) { const cleanup = slot.returned; slot.returned = undefined; this.disposeCallback(life, cleanup); }
		});
		// Deferring to a microtask makes StrictMode's probe an inert mount.
		this.track(life, Promise.resolve().then(() => this.attachMount(life, slot, mount, onError, off)));
		return off;
	}
	private async attachMount(life: Lifecycle, slot: MountSlot, mount: PluginMount, onError: (error: string) => void, off: () => void) {
		if (!slot.alive || !this.current(life)) return;
		try {
			const cleanup = await mount(slot.child, slot.controller.signal);
			if (typeof cleanup !== "function") return;
			if (!slot.alive || !this.current(life)) this.disposeCallback(life, cleanup);
			else slot.returned = cleanup;
		} catch (error) {
			if (slot.alive && this.current(life)) { onError(message(error)); this.report(life, error); off(); }
		}
	}
	/** Invalidation is immediate; callers may also await cooperative teardown. */
	dispose(): Promise<void> {
		if (!this.disposed) {
			this.disposed = true; this.requestGeneration++;
			this.shortcutPages.clear();
			for (const life of [...this.lives.values()]) this.stop(life);
			this.listeners.clear();
		}
		return Promise.all([...this.teardowns.values()]).then(() => {});
	}
}
