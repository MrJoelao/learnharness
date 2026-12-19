import { ArchiveIcon, SearchIcon } from "lucide-react";
import type { KindFilter } from "./types";

export function ArchiveLoading() {
	return (
		<div className="py-12 text-center text-xs text-muted-foreground">
			Loading archive…
		</div>
	);
}

/** 0 total archived items: open centered layout, no dashed card, no Go to Sessions button. */
export function ArchiveEmpty() {
	return (
		<div
			data-testid="archive-empty-state"
			className="flex flex-1 flex-col items-center justify-center text-center"
		>
			<div className="flex size-12 items-center justify-center rounded-full bg-muted/40 text-muted-foreground mb-4">
				<ArchiveIcon className="size-6" />
			</div>
			<h2 className="text-base font-semibold text-foreground">Archive is empty</h2>
			<p className="mt-1.5 max-w-md text-sm text-muted-foreground leading-relaxed">
				Items and folders you archive will appear here. Viewing archived items is always read-only, and you can restore them at any time.
			</p>
		</div>
	);
}

function NoResults({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<div
			data-testid="archive-no-results"
			className="flex flex-col items-center justify-center rounded-2xl border border-border bg-muted/10 p-10 text-center"
		>
			<div className="flex size-10 items-center justify-center rounded-full bg-muted/30 text-muted-foreground mb-3">
				<SearchIcon className="size-5" />
			</div>
			<h2 className="text-sm font-semibold text-foreground">{title}</h2>
			{children}
		</div>
	);
}

export function SearchNoResults({
	query,
	kindFilter,
	onClearSearch,
	onClearAll,
}: {
	query: string;
	kindFilter: KindFilter;
	onClearSearch: () => void;
	onClearAll: () => void;
}) {
	return (
		<NoResults title="No archived items match search">
			<p className="mt-1 text-xs text-muted-foreground">
				No archived items matched &ldquo;{query.trim()}&rdquo;.
			</p>
			<div className="mt-4 flex items-center gap-2">
				<button
					type="button"
					data-testid="archive-clear-search"
					onClick={onClearSearch}
					className="rounded-md border border-border bg-card px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-accent cursor-pointer"
				>
					Clear search
				</button>
				{kindFilter !== "all" && (
					<button
						type="button"
						data-testid="archive-clear-filters"
						onClick={onClearAll}
						className="rounded-md border border-border bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
					>
						Clear all
					</button>
				)}
			</div>
		</NoResults>
	);
}

export function FilterNoResults({ onClear }: { onClear: () => void }) {
	return (
		<NoResults title="No archived items match filter">
			<p className="mt-1 text-xs text-muted-foreground">
				No archived items found with the selected filter criteria.
			</p>
			<button
				type="button"
				data-testid="archive-clear-filters"
				onClick={onClear}
				className="mt-4 rounded-md border border-border bg-card px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-accent cursor-pointer"
			>
				Clear filters
			</button>
		</NoResults>
	);
}
