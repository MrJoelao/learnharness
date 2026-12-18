import { HostDialog } from "@/components/host-dialog";
import { HostMarkdown } from "@/components/host-markdown";
import { InteractionLayersProvider, useOptionalInteractionLayers } from "@/components/interaction-layers";
import { SIDEBAR_CONTEXT, pluginActionDisabled } from "@/components/plugin-chrome";
import { cn } from "@/lib/utils";
import type { PluginModeMetadata } from "@/src/core";
import { ArrowRightIcon, XIcon } from "lucide-react";
import type { PluginCardData } from "./catalog-model";
import { isPluginDisabled, isPluginErrored, modeHasRenderer, resolveModeImageUrl } from "./mode-status";
import { DifficultyDots, getModeKey, ModeImage } from "./mode-visuals";
import { pluginCardBanner } from "./plugin-card";
import type { ActivePluginState, ModeRendererRef, RendererLookup } from "./types";

const BANNER_CLASS = "relative w-full h-40 sm:h-48 overflow-hidden border-b border-border bg-muted/40 shrink-0 select-none";
const PILL_BASE_CLASS = "lh-pill pointer-events-auto inline-flex [--pill:2.5rem] items-center justify-center gap-2 text-xs sm:text-sm font-medium shadow-md border border-foreground/10";
const PILL_COLOR_CLASS = "bg-foreground text-background hover:bg-foreground/90 active:scale-[0.98]";

interface ReadmeBodyProps {
	isLoadingReadme: boolean;
	readmeContent: string | null;
	skeleton: React.ReactNode;
}

interface ReadmeDialogShellProps extends ReadmeBodyProps {
	onClose: () => void;
	ariaLabel: string;
	frameTestId: string;
	onScroll: (e: React.UIEvent<HTMLDivElement>) => void;
	banner: React.ReactNode;
	meta: React.ReactNode;
	pill: React.ReactNode;
}

function ReadmeBody({ isLoadingReadme, readmeContent, skeleton }: ReadmeBodyProps) {
	if (isLoadingReadme) return skeleton;
	if (!readmeContent) return null;
	return (
		<div className="prose prose-sm dark:prose-invert max-w-none text-foreground/90 leading-relaxed text-xs sm:text-sm">
			<HostMarkdown text={readmeContent} />
		</div>
	);
}

function ReadmeDialogShell({ onClose, ariaLabel, frameTestId, onScroll, banner, meta, pill, ...body }: ReadmeDialogShellProps) {
	const layersController = useOptionalInteractionLayers();
	const dialogElement = (
		<HostDialog
			open
			onClose={onClose}
			aria-label={ariaLabel}
			backdropProps={{
				"data-testid": "activities-readme-dialog-backdrop",
				className: "fixed inset-0 z-50 flex items-center justify-center lh-scrim p-4 sm:p-6",
			}}
			frame={
				<div
					data-testid={frameTestId}
					className="relative max-h-[88vh] supports-[height:1dvh]:max-h-[88dvh] w-full max-w-3xl flex flex-col rounded-2xl border border-border lh-surface-raised shadow-2xl overflow-hidden"
					onClick={(e) => e.stopPropagation()}
				/>
			}
		>
			<button
				type="button"
				onClick={onClose}
				aria-label="Close documentation"
				data-testid="activities-close-readme"
				className="absolute top-3.5 right-3.5 z-30 size-8 sm:size-9 rounded-full flex items-center justify-center lh-surface-floating hover:bg-background text-muted-foreground hover:text-foreground border border-border shadow-xs transition-colors cursor-pointer"
			>
				<XIcon className="size-4" />
			</button>

			<div onScroll={onScroll} className="flex-1 overflow-y-auto overscroll-contain">
				{banner}

				<div className="p-6 sm:p-7 space-y-5 pb-8">
					{meta}
					<ReadmeBody {...body} />
					<div className="h-20 shrink-0 select-none pointer-events-none" aria-hidden="true" />
				</div>
			</div>

			<div className="absolute bottom-5 inset-x-0 flex justify-center z-20 pointer-events-none">
				{pill}
			</div>
		</HostDialog>
	);
	return layersController ? dialogElement : (
		<InteractionLayersProvider>
			{dialogElement}
		</InteractionLayersProvider>
	);
}

