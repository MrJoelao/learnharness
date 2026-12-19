import { ActionIcon, SIDEBAR_CONTEXT, pluginActionDisabled } from "@/components/plugin-chrome";
import { CARD_BUSY_CLASS, CARD_IDLE_CLASS, CardArtwork, CardBusyBar, CardFooter, CardShell } from "./card-parts";
import type { PluginCardData } from "./catalog-model";
import { DefaultModeBanner } from "./mode-visuals";

export function pluginCardBanner(card: PluginCardData, className?: string) {
	return (
		<DefaultModeBanner
			mode={{ pluginId: card.pluginId, id: card.action.id }}
			className={className}
			iconNode={<ActionIcon action={card.action} className="size-5" />}
		/>
	);
}

export function ActivitiesPluginCard({
	card,
	running,
	handleOpenReadme,
	handleRun,
	style,
}: {
	card: PluginCardData;
	running: boolean;
	handleOpenReadme: (card: PluginCardData) => void;
	handleRun: (card: PluginCardData) => void;
	style?: React.CSSProperties;
}) {
	const busy = running || card.busy;
	const disabled = busy || pluginActionDisabled(card.action, SIDEBAR_CONTEXT);
	const openReadme = () => handleOpenReadme(card);
	return (
		<CardShell
			data-testid={`activities-plugin-card-${card.key}`}
			data-plugin-id={card.pluginId}
			data-action-id={card.action.id}
			style={style}
			aria-label={`View details and open ${card.action.name}`}
			onOpen={openReadme}
			stateClassName={busy ? CARD_BUSY_CLASS : CARD_IDLE_CLASS}
		>
			{busy && <CardBusyBar />}

			<CardArtwork>{pluginCardBanner(card)}</CardArtwork>

			<div className="p-3.5 sm:p-4 flex-1 flex flex-col justify-between space-y-2.5">
				<div className="space-y-1.5">
					<div className="flex items-start gap-2.5">
						<div className="flex size-7 items-center justify-center rounded-lg border border-border bg-muted/25 text-foreground shrink-0 mt-0.5">
							<ActionIcon action={card.action} className="size-3.5" />
						</div>
						<div className="min-w-0 flex-1">
							<h3 className="font-medium text-foreground text-[13px] tracking-tight truncate leading-snug" title={card.action.name}>
								{card.action.name}
							</h3>
							<p className="text-[11px] text-muted-foreground/70 truncate mt-0.5">{card.pluginName}</p>
						</div>
					</div>
					<p className="text-xs text-muted-foreground/80 line-clamp-2 leading-relaxed h-10 overflow-hidden">
						{card.description}
					</p>
				</div>
				<div className="h-5 overflow-hidden flex items-center gap-1.5 text-[11px]">
					<span data-slot="plugin-badge" className="text-[11px] text-muted-foreground/85 font-medium shrink-0">Plugin</span>
				</div>
			</div>

			<CardFooter
				onReadme={openReadme}
				onAction={(e) => {
					e.stopPropagation();
					handleRun(card);
				}}
				busy={busy}
				disabled={disabled}
				actionLabel="Open"
				busyLabel="Opening..."
				ariaLabel={`Open ${card.action.name}`}
				testId={`open-plugin-action-${card.key}`}
			/>
		</CardShell>
	);
}
