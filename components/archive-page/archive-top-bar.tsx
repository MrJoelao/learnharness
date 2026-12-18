import type { ReactNode } from "react";
import Link from "next/link";
import { ChevronRightIcon } from "lucide-react";
import { TopBar } from "@/components/top-bar";
import type { ChatFolder } from "@/src/core";
import { itemsLabel } from "./labels";
import type { Destination } from "./types";

const crumbLink = "font-title text-2xl tracking-tight text-muted-foreground hover:text-foreground transition-colors";
const Chevron = () => <ChevronRightIcon className="size-4 text-muted-foreground/60 shrink-0" />;

function Breadcrumbs({ children }: { children: ReactNode }) {
	return (
		<nav aria-label="Breadcrumb" data-testid="archive-breadcrumbs" className="flex items-center gap-2 text-sm min-w-0">
			<Link href="/archive" className={`${crumbLink} shrink-0`}>
				Archive
			</Link>
			{children}
		</nav>
	);
}

function CurrentCrumb({ children, className }: { children: ReactNode; className: string }) {
	return (
		<>
			<Chevron />
			<span className={`font-title text-2xl tracking-tight text-foreground ${className}`}>{children}</span>
		</>
	);
}

function ItemCount({ count, className }: { count: number; className: string }) {
	return (
		<span aria-label={itemsLabel(count)} className={className}>
			({itemsLabel(count)})
		</span>
	);
}

export function ArchiveTopBar({
	destination,
	loading,
	itemCount,
	selectedFolder,
	ancestorFolders,
}: {
	destination: Destination;
	loading: boolean;
	/** Total archived items on "all", items in scope on "unorganized". */
	itemCount: number;
	selectedFolder: ChatFolder | null;
	ancestorFolders: ChatFolder[];
}) {
	return (
		<TopBar>
			{destination === "all" ? (
				<div className="flex items-center gap-2 min-w-0">
					<h1 className="font-title text-3xl tracking-tight text-foreground">Archive</h1>
					{!loading && (
						<ItemCount count={itemCount} className="text-xs font-mono text-muted-foreground/80 tabular-nums" />
					)}
				</div>
			) : destination === "unorganized" ? (
				<Breadcrumbs>
					<CurrentCrumb className="truncate">Unorganized</CurrentCrumb>
					{!loading && (
						<ItemCount count={itemCount} className="text-xs font-mono text-muted-foreground/80 tabular-nums ml-1 shrink-0" />
					)}
				</Breadcrumbs>
			) : selectedFolder ? (
				<Breadcrumbs>
					{ancestorFolders.map((anc) => (
						<span key={anc.id} className="flex items-center gap-2 shrink-0">
							<Chevron />
							<Link href={`/archive?folder=${anc.id}`} className={`${crumbLink} truncate max-w-[180px]`}>
								{anc.name}
							</Link>
						</span>
					))}
					<CurrentCrumb className="truncate max-w-[220px]">{selectedFolder.name}</CurrentCrumb>
				</Breadcrumbs>
			) : (
				<Breadcrumbs>
					<CurrentCrumb className="truncate">Folder Not Found</CurrentCrumb>
				</Breadcrumbs>
			)}
		</TopBar>
	);
}
