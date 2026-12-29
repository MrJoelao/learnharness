import { ChevronDownIcon, ChevronUpIcon, SearchIcon } from "lucide-react";
import type { RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export type TextMatch = { start: number; end: number };

export function findMatches(text: string, query: string): TextMatch[] {
	const term = query.trim();
	if (!term) return [];
	const pattern = term.split(/\s+/u).map((part) => RegExp.escape(part)).join("\\s+");
	return Array.from(text.matchAll(new RegExp(pattern, "giu")), (match) => ({
		start: match.index,
		end: match.index + match[0].length,
	}));
}

export function highlightDocumentMatch(ranges: Range[]) {
	if (!CSS.highlights || typeof Highlight === "undefined") return;
	const name = "lh-document-match";
	if (!document.getElementById(name)) {
		const style = document.createElement("style");
		style.id = name;
		style.textContent = "::highlight(lh-document-match) { background-color: color-mix(in srgb, Highlight 55%, transparent); }";
		document.head.appendChild(style);
	}
	const highlight = new Highlight(...ranges);
	CSS.highlights.set(name, highlight);
	return () => { if (CSS.highlights.get(name) === highlight) CSS.highlights.delete(name); };
}

export function DocumentSearch({ input, query, onQuery, current, total, status, onMove }: {
	input: RefObject<HTMLInputElement | null>;
	query: string;
	onQuery: (query: string) => void;
	current: number;
	total: number;
	status?: string;
	onMove: (direction: number) => void;
}) {
	return (
		<div className="flex min-w-0 items-center gap-1">
			<div className="relative min-w-0">
				<SearchIcon aria-hidden className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
				<Input
					ref={input}
					type="search"
					aria-label="Find in document"
					placeholder="Find in document"
					className="lh-field h-8 w-40 pl-7 text-xs md:text-xs"
					value={query}
					onChange={(event) => onQuery(event.target.value)}
					onKeyDown={(event) => {
						if (event.key !== "Enter") return;
						event.preventDefault();
						onMove(event.shiftKey ? -1 : 1);
					}}
				/>
			</div>
			{query.trim() && <>
				<output className="px-1 text-xs tabular-nums text-muted-foreground">
					{status ?? (total ? `${current + 1} / ${total}` : "0 matches")}
				</output>
				<Button type="button" variant="ghost" size="icon-xs" aria-label="Previous match" title="Previous match" disabled={!total} onClick={() => onMove(-1)}>
					<ChevronUpIcon />
				</Button>
				<Button type="button" variant="ghost" size="icon-xs" aria-label="Next match" title="Next match" disabled={!total} onClick={() => onMove(1)}>
					<ChevronDownIcon />
				</Button>
			</>}
		</div>
	);
}