interface ReadmeState extends Omit<ReadmeBodyProps, "skeleton"> {
	isLaunchPillVisible: boolean;
	onScroll: (e: React.UIEvent<HTMLDivElement>) => void;
	onClose: () => void;
}

const PLUGIN_SKELETON = (
	<div data-testid="activities-readme-loading" className="animate-pulse space-y-3 py-2 select-none">
		<div className="h-6 w-3/5 bg-muted/60 rounded-md" />
		<div className="h-3.5 w-full bg-muted/40 rounded" />
		<div className="h-3.5 w-[75%] bg-muted/40 rounded" />
	</div>
);

export function PluginReadmeDialog({
	card,
	running,
	onRun,
	state,
}: {
	card: PluginCardData;
	running: boolean;
	onRun: (card: PluginCardData) => void;
	state: ReadmeState;
}) {
	const disabled = running || card.busy || pluginActionDisabled(card.action, SIDEBAR_CONTEXT);
	return (
		<ReadmeDialogShell
			onClose={state.onClose}
			ariaLabel={`Documentation for ${card.pluginName}`}
			frameTestId="activities-plugin-readme-dialog"
			onScroll={state.onScroll}
			banner={<div className={BANNER_CLASS}>{pluginCardBanner(card)}</div>}
			meta={
				<div data-testid="activities-plugin-meta" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground/80 pb-3 border-b border-border">
					<span className="text-foreground/85 font-medium">{card.pluginName}</span>
					{card.version && <span className="font-mono text-[11px]">v{card.version}</span>}
					{card.author && <span>{card.author}</span>}
				</div>
			}
			isLoadingReadme={state.isLoadingReadme}
			readmeContent={state.readmeContent}
			skeleton={PLUGIN_SKELETON}
			pill={
				<button
					type="button"
					onClick={() => { onRun(card); }}
					disabled={disabled}
					data-testid="activities-readme-open-button"
					data-icon="end"
					className={cn(
						PILL_BASE_CLASS,
						PILL_COLOR_CLASS,
						"transition-colors cursor-pointer select-none",
						"disabled:opacity-50 disabled:pointer-events-none",
						state.isLaunchPillVisible ? "opacity-100" : "opacity-0 pointer-events-none",
					)}
				>
					<span>Open</span>
					<ArrowRightIcon />
				</button>
			}
		/>
	);
}

function ModeReadmeMeta({ mode }: { mode: PluginModeMetadata }) {
	const hasTags = Boolean(mode.tags && mode.tags.length > 0);
	if (!mode.difficulty && !mode.activityType && !hasTags) return null;
	return (
		<div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground/80 pb-3 border-b border-border">
			{mode.difficulty && (
				<div className="inline-flex items-center gap-1.5 text-foreground/85 font-medium">
					<DifficultyDots difficulty={mode.difficulty} />
					<span className="capitalize">{mode.difficulty}</span>
				</div>
			)}
			{mode.difficulty && (mode.activityType || hasTags) && (
				<span className="text-border" aria-hidden="true">•</span>
			)}
			{mode.activityType && (
				<span className="capitalize text-muted-foreground">
					{mode.activityType}
				</span>
			)}
			{mode.activityType && hasTags && (
				<span className="text-border" aria-hidden="true">•</span>
			)}
			{mode.tags?.map(t => (
				<span key={t} className="text-muted-foreground/70 font-mono text-[11px]">
					#{t}
				</span>
			))}
		</div>
	);
}

