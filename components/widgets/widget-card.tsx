"use client";

/** A widget's card: being built, failed, or running (presentational). */

import { useState } from "react";
import { MaximizeIcon, RotateCcwIcon, WrenchIcon, XIcon } from "lucide-react";
import { BrailleSpinner } from "@/components/braille-spinner";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import { HostDialog } from "@/components/host-dialog";
import { WidgetFrame, type WidgetExercise } from "@/components/widgets/widget-frame";

export type WidgetCardState =
	| { kind: "building"; title?: string }
	| { kind: "ready"; title: string; html: string; verifying?: boolean }
	| { kind: "failed"; title?: string; error: string; specText: string; invalidSpec?: boolean };
type CardState<Kind extends WidgetCardState["kind"]> = Extract<WidgetCardState, { kind: Kind }>;

const iconButton = "flex size-6 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground";

export function WidgetCard({ state, themeCss, actionError, onRetry, onRepair, exercise }: {
	state: WidgetCardState;
	themeCss: string;
	/** Set for a `widget_check` exercise (see WidgetFrame). */
	exercise?: WidgetExercise;
	actionError?: string;
	onRetry?: () => void;
	onRepair?: (error: string) => void;
}) {
	// Kept here so that a retry that fails again leaves the spec open.
	const [showSpec, setShowSpec] = useState(false);
	switch (state.kind) {
		case "building": return <BuildingCard title={state.title} />;
		case "failed": return <FailedCard state={state} actionError={actionError} onRetry={onRetry} showSpec={showSpec} onToggleSpec={() => setShowSpec((v) => !v)} />;
		case "ready": return <ReadyCard state={state} themeCss={themeCss} actionError={actionError} onRepair={onRepair} exercise={exercise} />;
	}
}

/** A refused retry/repair, shown without replacing the widget. */
function ActionNotice({ error }: { error?: string }) {
	if (!error) return null;
	return (
		<div className="mt-1 flex min-w-0 flex-wrap items-center gap-2 text-xs text-error" role="status" data-testid="widget-action-error">
			<span className="shrink-0 font-medium">Couldn’t rebuild this visualization</span>
			<span className="min-w-0 flex-1 truncate font-mono" title={error}>{error}</span>
		</div>
	);
}

function BuildingCard({ title }: { title?: string }) {
	return (
		<div className="my-4 rounded-xl border bg-card p-4 text-card-foreground" data-testid="widget-building" aria-busy="true">
			<div className="flex min-w-0 items-center gap-2 text-xs font-medium text-muted-foreground">
				<BrailleSpinner label="Building visualization" />
				{title && <span className="truncate text-foreground">{title}</span>}
			</div>
			<div className="mt-1 text-sm text-muted-foreground">Building visualization…</div>
		</div>
	);
}

function FailedCard({ state, actionError, onRetry, showSpec, onToggleSpec }: {
	state: CardState<"failed">;
	actionError?: string;
	onRetry?: () => void;
	showSpec: boolean;
	onToggleSpec: () => void;
}) {
	return (
		<div className="my-4 rounded-xl border bg-card p-4 text-card-foreground" data-testid="widget-failed">
			<div className="flex min-w-0 items-center gap-2 text-xs font-medium text-muted-foreground">
				<span className="shrink-0">Visualization failed</span>
				{state.title && <span className="truncate text-foreground">{state.title}</span>}
			</div>
			<p className="mt-1 text-sm break-words text-error" data-testid="widget-error">{state.error}</p>
			{state.invalidSpec && (
				<p className="mt-1 text-sm text-muted-foreground" data-testid="widget-invalid-spec">This visualization can’t be rebuilt.</p>
			)}
			<ActionNotice error={actionError} />
			<div className="mt-3 flex flex-wrap items-center gap-2">
				{onRetry && (
					<button type="button" className="lh-pill flex items-center gap-1.5 border text-xs [--pill:1.5rem] hover:bg-accent" data-icon="start" data-testid="widget-retry" onClick={(e) => { blurAfterPointerClick(e); onRetry(); }}>
						<RotateCcwIcon aria-hidden="true" />
						Retry
					</button>
				)}
				<button type="button" className="lh-pill border text-xs text-muted-foreground [--pill:1.5rem] hover:bg-accent hover:text-foreground" aria-expanded={showSpec} data-testid="widget-spec-toggle" onClick={onToggleSpec}>
					{showSpec ? "Hide spec" : "Show spec"}
				</button>
			</div>
			{showSpec && (
				<pre className="mt-3 max-h-80 overflow-auto rounded-lg bg-background p-3 font-mono text-xs whitespace-pre-wrap break-words" data-testid="widget-spec">{state.specText}</pre>
			)}
		</div>
	);
}

