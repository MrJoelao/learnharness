import type { PluginHostDependencies, Package, Activation } from "./types.ts";

export const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);

/** State and helpers shared by the plugin-host modules. Scalars live here so every module sees updates. */
export interface PluginHostContext {
	readonly deps: PluginHostDependencies;
	readonly directory: string;
	readonly coreData: { directory: string; ids: readonly string[] } | undefined;
	readonly packages: Map<string, Package>;
	initialized: boolean;
	assertOpen(): void;
	live(pkg: Package, activation: Activation): boolean;
}
