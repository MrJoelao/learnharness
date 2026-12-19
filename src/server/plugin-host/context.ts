import type { CatalogRecovery } from "../community-plugin-files.ts";
import type { PluginHostDependencies, Package, Activation } from "./types.ts";

export const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);

/** State and helpers shared by the plugin-host modules. Scalars live here so every module sees updates. */
export interface PluginHostContext {
	readonly deps: PluginHostDependencies;
	readonly directory: string;
	readonly coreData: { directory: string; ids: readonly string[] } | undefined;
	readonly packages: Map<string, Package>;
	initialized: boolean;
	disposed: boolean;
	communityEnabled: boolean;
	communityGeneration: AbortController;
	catalogRecoveries: Map<string, CatalogRecovery>;
	catalogRecoveryErrors: Record<string, string>;
	bootstrapErrors: Record<string, string>;
	bootUpdatesSettled: boolean;
	communityStartup: Promise<void> | undefined;
	communityOffEpoch: number;
	communityModeError: string | undefined;
	conflicts: { id: string; error: string }[];
	cancelAutomaticTimer: (() => void) | undefined;
	assertOpen(): void;
	live(pkg: Package, activation: Activation): boolean;
}
