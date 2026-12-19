import * as path from "node:path";
import { createRequire } from "node:module";
import { preparePluginQuestionType } from "../../core/plugin-questions.ts";
import { preparePluginProblemType, type NativePluginProblemDefinition } from "../../core/plugin-problems.ts";
import { preparePluginMode } from "../../core/plugin-modes.ts";
import { safePluginDataDirectory } from "../../store/plugin-data-paths.ts";
import type { PluginAgentKind, PluginBackendContext, PluginBackendDocumentService, PluginBackendModule, PluginCleanup, PluginInstructions, PluginSubagentService, PluginTools, PluginWebService } from "../../core/plugins.ts";
import { errorText, type PluginHostContext } from "./context.ts";
import { pluginRoot, regularFile } from "./state.ts";
import type { Activation, Package, QuestionDefinition } from "./types.ts";

export const operationId = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
export const agentKinds: readonly PluginAgentKind[] = ["prober", "teacher", "practice"];
function targets(agents: PluginAgentKind[]): Set<PluginAgentKind> {
	if (!Array.isArray(agents) || !agents.length || !agents.every(agent => agentKinds.includes(agent))) throw new Error("Plugin contributions require explicit nonempty prober/teacher/practice targets");
	return new Set(agents);
}

interface LhPluginBackendGlobal {
	__lhLoadedPluginBackends?: Map<string, string>;
}

function loadedPluginBackends(): Map<string, string> {
	const g = globalThis as typeof globalThis & LhPluginBackendGlobal;
	return (g.__lhLoadedPluginBackends ??= new Map<string, string>());
}

