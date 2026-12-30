import type {
	PluginAction, PluginActionPlacement, PluginActionShortcut, PluginCleanup, PluginInfo, PluginNotification, PluginSettingsRegistration,
	PluginView, ServerEvent,
} from "@/src/core";
import type {
	CodeBlockRegistration, ModeRendererRegistration, PluginActionLaunch, ProblemRendererRegistration, QuestionRendererRegistration,
	RegisteredDashboardCard, RegisteredPageWindowSource, RegisteredSidePanelSource, RegisteredTopBarItem, SelectionActionRegistration, ToolRendererRegistration,
	TranscriptEntryActionRegistration,
} from "../plugin-manager.ts";
import type { SubmissionInterceptorRegistration } from "../plugin-submission-runner.ts";

export interface Lifecycle {
	id: string;
	revision: string;
	controller: AbortController;
	cleanups: Set<PluginCleanup>;
	/** Activation and every cooperative mount/cleanup must settle before reuse. */
	activation: Promise<void>;
	tasks: Set<Promise<void>>;
	teardown?: Promise<void>;
	views: Map<string, PluginView>;
	sidePanels: Map<string, RegisteredSidePanelSource>;
	pageWindows: Map<string, RegisteredPageWindowSource>;
	actions: Map<string, PluginAction>;
	shortcuts: Map<string, PluginActionShortcut>;
	placements: Map<string, PluginActionPlacement>;
	topBarItems: Map<string, RegisteredTopBarItem>;
	dashboardCards: Map<string, RegisteredDashboardCard>;
	actionBusy: Set<string>;
	/** Launches whose action run has not settled yet; openView during that window reports to them. */
	launches: Set<PluginActionLaunch>;
	selectionActions: Map<string, SelectionActionRegistration>;
	selectionBusy: Set<SelectionActionRegistration>;
	transcriptEntryActions: Map<string, TranscriptEntryActionRegistration>;
	codeBlocks: Map<string, CodeBlockRegistration>;
	toolRenderers: Map<string, ToolRendererRegistration>;
	questionRenderers: Map<string, QuestionRendererRegistration>;
	problemRenderers: Map<string, ProblemRendererRegistration>;
	modeRenderers: Map<string, ModeRendererRegistration>;
	submissionInterceptors: Map<string, SubmissionInterceptorRegistration>;
	settings?: PluginSettingsRegistration;
	notifications: Set<(event: PluginNotification) => void>;
	events: Set<(event: ServerEvent) => void>;
	resyncs: Set<() => void>;
	phase: "loading" | "active" | "error";
	error?: string;
}

export function createLifecycle(info: PluginInfo): Lifecycle {
	return {
		id: info.id, revision: info.revision, controller: new AbortController(), cleanups: new Set(),
		activation: Promise.resolve(), tasks: new Set(),
		views: new Map(), sidePanels: new Map(), pageWindows: new Map(), actions: new Map(), shortcuts: new Map(), placements: new Map(), topBarItems: new Map(), dashboardCards: new Map(), actionBusy: new Set(), launches: new Set(),
		selectionActions: new Map(), selectionBusy: new Set(), transcriptEntryActions: new Map(), codeBlocks: new Map(), toolRenderers: new Map(), questionRenderers: new Map(), problemRenderers: new Map(), modeRenderers: new Map(), submissionInterceptors: new Map(),
		notifications: new Set(), events: new Set(), resyncs: new Set(), phase: "loading",
	};
}
