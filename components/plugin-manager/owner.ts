import type { PluginCleanup, PluginModeMetadata, PluginSelectionAction, PluginTranscriptEntryAction, PluginTranscriptEntryActionRegistration } from "@/src/core";
import type {
	CodeBlockRegistration, PluginHost, PluginMount, SavedRendererRegistration, ToolRendererRegistration,
} from "../plugin-manager.ts";
import type { Lifecycle } from "./lifecycle.ts";

/** The manager capabilities a registration may use. Every member delegates to the live manager. */
export interface ActivationOwner {
	readonly host: PluginHost;
	backendModes(): readonly PluginModeMetadata[];
	current(life: Lifecycle): boolean;
	publish(): void;
	report(life: Lifecycle, error: unknown): void;
	json(url: string, init?: RequestInit): Promise<unknown>;
	addCleanup(life: Lifecycle, cleanup: PluginCleanup): () => void;
	mount(id: string, mount: PluginMount, container: HTMLElement, onError: (error: string) => void): () => void;
	rendererMountsFor(registration: object): Set<() => void>;
	registerSavedRenderer<T extends { id: string }>(life: Lifecycle, entries: Map<string, SavedRendererRegistration<T>>, renderer: T, failure?: { error: unknown }): () => void;
	registerSelectionAction(life: Lifecycle, action: PluginSelectionAction): () => void;
	registerTranscriptEntryAction(life: Lifecycle, action: PluginTranscriptEntryAction): PluginTranscriptEntryActionRegistration;
	getCodeBlock(language: string): CodeBlockRegistration | undefined;
	getToolRenderer(toolName: string): ToolRendererRegistration | undefined;
}

