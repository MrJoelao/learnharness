import type { RefObject } from "react";
import { SearchIcon, XIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { KindFilter } from "./types";

const KIND_LABELS: Record<KindFilter, string> = { all: "All", teach: "Teaching", practice: "Practice" };

export function ArchiveToolbar({
	searchInputRef,
	searchQuery,
	placeholder,
	kindFilter,
	onSearchChange,
	onClearSearch,
	onKindChange,
}: {
	searchInputRef: RefObject<HTMLInputElement | null>;
	searchQuery: string;
	placeholder: string;
	kindFilter: KindFilter;
	onSearchChange: (query: string) => void;
	onClearSearch: () => void;
	onKindChange: (kind: KindFilter) => void;
}) {
	return (
		<div className="mb-6 flex flex-col gap-3 rounded-xl border border-border bg-card p-3 shadow-xs">
			<div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
				{/* Archived Search Bar */}
				<div className="relative flex-1">
					<Input
						ref={searchInputRef}
						data-testid="archive-search"
						value={searchQuery}
						onChange={(e) => onSearchChange(e.target.value)}
						placeholder={placeholder}
						aria-label="Search archived items"
						className="h-8 w-full rounded-md border-border bg-background pl-8 pr-8 text-xs placeholder:text-muted-foreground/60"
					/>
					<SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/70" />
					{searchQuery && (
						<button
							type="button"
							onClick={onClearSearch}
							className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground/60 hover:text-foreground cursor-pointer"
							aria-label="Clear search"
						>
							<XIcon className="size-3.5" />
						</button>
					)}
				</div>

				{/* Type Filter Buttons */}
				<div
					data-testid="archive-kind-filter"
					role="radiogroup"
					aria-label="Filter archived items by kind"
					className="flex h-7 items-center gap-0.5 rounded-full border border-border lh-surface-floating p-0.5 shadow-xs"
				>
					{(["all", "teach", "practice"] as const).map((k) => (
						<button
							key={k}
							type="button"
							role="radio"
							aria-checked={kindFilter === k}
							data-testid={`kind-filter-${k}`}
							onClick={() => onKindChange(k)}
							className={cn(
								"lh-pill [--bw:0px] [--pill:1.375rem] text-xs font-medium transition-colors cursor-pointer flex items-center justify-center focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
								kindFilter === k
									? "bg-accent text-foreground font-semibold shadow-xs"
									: "text-muted-foreground hover:text-foreground hover:bg-muted/30",
							)}
						>
							{KIND_LABELS[k]}
						</button>
					))}
				</div>
			</div>
		</div>
	);
}
