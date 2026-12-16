import Link from "next/link";
import { GitBranchIcon } from "lucide-react";
import type { BranchOrigin } from "@/src/core";

const forkSendKey = (id: string) => `lh.forkSend.${id}`;

/** Same-tab handover of an edited message to the session forked for it. */
export function stashForkSend(id: string, text: string): void {
	try { globalThis.sessionStorage.setItem(forkSendKey(id), text); } catch { /* The fork still opens; the learner resends. */ }
}

/** The edited text waiting to be sent in this session, once. */
export function takeForkSend(id: string): string | null {
	try {
		const text = globalThis.sessionStorage.getItem(forkSendKey(id));
		if (text !== null) globalThis.sessionStorage.removeItem(forkSendKey(id));
		return text;
	} catch {
		return null;
	}
}

/** The top of a forked session: where it came from and the turn it was cut
 * at. The way back is offered only while the source can still be opened. */
export function BranchMarker({ origin, sourceAvailable }: { origin: BranchOrigin; sourceAvailable: boolean }) {
	return (
		<section role="note" aria-label="Branched conversation" data-testid="branch-marker"
			className="lh-surface-subtle flex items-start gap-2 rounded-lg border border-border px-3 py-2 font-ui text-xs text-muted-foreground">
			<GitBranchIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
			<div className="min-w-0 flex-1">
				<p>Branched from <span className="font-medium text-foreground">{origin.title}</span></p>
				{origin.preview && <p className="truncate" data-testid="branch-marker-preview">“{origin.preview}”</p>}
			</div>
			{sourceAvailable && (
				<Link href={`/chat/${encodeURIComponent(origin.chatId)}`} data-testid="branch-marker-back"
					className="shrink-0 text-foreground underline underline-offset-2 hover:no-underline">
					Back to original
				</Link>
			)}
		</section>
	);
}