function ReadyCard({ state, themeCss, actionError, onRepair, exercise }: {
	state: CardState<"ready">;
	themeCss: string;
	actionError?: string;
	onRepair?: (error: string) => void;
	exercise?: WidgetExercise;
}) {
	const [fullScreen, setFullScreen] = useState(false);
	const [runtimeError, setRuntimeError] = useState<string | null>(null);
	return (
		<div className="group/widget relative my-4 min-w-0" data-testid="widget">
			{state.verifying && (
				<div className="pr-8 text-xs text-muted-foreground" role="status">Checking visualization…</div>
			)}
			{!exercise && <button type="button" aria-label="Open visualization full-screen" title="Full screen" data-testid="widget-fullscreen" className={`${iconButton} absolute top-0 right-0 z-10 opacity-0 transition-opacity group-hover/widget:opacity-100 focus-visible:opacity-100`} onClick={(e) => { blurAfterPointerClick(e); setFullScreen(true); }}>
				<MaximizeIcon className="size-3.5" />
			</button>}
			<ActionNotice error={actionError} />
			{runtimeError && (
				<div className="mt-1 flex min-w-0 flex-wrap items-center gap-2 text-xs text-error" data-testid="widget-runtime-error">
					<span className="shrink-0 font-medium">This visualization hit an error</span>
					<span className="min-w-0 flex-1 truncate font-mono" title={runtimeError}>{runtimeError}</span>
					{onRepair && (
						<button type="button" className="lh-pill border border-error/40 font-medium [--pill:1.5rem] hover:bg-error/15" data-icon="start" data-testid="widget-fix" onClick={(e) => { blurAfterPointerClick(e); onRepair(runtimeError); }}>
							<WrenchIcon aria-hidden="true" />
							Fix it
						</button>
					)}
				</div>
			)}
			<WidgetFrame title={state.title} html={state.html} themeCss={themeCss} onError={setRuntimeError} exercise={exercise} />
			<HostDialog
				open={fullScreen}
				onClose={() => { setFullScreen(false); return "closed"; }}
				aria-label={state.title}
				backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center lh-scrim" }}
				frame={<div className="flex h-[90vh] supports-[height:1dvh]:h-[90dvh] w-[calc(100vw-2rem)] max-w-6xl flex-col rounded-xl border lh-surface-raised p-4 shadow-lg" onClick={(e) => e.stopPropagation()} />}
			>
				<div className="mb-2 flex items-center justify-between gap-2">
					<span className="truncate text-xs font-medium text-muted-foreground">{state.title}</span>
					{state.verifying && <span className="text-xs text-muted-foreground" role="status">Checking visualization…</span>}
					<button type="button" aria-label="Close full-screen visualization" title="Close" data-testid="widget-fullscreen-close" className={iconButton} onClick={() => setFullScreen(false)}>
						<XIcon aria-hidden="true" className="size-3.5" />
					</button>
				</div>
				<WidgetFrame title={state.title} html={state.html} themeCss={themeCss} fill />
			</HostDialog>
		</div>
	);
}
