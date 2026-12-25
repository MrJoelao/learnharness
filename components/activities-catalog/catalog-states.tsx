import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { AlertCircleIcon, ArrowDownIcon, LayoutGridIcon, RefreshCwIcon, SearchIcon, XIcon } from "lucide-react";
import { resultsHeading, resultsNoun } from "./catalog-model";
import { PULL_THRESHOLD } from "./use-pull-refresh";

const GRID_CLASS = "grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4.5";

export function PullIndicator({
	pullDistance,
	isPulling,
	refreshing,
}: {
	pullDistance: number;
	isPulling: boolean;
	refreshing: boolean;
}) {
	const pulled = pullDistance > 0;
	const offsetY = refreshing ? 8 : pulled ? Math.min(pullDistance * 0.5, 48) - 20 : -20;
	return (
		<div
			data-testid="activities-pull-indicator"
			aria-hidden={!pulled && !refreshing}
			className={cn(
				"relative z-10 h-0 w-full flex items-start justify-center overflow-visible pointer-events-none select-none transition-[transform,opacity]",
				isPulling ? "duration-(--lh-duration-75)" : "duration-(--lh-duration-300) ease-out"
			)}
			style={{
				opacity: refreshing ? 1 : pulled ? Math.min(1, pullDistance / 10) : 0,
				transform: `translateY(${offsetY}px)`,
			}}
		>
			<div
				className={cn(
					"flex shrink-0 items-center justify-center size-10 rounded-full bg-card border border-border shadow-lg relative transition-transform",
					isPulling ? "duration-0" : "duration-(--lh-duration-200) ease-out"
				)}
				style={{
					transform: `scale(${refreshing ? 1 : Math.min(1, Math.max(0.6, pullDistance / 28))})`,
				}}
			>
				<svg className="size-6 text-muted-foreground/25" viewBox="0 0 24 24">
					<circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5" fill="none" />
					<circle
						cx="12"
						cy="12"
						r="9"
						stroke="currentColor"
						strokeWidth="2.5"
						fill="none"
						className="text-primary transition-[stroke-dashoffset] duration-(--lh-duration-75)"
						strokeDasharray={56.55}
						strokeDashoffset={56.55 * (1 - Math.min(1, pullDistance / PULL_THRESHOLD))}
						strokeLinecap="round"
						transform="rotate(-90 12 12)"
					/>
				</svg>
				<div className="absolute inset-0 flex items-center justify-center">
					{refreshing ? (
						<RefreshCwIcon className="size-4 text-primary animate-spin" />
					) : (
						<ArrowDownIcon
							className={cn(
								"size-4 transition-transform duration-(--lh-duration-200)",
								pullDistance >= PULL_THRESHOLD ? "rotate-180 text-primary" : "rotate-0 text-muted-foreground"
							)}
						/>
					)}
				</div>
			</div>
		</div>
	);
}

export function ErrorBanner({ message, onRetry }: { message: string; onRetry: () => void }) {
	return (
		<div
			role="alert"
			data-testid="activities-error"
			className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-destructive flex items-start gap-3"
		>
			<AlertCircleIcon className="size-5 shrink-0 mt-0.5" />
			<div className="flex-1 space-y-1">
				<p className="font-medium text-sm">Failed to load activities</p>
				<p className="text-xs opacity-90">{message}</p>
			</div>
			<Button
				variant="outline"
				size="sm"
				onClick={onRetry}
				data-testid="activities-retry-button"
				className="shrink-0 h-8 px-3 rounded-lg border-destructive/30 hover:bg-destructive/20 text-destructive cursor-pointer text-xs"
			>
				Retry
			</Button>
		</div>
	);
}

export function LaunchErrorBanner({ message, onDismiss }: { message: string; onDismiss: () => void }) {
	return (
		<div
			role="alert"
			data-testid="activities-launch-error"
			className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-destructive flex items-start justify-between gap-3"
		>
			<div className="flex items-start gap-3">
				<AlertCircleIcon className="size-5 shrink-0 mt-0.5" />
				<div className="space-y-1">
					<p className="font-medium text-sm">Launch Error</p>
					<p className="text-xs opacity-90">{message}</p>
				</div>
			</div>
			<button
				type="button"
				onClick={onDismiss}
				aria-label="Dismiss error"
				className="p-1 rounded-md text-destructive hover:bg-destructive/20 cursor-pointer transition-colors"
			>
				<XIcon className="size-4" />
			</button>
		</div>
	);
}

const LOADING_PLACEHOLDERS = [1, 2, 3, 4, 5, 6];

