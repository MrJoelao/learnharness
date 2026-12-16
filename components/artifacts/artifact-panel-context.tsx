"use client";

import { createContext, useContext } from "react";
import { PanelRightOpenIcon } from "lucide-react";
import type { ArtifactRef } from "@/components/artifacts/artifact-ref";

/** Provided by the chat page; null where no right panel exists (previews). */
export const ArtifactPanelContext = createContext<{ open: (ref: ArtifactRef) => void } | null>(null);

/** The cards' "Open in panel" pill. Hidden without a chat page, without the
 *  creating tool call, or inside the panel itself. */
export function OpenInPanelButton({ artifact, inPanel }: { artifact: ArtifactRef | undefined; inPanel: boolean }) {
	const panel = useContext(ArtifactPanelContext);
	if (!panel || !artifact || inPanel) return null;
	return (
		<button
			type="button"
			onClick={() => panel.open(artifact)}
			data-testid="artifact-open-panel"
			data-icon="start"
			className="lh-pill flex items-center gap-1.5 border text-xs font-medium text-muted-foreground transition-colors [--pill:1.5rem] hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
		>
			<PanelRightOpenIcon aria-hidden="true" />
			Open in panel
		</button>
	);
}
