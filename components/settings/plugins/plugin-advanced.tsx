"use client";

import { ChevronRight, Shield } from "lucide-react";
import { usePlugins } from "@/components/plugins";
import { Button } from "@/components/ui/button";
import { SettingsSection } from "../controls";
import { CatalogOperationStatus } from "./catalog";
import { PluginRepositoriesSection } from "./plugin-repositories";
import { PluginSettingsAction } from "./plugin-settings-action";
import { RestrictedModeRetry, RestrictedModeTrustNotice, useRestrictedMode } from "./plugin-trust";

/** The Advanced view of the Plugins page: restricted mode, repositories, authoring and manual installation. */
export function PluginAdvanced() {
	const { snapshot } = usePlugins();
	const { allowed, restricted, canAct, setEnabled } = useRestrictedMode();
	return <SettingsSection title="Advanced" testid="section-plugins-advanced">
		<div className="flex flex-col gap-3 [&>*:not(:last-child)]:border-b [&>*:not(:last-child)]:border-border/60 [&>*:not(:last-child)]:pb-4">
			{snapshot.error && snapshot.error !== snapshot.communityModeError && <p role="alert" className="text-xs text-destructive">{snapshot.error}</p>}
			<div>
				<div className={restricted ? "rounded-lg border border-border bg-muted/25 p-4" : undefined}>
					<PluginSettingsAction
						label={<span className="flex items-center gap-2">{restricted && <Shield aria-hidden="true" className="size-4 text-muted-foreground" />}Restricted mode</span>}
						hint={snapshot.loading ? "Loading plugins…" : restricted ? "Community plugins are off." : "Turn off community plugins without changing your saved choices."}>
						<Button variant={restricted ? "default" : "outline"} type="button" disabled={!canAct} onClick={() => setEnabled(!allowed)}>
							{restricted ? "Exit restricted mode" : "Turn on restricted mode"}
						</Button>
					</PluginSettingsAction>
					{restricted && <RestrictedModeTrustNotice className="mt-3 space-y-1 border-t border-border/60 pt-3 font-prose text-sm leading-relaxed text-muted-foreground" />}
				</div>
				<RestrictedModeRetry className="mt-2 space-y-2 text-xs text-destructive" />
				{(restricted || snapshot.communityChanging) && snapshot.catalogOperation?.phase !== "success" && <CatalogOperationStatus operation={snapshot.catalogOperation} />}
			</div>
			<PluginRepositoriesSection />
			<div className="space-y-3" data-testid="plugin-authoring-help">
				<h3 className="text-xs uppercase tracking-widest text-muted-foreground">Build a plugin</h3>
				<PluginSettingsAction label="Authoring skill" hint="Download the authoring skill for your coding agent.">
					<Button variant="outline" size="sm" asChild><a href="/plugin-authoring/learnharness-plugins.zip" download={`learnharness-plugins-${process.env.LH_VERSION ?? "authoring"}.zip`} data-testid="download-plugin-authoring">Download authoring skill</a></Button>
				</PluginSettingsAction>
			</div>
			{allowed && <div className="space-y-3">
				<details data-testid="plugin-install-help" className="group font-prose text-sm text-muted-foreground">
					<summary className="flex w-fit cursor-pointer list-none items-center gap-1 hover:text-foreground [&::-webkit-details-marker]:hidden"><ChevronRight aria-hidden="true" className="size-3 transition-transform group-open:rotate-90" /> Manual installation</summary>
					<ol className="mt-2 list-decimal space-y-2 pl-5">
						<li>Use the folder button at the top of the Plugins list on desktop, or find <code>plugins/</code> inside your LearnHarness data folder.</li>
						<li>Copy or clone the plugin into a folder named for its plugin ID. A prebuilt plugin contains <code>dist/manifest.json</code>; follow the project’s build instructions if it doesn’t.</li>
						<li>Use Refresh plugins at the top of the Plugins list, then enable the plugin if you trust it.</li>
						<li>Restart LearnHarness after changing loaded code. Preserve the plugin’s <code>data/</code> when updating.</li>
					</ol>
				</details>
			</div>}
		</div>
	</SettingsSection>;
}