export function LoadingGrid() {
	return (
		<div data-testid="activities-loading" className={GRID_CLASS}>
			{LOADING_PLACEHOLDERS.map(n => (
				<div
					key={n}
					className="rounded-xl border border-border bg-card p-4 sm:p-5 animate-pulse space-y-3"
				>
					<div className="flex items-start gap-3">
						<div className="size-8 rounded-lg bg-muted/60 shrink-0" />
						<div className="space-y-1.5 flex-1 min-w-0">
							<div className="h-4 w-2/3 bg-muted/60 rounded" />
							<div className="h-3 w-1/3 bg-muted/40 rounded" />
						</div>
					</div>
					<div className="space-y-1.5 pt-1">
						<div className="h-3 w-full bg-muted/40 rounded" />
						<div className="h-3 w-4/5 bg-muted/40 rounded" />
					</div>
					<div className="flex gap-1.5 pt-1">
						<div className="h-4 w-16 bg-muted/40 rounded-md" />
						<div className="h-4 w-14 bg-muted/40 rounded-md" />
					</div>
					<div className="mt-4 pt-3 border-t border-border flex items-center justify-between">
						<div className="h-3 w-14 bg-muted/30 rounded" />
						<div className="h-7 w-20 bg-muted/60 rounded-lg" />
					</div>
				</div>
			))}
		</div>
	);
}

function MessageCard({
	testId,
	extraClassName,
	icon,
	title,
	body,
	actionTestId,
	actionLabel,
	onAction,
}: {
	testId: string;
	extraClassName?: string;
	icon: React.ReactNode;
	title: string;
	body: string;
	actionTestId: string;
	actionLabel: string;
	onAction: () => void;
}) {
	return (
		<div
			data-testid={testId}
			className={cn("rounded-xl border border-border bg-card p-10 sm:p-12 text-center max-w-md mx-auto space-y-4", extraClassName)}
		>
			<div className="mx-auto flex size-12 items-center justify-center rounded-lg border border-border bg-muted/40 text-muted-foreground">
				{icon}
			</div>
			<div className="space-y-1.5">
				<h3 className="text-base font-semibold text-foreground">{title}</h3>
				<p className="text-xs text-muted-foreground leading-relaxed">{body}</p>
			</div>
			<div className="pt-2">
				<Button
					variant="outline"
					size="sm"
					onClick={onAction}
					data-testid={actionTestId}
					className="cursor-pointer rounded-lg border-border text-xs font-medium hover:bg-muted/60"
				>
					{actionLabel}
				</Button>
			</div>
		</div>
	);
}

/** 0 activities: open centered layout like the empty archive, no card. */
export function EmptyState({ onBrowsePlugins }: { onBrowsePlugins: () => void }) {
	return (
		<div
			data-testid="activities-empty"
			className="flex flex-1 flex-col items-center justify-center text-center"
		>
			<div className="flex size-12 items-center justify-center rounded-full bg-muted/40 text-muted-foreground mb-4">
				<LayoutGridIcon className="size-6" />
			</div>
			<h2 className="text-base font-semibold text-foreground">No activities available</h2>
			<p className="mt-1.5 max-w-md text-sm text-muted-foreground leading-relaxed">
				Install or enable a plugin in Settings to use activities. Existing workspaces need their original plugin.
			</p>
			<button
				type="button"
				data-testid="activities-browse-plugins"
				onClick={onBrowsePlugins}
				className="mt-4 rounded-md border border-border bg-card px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-accent cursor-pointer"
			>
				Browse Community Plugins
			</button>
		</div>
	);
}

export function NoResults({ onReset }: { onReset: () => void }) {
	return (
		<MessageCard
			testId="activities-no-results"
			extraClassName="activities-card-enter"
			icon={<SearchIcon className="size-6 stroke-[1.5]" />}
			title="No matching activities found"
			body="No activities match your search or filter criteria. Try adjusting your search query or removing active filters."
			actionTestId="activities-reset-search"
			actionLabel="Reset Filters"
			onAction={onReset}
		/>
	);
}

export function ResultsHeader({
	searchQuery,
	category,
	count,
	hasPluginCards,
}: {
	searchQuery: string;
	category: string;
	count: number;
	hasPluginCards: boolean;
}) {
	return (
		<div className="flex items-center justify-between text-xs text-muted-foreground pb-0.5 activities-card-enter">
			<span>
				{resultsHeading(searchQuery, category)}{" "}
				• {count} {resultsNoun(count, hasPluginCards)} found
			</span>
		</div>
	);
}

export function EntryGrid({ children }: { children: React.ReactNode }) {
	return (
		<div
			data-testid="activities-grid"
			className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4.5 items-stretch"
		>
			{children}
		</div>
	);
}
