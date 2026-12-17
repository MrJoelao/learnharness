import type { PluginAgentKind, PluginBackendContext, PluginBackendDocumentService, PluginBackendModule, PluginCleanup, PluginFrontendContext, PluginInfo, PluginInference, PluginLearningData, PluginManifest, PluginNotification, PluginSubagentService, PluginTools, PluginWebService, PluginModeMetadata, PluginWorkspaceCreateContext } from "../../core/plugins.ts";
import type { NativePluginQuestionDefinition } from "../../agent/plugin-question-tools.ts";
import type { NativePluginProblemDefinition } from "../../core/plugin-problems.ts";
import type { PluginAgentService } from "../../core/plugin-agents.ts";
import type { PluginWorkerService } from "../../core/plugin-workers.ts";
import type { ServerEvent } from "../../core/events.ts";
import type { WorkspaceDeletionJournalEntry, WorkspaceId, WorkspaceReconciliation, WorkspaceRecord } from "../../core/workspaces.ts";
import type { PluginWorkspaceStateStore } from "../../core/ports.ts";
import type { CommunityFeed, CommunityListing, CommunityRelease } from "../../core/community-catalog.ts";

/** Expected host/transport failure. Exceptions thrown by plugin handlers stay ordinary 500 errors. */
export class PluginHostError extends Error {
	constructor(public readonly status: number, message: string) {
		super(message); this.name = "PluginHostError";
		Object.defineProperty(this, Symbol.for("learnharness.plugin-host-error"), { value: true });
	}
}
/** Works across Next module instances holding the same process-global host. */
export function isPluginHostError(error: unknown): error is { status: number; message: string } {
	if (!error || typeof error !== "object") return false;
	try {
		const value = error as Record<string | symbol, unknown>;
		return value[Symbol.for("learnharness.plugin-host-error")] === true &&
			typeof value.message === "string" && typeof value.status === "number" &&
			[400, 404, 409, 413, 500, 503].includes(value.status);
	} catch { return false; }
}

export interface PluginHostDependencies {
	directory: string;
	/** App-owned flat built packages and a separate writable data root. */
	core?: { directory: string; dataDirectory: string; ids: readonly string[] };
	appVersion: string;
	createServices(info: { manifest: PluginManifest; directory: string; dataDirectory: string; signal: AbortSignal; cleanup: (fn: PluginCleanup) => void }): {
		learning: PluginLearningData; inference: PluginInference; agents: PluginAgentService; workers: PluginWorkerService;
		createBackgroundTool: PluginBackendContext["createBackgroundTool"];
		web?: PluginWebService;
		subagents?: PluginSubagentService;
		documents?: PluginBackendDocumentService;
	};
	/** One process-wide pure converter; no backend services are needed for uploads. */
	convertDocument?: (request: Request, signal: AbortSignal) => ReturnType<PluginFrontendContext["documents"]["toMarkdown"]>;
	onChange?: (communityEnabled: boolean) => void;
	onNotification?: (notification: PluginNotification) => void;
	subscribeEvents?: (listener: (event: ServerEvent) => void) => () => void;
	/** Startup installation/recovery failures, including failures before a package directory exists. */
	installationErrors?: Record<string, string>;
	workspaces?: {
		create(input: { pluginId: string; modeId: string; title: string }): WorkspaceRecord;
		read(id: WorkspaceId): WorkspaceRecord | null;
		rename(id: WorkspaceId, title: string): WorkspaceRecord;
		delete(id: WorkspaceId): void;
		inspect?(): WorkspaceReconciliation;
		recoverOrphan?(id: WorkspaceId): void;
		removeMissingReference?(id: WorkspaceId): void;
		readDeletionJournal?(): WorkspaceDeletionJournalEntry[];
		recordPendingDeletion?(entry: WorkspaceDeletionJournalEntry): void;
		clearPendingDeletion?(id: WorkspaceId): void;
	};
	workspaceStateStore?: PluginWorkspaceStateStore;
	onWorkspaceDeleted?: (id: WorkspaceId) => void;
	onWorkspaceChanged?: () => void;
	onApproveCommunityPlugin?: (id: string, revision: string) => void | Promise<void>;
	/** Recover task records after publication recovery, before discovery. */
	recoverTaskRecords?: () => Record<string, string>;
	/** Same bounded, credential-free catalog reader used by the HTTP adapter. */
	readCommunityCatalog?: (signal: AbortSignal) => Promise<CommunityFeed>;
	downloadCommunityUpdate?: (listing: CommunityListing, release: CommunityRelease, signal: AbortSignal) => Promise<Buffer>;
	/** In-process cadence only; the monotonic clock is injectable for tests. */
	automaticUpdateClock?: { now(): number; schedule(run: () => void, delay: number): () => void };
}
export interface Instructions { agents: Set<PluginAgentKind>; text: string }
export interface Tools { agents: Set<PluginAgentKind>; create: PluginTools["create"] }
export type QuestionDefinition = NativePluginQuestionDefinition;
export interface Activation {
	controller: AbortController;
	cleanups: PluginCleanup[];
	handlers: Map<string, (input: unknown) => unknown | Promise<unknown>>;
	instructions: Set<Instructions>;
	tools: Set<Tools>;
	questions: Map<string, QuestionDefinition>;
	problems: Map<string, NativePluginProblemDefinition>;
	modes: Map<string, { metadata: PluginModeMetadata; initializeWorkspace: (context: PluginWorkspaceCreateContext) => void | Promise<void> }>;
	dataDirectory: string;
	ready: boolean;
	pending?: Promise<PluginCleanup | void>;
	lateCleanups: Set<Promise<void>>;
}
export interface Package {
	info: PluginInfo;
	rootDirectory: string;
	directory: string;
	files: Map<string, Buffer>;
	activation?: Activation;
	backend?: PluginBackendModule;
	// Code admission may leave module caches even after cooperative disabling.
	everActivated?: boolean;
	restart?: string;
	blocked?: boolean;
	contributionWarning?: string;
	/** Per-package retirement gate, including a late activation and cleanup. */
	retiring?: Promise<void>;
}
