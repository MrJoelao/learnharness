import { ArchiveIcon } from "lucide-react";

export function ArchivedBanner({ restoring, onRestore }: { restoring: boolean; onRestore: () => void }) {
	return (
		<div data-testid="archived-chat-banner" className="flex items-center justify-between border-b border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
			<span className="flex items-center gap-2"><ArchiveIcon className="size-4" />This session is archived and read-only.</span>
			<button type="button" data-testid="restore-chat-banner-button" disabled={restoring} onClick={onRestore} className="rounded-md px-2.5 py-1 text-foreground hover:bg-accent disabled:opacity-50">
				{restoring ? "Restoring…" : "Restore"}
			</button>
		</div>
	);
}