/** Activation, deactivation and retirement of one package's backend generation. */
export function createActivationOps(ctx: PluginHostContext, host: {
	change(): void;
	enqueue<T>(fn: () => Promise<T>): Promise<T>;
	background(task: Promise<void>): void;
	bootUpdateHolds: ReadonlySet<string>;
	trustedRevisions(): Record<string, string>;
	questionControllers: WeakMap<QuestionDefinition, AbortController>;
	problemControllers: WeakMap<NativePluginProblemDefinition, AbortController>;
}) {
	const { deps, directory, coreData, packages, assertOpen, live } = ctx;
	const { change, enqueue, background, bootUpdateHolds, trustedRevisions, questionControllers, problemControllers } = host;

function invalidateActivation(pkg: Package, activation: Activation) {
	pkg.activation = undefined; // Invalidate callbacks BEFORE abort listeners and cleanup run.
	activation.ready = false;
	activation.handlers.clear();
	activation.instructions.clear();
	activation.tools.clear();
	activation.questions.clear();
	activation.problems.clear();
	activation.modes.clear();
	activation.controller.abort();
}
async function runCleanups(activation: Activation): Promise<string[]> {
	const failures: string[] = [];
	for (const cleanup of activation.cleanups.splice(0).reverse()) {
		try { await cleanup(); } catch (e) { failures.push(errorText(e)); }
	}
	return failures;
}
async function deactivate(pkg: Package): Promise<string[]> {
	const activation = pkg.activation;
	if (!activation) return [];
	invalidateActivation(pkg, activation);
	return runCleanups(activation);
}
/** Community teardown never holds the host-wide management queue. The
 * old generation is invalidated now; only its own successor waits. */
function stopCommunity(pkg: Package, failure?: string): Promise<void> {
	if (pkg.retiring) return pkg.retiring;
	const activation = pkg.activation;
	if (!activation) {
		delete pkg.contributionWarning;
		if (!pkg.blocked) { pkg.info.status = "disabled"; pkg.info.error = pkg.restart; }
		return Promise.resolve();
	}
	let finish!: () => void;
	const retirement = new Promise<void>(resolve => { finish = resolve; });
	pkg.retiring = retirement;
	invalidateActivation(pkg, activation);
	pkg.info.status = failure || pkg.blocked ? "error" : "disabled";
	if (!pkg.blocked) pkg.info.error = failure ?? pkg.restart ?? "Previous activation is still stopping.";
	delete pkg.contributionWarning;
	void (async () => {
		const failures = await runCleanups(activation);
		// An interrupted backend may return a cleanup after its signal aborts.
		// It belongs to this retirement, not to a replacement generation.
		if (activation.pending) {
			try {
				const late = await activation.pending;
				if (typeof late === "function") await late();
			} catch (error) { failures.push(errorText(error)); }
		}
		while (activation.lateCleanups.size) await Promise.all([...activation.lateCleanups]);
		delete pkg.retiring;
		pkg.info.status = failure || failures.length || pkg.blocked ? "error" : "disabled";
		pkg.info.error = [failure, ...failures.map(value => `Cleanup: ${value}`), pkg.restart, pkg.blocked ? pkg.info.error : undefined].filter(Boolean).join("; ") || undefined;
		finish(); change();
		// A fresh opt-in may have requested this package while its previous
		// activation was stopping. Resume only that still-current choice.
		const idle = !pkg.activation && !pkg.blocked && !pkg.restart;
		if (!failure && !ctx.disposed && ctx.communityEnabled && pkg.info.enabled && idle && packages.get(pkg.info.id) === pkg) {
			background(enqueue(async () => {
				const free = !pkg.activation && !pkg.retiring && !pkg.blocked && !pkg.restart;
				if (!ctx.disposed && ctx.communityEnabled && pkg.info.enabled && free) { await activate(pkg); change(); }
			}));
		}
	})();
	return retirement;
}
async function activate(pkg: Package): Promise<void> {
	assertOpen();
	const gate = pkg.info.origin === "community" ? ctx.communityGeneration.signal : undefined;
	if ((gate && (!ctx.communityEnabled || bootUpdateHolds.has(pkg.info.id))) || pkg.retiring) return;
	if (!pkg.info.manifest || pkg.blocked || pkg.restart) {
		pkg.info.status = "error";
		return;
	}
	if (pkg.info.origin === "community") {
		const trusted = trustedRevisions();
		if (!pkg.info.revision || trusted[pkg.info.id] !== pkg.info.revision) {
			pkg.info.status = "error";
			pkg.info.error = "Community plugin approval required: re-enable this plugin in Settings → Plugins to trust and activate it.";
			return;
		}
	}
	if (pkg.info.manifest.backend) {
		try {
			const entry = regularFile(pkg.directory, pkg.info.manifest.backend);
			const loadedRevision = loadedPluginBackends().get(`${pkg.info.id}:${entry}`);
			if (loadedRevision !== undefined && loadedRevision !== pkg.info.revision) {
				pkg.restart = "Restart required: plugin backend code changed since it was loaded";
				pkg.info.error = [pkg.restart, pkg.contributionWarning].filter(Boolean).join("; ");
				pkg.info.status = "error";
				return;
			}
		} catch (e) {
			pkg.info.status = "error";
			pkg.info.error = errorText(e);
			return;
		}
	}
	const manifest = pkg.info.manifest;
	pkg.everActivated = true;
	const activation: Activation = { controller: new AbortController(), cleanups: [], handlers: new Map(), instructions: new Set(), tools: new Set(), questions: new Map(), problems: new Map(), modes: new Map(), dataDirectory: "", ready: false, lateCleanups: new Set() };
	pkg.activation = activation;
	const requireLive = () => { if (!live(pkg, activation)) throw new Error("Plugin activation is no longer active"); };
	const registerType = <T extends { id: string }>(registry: Map<string, T>, controllers: WeakMap<T, AbortController>, prepare: () => T, label: string) => {
		requireLive();
		const registered = prepare();
		if (registry.has(registered.id)) throw new Error(`Duplicate plugin ${label} type: ${registered.id}`);
		const controller = new AbortController();
		controllers.set(registered, controller);
		registry.set(registered.id, registered);
		if (activation.ready) change();
		return () => {
			if (registry.get(registered.id) !== registered) return;
			registry.delete(registered.id);
			controller.abort();
			if (activation.ready && live(pkg, activation)) change();
		};
	};
	const cleanup = (fn: PluginCleanup) => {
		if (typeof fn !== "function") throw new Error("Plugin cleanup must be a function");
		if (live(pkg, activation)) activation.cleanups.push(fn);
		else {
			try {
				const task = Promise.resolve(fn()).catch(() => {});
				activation.lateCleanups.add(task);
				void task.then(() => activation.lateCleanups.delete(task));
			} catch { /* Late cleanup still gets a chance to release resources. */ }
		}
	};
	try {
		if (manifest.backend) {
			pluginRoot(pkg.rootDirectory);
			activation.dataDirectory = safePluginDataDirectory(directory, manifest.id, coreData, true)!;
			const dataDirectory = activation.dataDirectory;
			const services = deps.createServices({ manifest, directory: pkg.directory, dataDirectory, signal: activation.controller.signal, cleanup });
			cleanup(() => services.agents.dispose());
			cleanup(() => services.workers.dispose());
			const defaultWebService: PluginWebService = {
				status: () => ({ available: false, engine: null, reason: "Web service is unavailable" }),
				async search() { throw new Error("Web search service is unavailable"); },
				async fetch() { throw new Error("Web fetch service is unavailable"); },
			};
			const defaultSubagentService: PluginSubagentService = {
				async readPdf() { throw new Error("Subagent PDF service is unavailable"); },
				async research() { throw new Error("Subagent research service is unavailable"); },
			};
			const defaultDocumentService: PluginBackendDocumentService = {
				async extractPdfText() { throw new Error("Document extraction service is unavailable"); },
			};
			const webSource = services.web ?? defaultWebService;
			const subagentsSource = services.subagents ?? defaultSubagentService;
			const documentsSource = services.documents ?? defaultDocumentService;
			const combineSignal = (caller?: AbortSignal) =>
				caller ? AbortSignal.any([activation.controller.signal, caller]) : activation.controller.signal;
			const web: PluginWebService = {
				status() { requireLive(); return webSource.status(); },
				async search(query, count, options) {
					requireLive();
					const signal = combineSignal(options?.signal);
					signal.throwIfAborted();
					return webSource.search(query, count, { ...options, signal });
				},
				async fetch(url, options) {
					requireLive();
					const signal = combineSignal(options?.signal);
					signal.throwIfAborted();
					return webSource.fetch(url, { ...options, signal });
				},
			};
			const subagents: PluginSubagentService = {
				async readPdf(input) {
					requireLive();
					const signal = combineSignal(input?.signal);
					signal.throwIfAborted();
					return subagentsSource.readPdf({ ...input, signal });
				},
				async research(input) {
					requireLive();
					const signal = combineSignal(input?.signal);
					signal.throwIfAborted();
					return subagentsSource.research({ ...input, signal });
				},
			};
			const documents: PluginBackendDocumentService = {
				async extractPdfText(filePath, options) {
					requireLive();
					const signal = combineSignal(options?.signal);
					signal.throwIfAborted();
					return documentsSource.extractPdfText(filePath, { ...options, signal });
				},
			};
			const backendContext: PluginBackendContext = {
				manifest, directory: pkg.directory, dataDirectory, signal: activation.controller.signal, cleanup, ...services,
				web,
				subagents,
				documents,
				createBackgroundTool(context, definition) { requireLive(); return services.createBackgroundTool(context, definition); },
				registerInstructions(contribution: PluginInstructions) {
					requireLive();
					const agents = targets(contribution?.agents);
					if (typeof contribution.text !== "string" || !contribution.text.trim()) throw new Error("Plugin instructions must contain nonempty text");
					const registered = { agents, text: contribution.text };
					activation.instructions.add(registered);
					return () => { activation.instructions.delete(registered); };
				},
				registerTools(contribution: PluginTools) {
					requireLive();
					const agents = targets(contribution?.agents);
					if (typeof contribution.create !== "function") throw new Error("Plugin tools require a native tool factory");
					const registered = { agents, create: contribution.create.bind(contribution) };
					activation.tools.add(registered);
					return () => { activation.tools.delete(registered); };
				},
				registerQuestionType: (definition) => registerType(activation.questions, questionControllers, () => preparePluginQuestionType(definition), "question"),
				registerProblemType: (definition) => registerType(activation.problems, problemControllers, () => preparePluginProblemType(definition), "problem"),
				registerMode(definition) {
					requireLive();
					const registered = preparePluginMode(definition, manifest.id);
					if (activation.modes.has(registered.metadata.id)) throw new Error(`Duplicate plugin mode: ${registered.metadata.id}`);
					activation.modes.set(registered.metadata.id, registered);
					if (activation.ready) change();
					return () => {
						if (activation.modes.get(registered.metadata.id) !== registered) return;
						activation.modes.delete(registered.metadata.id);
						if (activation.ready && live(pkg, activation)) change();
					};
				},
				handle(name, handler) {
					requireLive();
					if (!operationId.test(name) || typeof handler !== "function") throw new Error("Invalid plugin operation id or handler");
					if (activation.handlers.has(name)) throw new Error(`Duplicate plugin operation: ${name}`);
					// Unique token prevents a stale unregister from deleting a replacement.
					const registered = (input: unknown) => handler(input);
					activation.handlers.set(name, registered);
					return () => { if (activation.handlers.get(name) === registered) activation.handlers.delete(name); };
				},
				events: {
					on(listener) {
						requireLive();
						if (typeof listener !== "function") throw new Error("Invalid plugin event listener");
						let subscribed = true;
						const unsubscribe = deps.subscribeEvents?.(event => {
							if (!subscribed || !live(pkg, activation)) return;
							try { Promise.resolve(listener(event)).catch(() => {}); } catch { /* Isolate plugin listeners. */ }
						});
						const off = () => { if (subscribed) { subscribed = false; unsubscribe?.(); } };
						cleanup(off); return off;
					},
					emit(topic, data) {
						if (!live(pkg, activation)) return;
						if (!operationId.test(topic)) throw new Error("Invalid plugin notification topic");
						try { deps.onNotification?.({ pluginId: manifest.id, topic, data }); } catch { /* Isolate observers. */ }
					},
				},
			};
			if (!pkg.backend) {
				const entry = regularFile(pkg.directory, manifest.backend);
				// This absolute runtime path is deliberately NOT an import/require in
				// Next's module graph. Ship scripts/plugin-loader.cjs alongside app.
				const sidecar = path.join(process.cwd(), "scripts", "plugin-loader.cjs");
				const nativeRequire = createRequire(sidecar);
				const loader = nativeRequire(sidecar) as { load(filename: string): PluginBackendModule };
				pkg.backend = loader.load(entry);
				if (!pkg.backend || typeof pkg.backend.activate !== "function") throw new Error("Plugin backend must export activate(context)");
				loadedPluginBackends().set(`${manifest.id}:${entry}`, pkg.info.revision);
			}
			const pending = Promise.resolve(pkg.backend.activate(backendContext));
			if (gate) {
				activation.pending = pending;
				const interrupted = Symbol();
				const signal = AbortSignal.any([gate, activation.controller.signal]);
				let abort!: () => void;
				const stop = new Promise<typeof interrupted>(resolve => { abort = () => resolve(interrupted); });
				if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
				let returned: PluginCleanup | void | typeof interrupted;
				try { returned = await Promise.race([pending, stop]); }
				finally { signal.removeEventListener("abort", abort); }
				if (returned === interrupted || !live(pkg, activation)) {
					if (pkg.activation === activation) void stopCommunity(pkg);
					return;
				}
				delete activation.pending;
				if (returned !== undefined) cleanup(returned);
			} else {
				const returned = await pending;
				if (returned !== undefined) cleanup(returned);
			}
		}
		if (!live(pkg, activation)) {
			if (pkg.activation === activation) {
				if (gate) void stopCommunity(pkg);
				else { await deactivate(pkg); pkg.info.status = "disabled"; }
			}
			return;
		}
		activation.ready = true;
		pkg.info.status = "active";
		if (pkg.contributionWarning) pkg.info.error = pkg.contributionWarning;
		else delete pkg.info.error;
	} catch (e) {
		if (pkg.activation !== activation) return;
		if (gate) {
			delete activation.pending; // The activation rejection is the error, not a second cleanup failure.
			void stopCommunity(pkg, errorText(e));
		} else {
			const failures = await deactivate(pkg);
			pkg.info.status = "error";
			pkg.info.error = [errorText(e), ...failures.map(f => `Cleanup: ${f}`)].join("; ");
		}
	}
}

	return { activate, deactivate, stopCommunity };
}
