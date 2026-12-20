import type { PluginModeMetadata } from "@/src/core";
import { AlertCircleIcon, BookOpenIcon } from "lucide-react";
import { CARD_BUSY_CLASS, CARD_IDLE_CLASS, CardArtwork, CardBusyBar, CardFooter, CardShell } from "./card-parts";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { isPluginErrored, modeHasRenderer, modeStatusNotice, pluginErrorDetail, resolveModeImageUrl, type StatusNotice } from "./mode-status";
import { DifficultyDots, getModeIcon, getModeKey, ModeImage } from "./mode-visuals";
import type { ActivePluginState, ModeRendererRef, RendererLookup } from "./types";

interface ActivitiesModeCardProps {
	mode: PluginModeMetadata;
	activePlugins: readonly ActivePluginState[];
	activeModeRenderers: readonly ModeRendererRef[];
	activeManager?: RendererLookup | null;
	launchingModeKeys: Set<string>;
	handleOpenReadme: (mode: PluginModeMetadata) => void;
	handleLaunch: (mode: PluginModeMetadata) => void;
	style?: React.CSSProperties;
}

const OVERLAY_ACTION_CLASS = "mt-3 inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-muted-foreground/80 hover:text-foreground bg-muted/40 hover:bg-muted/70 border border-border rounded-md transition-colors cursor-pointer";

function UnavailableOverlay({
	notice,
	isPluginError,
	children,
}: {
	notice: StatusNotice | null;
	isPluginError: boolean;
	children: React.ReactNode;
}) {
	return (
		<div
			data-testid="activities-card-unavailable-overlay"
			className="absolute inset-0 z-20 flex flex-col items-center justify-center p-4 lh-scrim text-center select-none"
		>
			<div className="flex size-9 items-center justify-center rounded-xl border border-border bg-muted/40 mb-2">
				<AlertCircleIcon className={isPluginError ? "size-4.5 text-destructive" : "size-4.5 text-muted-foreground/80"} />
			</div>
			<p
				data-testid={notice?.testId}
				className="text-xs font-semibold text-foreground tracking-tight"
			>
				{notice?.text}
			</p>
			{notice?.title && (
				<p className="text-[11px] text-muted-foreground/80 mt-1 max-w-[208px] line-clamp-2 leading-relaxed">
					{notice.title}
				</p>
			)}
			{children}
		</div>
	);
}

/** A failed activation: one recovery action into Settings, the plain-text cause collapsed. */
function PluginErrorActions({ pluginId, detail }: { pluginId: string; detail: string | null }) {
	const { open: openSettings } = useSettingsDialog();
	return (
		<>
			<button
				type="button"
				data-testid="activities-card-open-plugin-settings"
				onClick={(e) => {
					e.stopPropagation();
					openSettings(`plugin:${pluginId}`);
				}}
				className={OVERLAY_ACTION_CLASS}
			>
				<span>Open plugin settings</span>
			</button>
			{detail && (
				<details
					data-testid="activities-card-error-details"
					onClick={(e) => e.stopPropagation()}
					className="mt-2 max-w-[208px] text-[11px] text-muted-foreground"
				>
					<summary className="cursor-pointer select-none">Details</summary>
					<p className="mt-1 break-words text-left">{detail}</p>
				</details>
			)}
		</>
	);
}

function ModeCardMeta({ mode }: { mode: PluginModeMetadata }) {
	return (
		<div className="h-5 overflow-hidden flex items-center gap-1.5 text-[11px]">
			{mode.difficulty && (
				<span
					data-slot="difficulty-badge"
					className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground/85 font-medium capitalize shrink-0"
				>
					<DifficultyDots difficulty={mode.difficulty} />
					<span>{mode.difficulty}</span>
				</span>
			)}
			{mode.activityType && (
				<>
					{mode.difficulty && <span className="text-border shrink-0">·</span>}
					<span
						data-slot="activity-type-badge"
						className="text-[11px] text-muted-foreground/75 capitalize shrink-0"
					>
						{mode.activityType}
					</span>
				</>
			)}
			{mode.tags && mode.tags.slice(0, 2).map(tag => (
				<span
					key={tag}
					data-slot="tag-badge"
					className="text-[10.5px] font-mono text-muted-foreground/50 ml-0.5 truncate"
				>
					#{tag}
				</span>
			))}
		</div>
	);
}

