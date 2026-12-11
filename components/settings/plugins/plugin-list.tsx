"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronRight, FolderOpen, RefreshCw, Search } from "lucide-react";
import { usePlugins } from "@/components/plugins";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { COMMUNITY_CREDIT_URL } from "@/src/core";
import { SettingsSection } from "../controls";
import { PluginEnableControls } from "../plugin-enable-controls";
import { RestrictedModeRetry, RestrictedModeTrustNotice, useRestrictedMode } from "./plugin-trust";
import { CatalogOperationStatus, CommunityBadge, pluginLinkClass, repositoryLabel, useRequiredCatalog, type BrowseEntry } from "./catalog";
import { pluginMeta, pluginName } from "./plugin-info";

export type PluginFilter = "installed" | "available";

const FILTER_OPTIONS: readonly { value: PluginFilter; label: string }[] = [
	{ value: "installed", label: "Installed" },
	{ value: "available", label: "Available" },
];

const matches = (query: string, values: readonly (string | undefined)[]) => values.some(value => value?.toLocaleLowerCase().includes(query));

/** The Plugins page list: installed plugins (core and community) or the community catalog. */
export function PluginList({ filter, onFilterChange, query, onQueryChange, openDetail, openAdvanced, openCatalog }: {
	filter: PluginFilter;
	onFilterChange: (filter: PluginFilter) => void;
	query: string;
	onQueryChange: (query: string) => void;
	openDetail: (id: string) => void;
	openAdvanced: () => void;
	openCatalog: (key: string) => void;
}) {
	const { manager, snapshot } = usePlugins();
	const { allowed, restricted, canAct, setEnabled } = useRestrictedMode();
	const openFolder = window.lh?.openPluginsFolder;
	const [folderError, setFolderError] = useState(false);
	const match = query.trim().toLocaleLowerCase();
	return <SettingsSection title="Plugins" testid="section-plugins">
		<div className="flex flex-col gap-3">
			<div className="flex items-center justify-end gap-1">
				<Button variant="ghost" size="icon-sm" aria-label="Refresh plugins" title="Refresh plugins" aria-busy={snapshot.refreshing}
					disabled={!manager || snapshot.refreshing || snapshot.plugins.some(plugin => plugin.busy)} onClick={() => void manager?.refresh()}>
					<RefreshCw aria-hidden="true" className={snapshot.refreshing ? "animate-spin" : undefined} />
				</Button>
				{openFolder && <Button variant="ghost" size="icon-sm" aria-label="Open plugins folder" title="Open plugins folder" onClick={() => {
					setFolderError(false);
					void openFolder().catch(() => setFolderError(true));
				}}><FolderOpen aria-hidden="true" /></Button>}
				<Button type="button" variant="outline" size="sm" onClick={openAdvanced}>Advanced</Button>
			</div>
			{folderError && <p role="alert" className="font-prose text-sm text-destructive">Could not open the plugins folder.</p>}
			{snapshot.conflicts.map(conflict => <p role="alert" key={conflict.id} className="break-words font-prose text-sm text-destructive">{conflict.error}</p>)}
			{snapshot.error && snapshot.error !== snapshot.communityModeError && <p role="alert" className="text-xs text-destructive">{snapshot.error}</p>}
			<CatalogOperationStatus operation={snapshot.catalogOperation} />
			{restricted && <div data-testid="plugins-restricted-banner" className="space-y-3 rounded-lg border border-border bg-muted/25 p-4">
				<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
					<p className="font-prose text-base font-semibold">Restricted mode is on. Community plugins are turned off.</p>
					<Button type="button" disabled={!canAct} onClick={() => setEnabled(true)}>Exit restricted mode</Button>
				</div>
				<RestrictedModeTrustNotice className="space-y-1 font-prose text-sm leading-relaxed text-muted-foreground" />
			</div>}
			<RestrictedModeRetry className="space-y-2 text-xs text-destructive" />
			<div className="flex flex-wrap items-center gap-3">
				<div className="relative min-w-[12rem] flex-1">
					<Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
					<input type="search" aria-label="Search plugins" placeholder="Search plugins…" spellCheck={false} value={query} onChange={event => onQueryChange(event.target.value)}
						className="h-8 w-full rounded-lg border border-border bg-background pr-2 pl-8 text-xs outline-none placeholder:text-muted-foreground focus:border-ring" />
				</div>
				<div role="radiogroup" aria-label="Show plugins" data-testid="plugins-filter" className="flex gap-1 rounded-lg border border-border/60 bg-muted/30 p-0.5">
					{FILTER_OPTIONS.map(option => <button key={option.value} type="button" role="radio" aria-checked={option.value === filter}
						data-option-value={option.value} onClick={() => onFilterChange(option.value)}
						className={`lh-pill border text-xs font-medium transition-colors ${option.value === filter ? "border-border/60 bg-background text-foreground shadow-sm" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
						{option.label}
					</button>)}
				</div>
			</div>
			{filter === "installed" ? <InstalledList match={match} restricted={restricted} openDetail={openDetail} />
				: snapshot.loading ? <p role="status" className="text-xs text-muted-foreground">Loading plugins…</p>
					: allowed ? snapshot.communityChanging ? <p role="status" className="text-sm text-muted-foreground">Loading community plugins…</p> : <AvailableList match={match} openCatalog={openCatalog} /> : null}
		</div>
	</SettingsSection>;
}

function RowShell({ testid, dimmed, name, meta, badge, description, extra, status, rowKey, onOpen, controls }: {
	testid: string; dimmed?: boolean; name: string; meta: string; badge?: ReactNode; description?: string; extra?: ReactNode; status?: string; rowKey: string; onOpen: () => void; controls?: ReactNode;
}) {
	const id = useId();
	const describedBy = [meta && `${id}-meta`, description && `${id}-description`, extra && `${id}-extra`].filter(Boolean).join(" ");
	return <div data-testid={testid} className={cn("border-t border-border/60", dimmed && "opacity-60")}>
		<div className="flex items-center gap-3">
			<button type="button" data-row-key={rowKey} aria-label={name} aria-describedby={describedBy || undefined} onClick={onOpen}
				className="flex min-w-0 flex-1 items-center gap-3 py-2.5 text-left transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
				<span className="min-w-0 flex-1 font-prose">
					<span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
						<span className="break-words text-base font-semibold">{name}</span>
						{meta && <span id={`${id}-meta`} className="text-sm text-muted-foreground">{meta}</span>}
						{badge}
					</span>
					{description && <span id={`${id}-description`} className="mt-0.5 block truncate text-sm text-muted-foreground">{description}</span>}
					{extra && <span id={`${id}-extra`} className="block">{extra}</span>}
				</span>
				<ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
			</button>
			{status && <span role="status" className="shrink-0 text-sm text-muted-foreground">{status}</span>}
			{controls}
		</div>
	</div>;
}

function InstalledList({ match, restricted: modeRestricted, openDetail }: { match: string; restricted: boolean; openDetail: (id: string) => void }) {
	const { snapshot } = usePlugins();
	if (snapshot.loading) return <p role="status" className="text-xs text-muted-foreground">Loading plugins…</p>;
	const visible = snapshot.plugins
		.filter(plugin => matches(match, [pluginName(plugin.info), plugin.info.manifest?.author, plugin.info.manifest?.description, plugin.info.id]))
		.sort((a, b) => pluginName(a.info).localeCompare(pluginName(b.info)) || a.info.id.localeCompare(b.info.id));
	if (visible.length === 0) return <p role="status" className="text-xs text-muted-foreground">{match ? "No plugins match." : "No plugins installed."}</p>;
	return <div className="flex flex-col" data-testid="plugins-installed-list">
		{visible.map(plugin => {
			const { info } = plugin;
			const community = info.origin === "community";
			const name = pluginName(info);
			const meta = pluginMeta(info);
			const status = plugin.busy ? "Saving…" : plugin.phase === "loading" ? "Loading…" : undefined;
			const restricted = community && modeRestricted;
			return <div key={info.id}>
				<RowShell testid={`plugin-${info.id}`} dimmed={restricted} name={name} meta={meta} badge={community && <CommunityBadge />}
					description={info.manifest?.description} rowKey={info.id} onOpen={() => openDetail(info.id)} status={status}
					controls={<PluginEnableControls plugin={plugin} disabled={restricted} />} />
				{plugin.error && <p role="alert" className="mb-2 break-words text-xs text-destructive">{plugin.error}</p>}
			</div>;
		})}
	</div>;
}

/** Mounted only while the catalog may be shown, so nothing is fetched in restricted mode. */
function AvailableList({ match, openCatalog }: { match: string; openCatalog: (key: string) => void }) {
	const { snapshot } = usePlugins();
	const { entries, problem, repositoryErrors, retry, sources } = useRequiredCatalog();
	const installedIds = new Set(snapshot.plugins.filter(plugin => plugin.info.origin === "community").map(plugin => plugin.info.id));
	const visible = entries?.filter((entry: BrowseEntry) => !installedIds.has(entry.id) && matches(match, [entry.name, entry.author, entry.description, entry.id]))
		.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id) || a.key.localeCompare(b.key));
	const loading = sources.website === "loading" || sources.repositories === "loading";
	return <div className="flex flex-col gap-3" data-testid="plugins-available-list">
		{problem && <div role="alert" className="space-y-2 text-sm text-destructive"><p>{problem}</p><Button type="button" variant="outline" size="sm" onClick={retry}>Refresh</Button></div>}
		{repositoryErrors.map(error => <p key={error} role="alert" className="break-words font-prose text-sm text-muted-foreground" data-testid="plugin-repository-error">{error}</p>)}
		{visible?.length === 0 && !loading && <p role="status" className="text-sm text-muted-foreground">{match ? "No plugins match." : "No plugins available."}</p>}
		<div className="flex flex-col">
			{visible?.map(entry => <RowShell key={entry.key} testid={`plugin-available-${entry.id}`} name={entry.name} meta={entry.author} description={entry.description}
				extra={entry.kind === "repository" && <span className="block break-words text-xs text-muted-foreground" data-testid="plugin-repository-source">From {repositoryLabel(entry.plugin)}</span>}
				rowKey={entry.key} onOpen={() => openCatalog(entry.key)} />)}
		</div>
		{loading && <p role="status" className="text-sm text-muted-foreground">Loading community plugins…</p>}
		<p className="text-xs text-muted-foreground" data-testid="community-plugin-credit">Seeded from <a className={pluginLinkClass} href={COMMUNITY_CREDIT_URL} target="_blank" rel="noreferrer">RA!DEN's awesome list</a>. Thanks to the plugin authors.</p>
	</div>;
}
