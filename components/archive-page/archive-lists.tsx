import type { ChatFolder } from "@/src/core";
import { sectionHeading } from "./labels";
import { ChatRow, FolderRow } from "./rows";
import type { ArchiveItem, ArchiveRowEnv } from "./types";

/** Flat entity rows for all archived folders, then every archived item (including those inside folders). */
export function AllArchivedList({
	folders,
	chats,
	env,
}: {
	folders: ChatFolder[];
	chats: ArchiveItem[];
	env: ArchiveRowEnv;
}) {
	return (
		<div className="space-y-4">
			{folders.length > 0 && (
				<div data-testid="archive-folders-section" className="space-y-1.5">
					{folders.map((f) => <FolderRow key={f.id} folder={f} env={env} />)}
				</div>
			)}

			{chats.length > 0 && (
				<div data-testid="archive-sessions-section" className="space-y-2 pt-2">
					{folders.length > 0 && (
						<div className="flex items-center gap-2 px-1 pb-1">
							<span className="text-xs font-medium text-muted-foreground">
								{sectionHeading(chats, true)}
							</span>
							<span className="text-xs text-muted-foreground/60 tabular-nums">
								({chats.length})
							</span>
						</div>
					)}
					<div data-testid="archive-unorganized-section" className="space-y-1.5">
						{chats.map((c) => <ChatRow key={c.id} chat={c} env={env} />)}
					</div>
				</div>
			)}
		</div>
	);
}

export function UnorganizedList({ chats, env }: { chats: ArchiveItem[]; env: ArchiveRowEnv }) {
	return (
		<div className="space-y-4">
			{chats.length > 0 ? (
				<div data-testid="archive-unorganized-list" className="space-y-1.5">
					{chats.map((c) => <ChatRow key={c.id} chat={c} env={env} />)}
				</div>
			) : (
				<div
					data-testid="archive-unorganized-empty"
					className="py-12 text-center text-xs text-muted-foreground select-none"
				>
					No unorganized archived items.
				</div>
			)}
		</div>
	);
}