function modeCardStateClass(isUnavailable: boolean, isLaunching: boolean): string {
	if (isUnavailable) return "border-border bg-card cursor-default";
	return isLaunching ? CARD_BUSY_CLASS : CARD_IDLE_CLASS;
}

export function ActivitiesModeCard({
	mode,
	activePlugins,
	activeModeRenderers,
	activeManager,
	launchingModeKeys,
	handleOpenReadme,
	handleLaunch,
	style,
}: ActivitiesModeCardProps) {
	const modeKey = getModeKey(mode.pluginId, mode.id);
	const IconComponent = getModeIcon(mode.icon);
	const isLaunching = launchingModeKeys.has(modeKey);

	const hasRenderer = modeHasRenderer(mode, activeModeRenderers, activeManager);
	const plugin = activePlugins.find(p => p.info.id === mode.pluginId);
	const statusNotice = modeStatusNotice(plugin, hasRenderer);
	const isUnavailable = statusNotice !== null;
	const openReadme = () => handleOpenReadme(mode);
	const errored = isPluginErrored(plugin);

	return (
		<CardShell
			data-testid={`activities-mode-card-${modeKey}`}
			data-mode-key={modeKey}
			data-plugin-id={mode.pluginId}
			data-mode-id={mode.id}
			style={style}
			aria-label={`View details and launch ${mode.name}`}
			onOpen={openReadme}
			stateClassName={modeCardStateClass(isUnavailable, isLaunching)}
		>
			{isUnavailable && (
				<UnavailableOverlay notice={statusNotice} isPluginError={errored}>
					{errored ? (
						<PluginErrorActions pluginId={mode.pluginId} detail={pluginErrorDetail(plugin)} />
					) : (
						<button
							type="button"
							onClick={(e) => {
								e.stopPropagation();
								openReadme();
							}}
							className={OVERLAY_ACTION_CLASS}
						>
							<BookOpenIcon className="size-3 text-muted-foreground/70" />
							<span>Readme</span>
						</button>
					)}
				</UnavailableOverlay>
			)}

			{isLaunching && <CardBusyBar />}

			<CardArtwork>
				<ModeImage
					imageUrl={resolveModeImageUrl(mode, plugin)}
					mode={mode}
					draggable={false}
					className="w-full h-full object-cover select-none pointer-events-none"
				/>
			</CardArtwork>

			<div className="p-3.5 sm:p-4 flex-1 flex flex-col justify-between space-y-2.5">
				<div className="space-y-1.5">
					<div className="flex items-start gap-2.5">
						<div className="flex size-7 items-center justify-center rounded-lg border border-border bg-muted/25 text-foreground shrink-0 transition-colors mt-0.5">
							<IconComponent className="size-3.5 stroke-[1.5]" />
						</div>
						<div className="min-w-0 flex-1">
							<h3 className="font-medium text-foreground text-[13px] tracking-tight truncate leading-snug" title={mode.name}>
								{mode.name}
							</h3>
							{mode.category && (
								<p className="text-[11px] text-muted-foreground/70 truncate mt-0.5">
									{mode.category}
								</p>
							)}
						</div>
					</div>

					<p className="text-xs text-muted-foreground/80 line-clamp-2 leading-relaxed h-10 overflow-hidden">
						{mode.description}
					</p>
				</div>

				<ModeCardMeta mode={mode} />
			</div>

			<CardFooter
				onReadme={openReadme}
				onAction={(e) => {
					if (typeof e?.stopPropagation === "function") {
						e.stopPropagation();
					}
					handleLaunch(mode);
				}}
				busy={isLaunching}
				disabled={isUnavailable || isLaunching}
				actionLabel="Launch"
				busyLabel="Launching..."
				ariaLabel={`Launch ${mode.name}`}
				testId={`launch-mode-${modeKey}`}
			/>
		</CardShell>
	);
}