const SKELETON_BULLET_WIDTHS = ["w-2/3", "w-1/2", "w-3/5"];

const MODE_SKELETON = (
	<div
		data-testid="activities-readme-loading"
		className="animate-pulse space-y-4 py-2 select-none"
	>
		<div className="h-6 w-3/5 bg-muted/60 rounded-md" />

		<div className="space-y-2 pt-1">
			<div className="h-3.5 w-full bg-muted/40 rounded" />
			<div className="h-3.5 w-[92%] bg-muted/40 rounded" />
			<div className="h-3.5 w-[75%] bg-muted/40 rounded" />
		</div>

		<div className="h-5 w-2/5 bg-muted/50 rounded-md pt-2" />

		<div className="space-y-2.5 pt-1">
			{SKELETON_BULLET_WIDTHS.map(width => (
				<div key={width} className="flex items-center gap-2">
					<div className="size-1.5 rounded-full bg-muted/50 shrink-0" />
					<div className={cn("h-3.5 bg-muted/40 rounded", width)} />
				</div>
			))}
		</div>

		<div className="space-y-2 pt-2">
			<div className="h-3.5 w-[95%] bg-muted/40 rounded" />
			<div className="h-3.5 w-[80%] bg-muted/40 rounded" />
		</div>
	</div>
);

export function ModeReadmeDialog({
	mode,
	activePlugins,
	activeModeRenderers,
	activeManager,
	launchingModeKeys,
	onLaunch,
	state,
}: {
	mode: PluginModeMetadata;
	activePlugins: readonly ActivePluginState[];
	activeModeRenderers: readonly ModeRendererRef[];
	activeManager?: RendererLookup | null;
	launchingModeKeys: Set<string>;
	onLaunch: (mode: PluginModeMetadata) => void;
	state: ReadmeState;
}) {
	const plugin = activePlugins.find(p => p.info.id === mode.pluginId);
	const isLaunchDisabled = !modeHasRenderer(mode, activeModeRenderers, activeManager)
		|| isPluginDisabled(plugin)
		|| isPluginErrored(plugin)
		|| launchingModeKeys.has(getModeKey(mode.pluginId, mode.id));

	return (
		<ReadmeDialogShell
			onClose={state.onClose}
			ariaLabel={`Documentation for ${mode.name}`}
			frameTestId="activities-readme-dialog"
			onScroll={state.onScroll}
			banner={
				<div className={BANNER_CLASS}>
					<ModeImage imageUrl={resolveModeImageUrl(mode, plugin)} mode={mode} className="w-full h-full object-cover" />
				</div>
			}
			meta={<ModeReadmeMeta mode={mode} />}
			isLoadingReadme={state.isLoadingReadme}
			readmeContent={state.readmeContent}
			skeleton={MODE_SKELETON}
			pill={
				<button
					type="button"
					onClick={() => {
						state.onClose();
						onLaunch(mode);
					}}
					disabled={isLaunchDisabled}
					data-testid="activities-readme-launch-button"
					data-icon="end"
					className={cn(
						PILL_BASE_CLASS,
						PILL_COLOR_CLASS,
						/* NON MODIFICARE QUESTA ANIMAZIONE: transition-all è necessaria qui per la fluidità e sincronia della pillola fluttuante ad auto-scomparsa (traslazione, opacità, background, pointer-events). Restringere le transizioni ha già rotto l'animazione più volte in passato. */
						"transition-all duration-(--lh-duration-300) ease-out delay-[calc(var(--lh-duration)/3)] hover:delay-0 active:delay-0 active:duration-(--lh-duration-75) cursor-pointer select-none",
						"disabled:opacity-50 disabled:pointer-events-none",
						state.isLaunchPillVisible
							? "translate-y-0 opacity-100"
							: "translate-y-14 opacity-0 pointer-events-none"
					)}
				>
					<span>Launch Mode</span>
					<ArrowRightIcon />
				</button>
			}
		/>
	);
}
