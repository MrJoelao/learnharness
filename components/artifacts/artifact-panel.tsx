"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MessageSquareIcon, XIcon } from "lucide-react";
import type { LhViewMessage, PluginSurfaceTarget } from "@/src/core";
import { findSurfaceBoundary } from "@/components/plugin-surface-targets";
import { ArtifactPanelContext } from "@/components/artifacts/artifact-panel-context";
import { resolveArtifact, revealArtifactMessage, type ArtifactRef, type ArtifactView } from "@/components/artifacts/artifact-ref";
import { DemoOutputCard } from "@/components/artifacts/demo-card";
import { VisualOutputCard } from "@/components/artifacts/visual-card";

export const ARTIFACT_PANEL = "artifact";

/** Opens figures and demos as a single "Artifact" tab of the right panel;
 *  opening another artifact replaces it. Content is resolved from the live
 *  transcript on every render, so a rewind turns it stale. */
export function ArtifactPanelProvider({ messages, surfaceTarget, children }: {
	messages: readonly LhViewMessage[]; surfaceTarget: PluginSurfaceTarget | undefined; children: ReactNode;
}) {
	const [ref, setRef] = useState<ArtifactRef | null>(null);
	const [root, setRoot] = useState<HTMLElement | null>(null);
	const current = useRef(ref); current.current = ref;
	const toolCallId = ref?.toolCallId, title = ref?.title;
	const close = useCallback(() => setRef(null), []);
	const open = useCallback((next: ArtifactRef) => {
		if (current.current?.toolCallId === next.toolCallId) findSurfaceBoundary(surfaceTarget)?.rightPanel?.select(ARTIFACT_PANEL);
		else setRef(next);
	}, [surfaceTarget]);
	const context = useMemo(() => ({ open }), [open]);
	useLayoutEffect(() => {
		const panel = findSurfaceBoundary(surfaceTarget)?.rightPanel;
		const slot = panel?.region.querySelector<HTMLElement>("[data-right-panel-mounts]");
		if (!panel || !slot || toolCallId === undefined) return;
		const element = slot.ownerDocument.createElement("div");
		element.className = "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden";
		slot.append(element);
		const active = element.ownerDocument.activeElement;
		panel.add({ id: ARTIFACT_PANEL, title: title ?? "Artifact", root: element, opener: active instanceof HTMLElement ? active : null, close });
		setRoot(element);
		return () => { panel.remove(ARTIFACT_PANEL); element.remove(); setRoot(null); };
	}, [surfaceTarget, toolCallId, title, close]);
	const view = ref ? resolveArtifact(messages, ref) : null;
	return (
		<ArtifactPanelContext.Provider value={context}>
			{children}
			{root && ref && view && createPortal(<ArtifactPanelBody view={view} onClose={close} title={ref.title} />, root)}
		</ArtifactPanelContext.Provider>
	);
}

export function ArtifactPanelBody({ view, title, onClose }: { view: ArtifactView; title: string; onClose: () => void }) {
	return (
		<section aria-label={title} className="flex min-h-0 flex-1 flex-col" data-testid="artifact-panel">
			<header className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2">
				<h2 className="min-w-0 truncate text-sm font-medium">{title}</h2>
				<div className="flex shrink-0 items-center gap-1.5">
					{view.status === "ready" && (
						<button
							type="button"
							onClick={() => revealArtifactMessage(document, view.messageId)}
							data-testid="artifact-show-in-conversation"
							data-icon="start"
							className="lh-pill flex items-center gap-1.5 border text-xs font-medium text-muted-foreground transition-colors [--pill:1.5rem] hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
						>
							<MessageSquareIcon aria-hidden="true" />
							Show in conversation
						</button>
					)}
					<button type="button" aria-label="Close artifact" title="Close" onClick={onClose} data-testid="artifact-close"
						className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
						<XIcon className="size-3.5" />
					</button>
				</div>
			</header>
			<div className="min-h-0 flex-1 overflow-auto p-3">
				{view.status === "loading" && <p role="status" className="text-sm text-muted-foreground" data-testid="artifact-loading">This artifact is still being built.</p>}
				{view.status === "stale" && <p role="status" className="text-sm text-muted-foreground" data-testid="artifact-stale">This artifact is no longer in the conversation.</p>}
				{view.status === "ready" && (view.kind === "demo"
					? <DemoOutputCard output={view.output} messageId={view.messageId} initialInverted={view.inverted} inPanel />
					: <VisualOutputCard output={view.output} messageId={view.messageId} initialInverted={view.inverted} inPanel />)}
			</div>
		</section>
	);
}
