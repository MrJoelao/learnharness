import { useEffect, useRef, useState } from "react";
import { MenuShell } from "@/components/menu-shell";
import type { KeyboardEventHandler, RefObject } from "react";
import Link from "next/link";
import { PlusIcon, PanelLeftCloseIcon, SearchIcon, XIcon } from "lucide-react";
import { LhMark } from "@/components/lh-mark";
import { Hint } from "@/components/ui/hint";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { bindingForAction, formatBinding } from "@/src/core";

type KindFilter = "all" | "teach" | "practice";

const KIND_FILTERS: { value: KindFilter; label: string }[] = [
	{ value: "all", label: "All" },
	{ value: "teach", label: "Teach" },
	{ value: "practice", label: "Practice" },
];

const SECTION_LABEL = "lh-section-label text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/80";

/** Top bar: LearnHarness mark (leads home) + close toggle */
export function SidebarTopBar({ onClose }: { onClose: () => void }) {
	return (
		<div className="lh-drag lh-lights-gutter flex h-11 items-center justify-between px-3">
			<Hint label="Home" action="jump-graph" side="right">
				<Link
					href="/"
					data-testid="sidebar-brand-home"
					aria-label="LearnHarness home"
					className="lh-no-drag flex size-8 items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50"
				>
					<LhMark className="size-5" />
				</Link>
			</Hint>
			<Hint label="Close sidebar" action="toggle-sidebar">
				<Button variant="ghost" size="icon" aria-label="Close sidebar" onClick={onClose} className="lh-no-drag size-8">
					<PanelLeftCloseIcon className="size-4" />
				</Button>
			</Hint>
		</div>
	);
}

export function ArchiveHeader({ count }: { count: number }) {
	return (
		<div className="px-2 pt-1.5 pb-1 flex flex-col gap-1.5">
			<div className="flex items-center justify-between px-1">
				<span className={SECTION_LABEL}>Archive</span>
				<span className="text-[10px] text-muted-foreground/60 tabular-nums">({count})</span>
			</div>
		</div>
	);
}

function SearchField({
	searchRef,
	query,
	onQueryChange,
	onClear,
	onKeyDown,
}: {
	searchRef: RefObject<HTMLInputElement | null>;
	query: string;
	onQueryChange: (q: string) => void;
	onClear: () => void;
	onKeyDown: KeyboardEventHandler<HTMLInputElement>;
}) {
	return (
		<div className="relative w-full">
			<Input
				ref={searchRef}
				data-testid="session-search"
				value={query}
				onChange={(e) => onQueryChange(e.target.value)}
				onKeyDown={onKeyDown}
				placeholder="Search titles…"
				data-glass="field"
				aria-label="Search titles"
				className="h-7 w-full rounded-md border-border bg-background pl-7 pr-14 text-xs placeholder:text-muted-foreground/60 focus-visible:ring-1 focus-visible:ring-ring"
			/>
			<SearchIcon className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/70" />
			{query ? (
				<button
					type="button"
					onClick={onClear}
					className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground/60 hover:text-foreground cursor-pointer"
					aria-label="Clear search"
				>
					<XIcon className="size-3" />
				</button>
			) : (
				<kbd className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 rounded border border-border bg-muted/40 px-1 py-0.5 text-[9px] font-mono text-muted-foreground/70 select-none">
					{formatBinding(bindingForAction("sessions-search"))}
				</kbd>
			)}
		</div>
	);
}

/** Compact Filters: All / Teach / Practice */
function KindFilterBar({ kindFilter, setFilter }: { kindFilter: KindFilter; setFilter: (f: KindFilter) => void }) {
	return (
		<div
			className="flex h-7 items-center gap-0.5 rounded-full border border-border lh-surface-floating p-0.5 shadow-xs"
			data-testid="session-kind-filter"
			role="radiogroup"
			aria-label="Filter sessions by kind"
		>
			{KIND_FILTERS.map(({ value, label }) => (
				<button
					key={value}
					type="button"
					role="radio"
					data-glass="segment"
					aria-checked={kindFilter === value}
					data-testid={`kind-filter-${value}`}
					onClick={() => setFilter(value)}
					className={cn(
						"lh-pill flex-1 [--bw:0px] [--pill:1.375rem] text-xs font-medium transition-[color,background-color,box-shadow,scale] duration-(--lh-duration) ease-out active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100 cursor-pointer flex items-center justify-center focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
						kindFilter === value
							? "bg-accent text-foreground font-semibold shadow-xs"
							: "text-muted-foreground hover:text-foreground hover:bg-muted/30",
					)}
				>
					{label}
				</button>
			))}
		</div>
	);
}

export function ItemsHeader({
	onNewFolder,
	onNewCourse,
	searchRef,
	query,
	setQuery,
	resetKbdIndex,
	onSearchKeyDown,
	kindFilter,
	setFilter,
}: {
	onNewFolder: () => void;
	onNewCourse: () => void;
	searchRef: RefObject<HTMLInputElement | null>;
	query: string;
	setQuery: (q: string) => void;
	resetKbdIndex: () => void;
	onSearchKeyDown: KeyboardEventHandler<HTMLInputElement>;
	kindFilter: KindFilter;
	setFilter: (f: KindFilter) => void;
}) {
	const createAnchor = useRef<HTMLButtonElement>(null);
	const [createOpen, setCreateOpen] = useState(false);
	useEffect(() => {
		if (!createOpen) return;
		const dismiss = (event: PointerEvent) => {
			const target = event.target;
			if (target instanceof Element && !createAnchor.current?.contains(target)
				&& !target.closest('[data-testid="sidebar-create-options"]')) setCreateOpen(false);
		};
		document.addEventListener("pointerdown", dismiss);
		return () => document.removeEventListener("pointerdown", dismiss);
	}, [createOpen]);
	return (
		<div className="px-2 pt-1.5 pb-1 flex flex-col gap-1.5">
			<div className="flex items-center justify-between px-1">
				<span className={SECTION_LABEL}>Items</span>
				<Hint label="Create" side="bottom">
					<button
						type="button"
						ref={createAnchor}
						data-testid="sidebar-create"
						aria-label="Create"
						aria-haspopup="menu"
						aria-expanded={createOpen}
						onClick={() => setCreateOpen(!createOpen)}
						className="flex size-5 items-center justify-center rounded text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
					>
						<PlusIcon className="size-3.5" />
					</button>
				</Hint>
				{createOpen && (
					<MenuShell testid="sidebar-create-options" anchorRef={createAnchor} preferredSide="down" menuLabel="Create"
						onClose={() => { setCreateOpen(false); createAnchor.current?.focus(); return "closed"; }}
						menuClass="flex w-36 flex-col gap-0.5 rounded-xl border lh-surface-raised p-2 text-xs">
						{([["New folder", onNewFolder], ["New course", onNewCourse]] as const).map(([label, create]) => (
							<button key={label} type="button" role="menuitem" className="rounded-md px-2.5 py-1.5 text-left hover:bg-accent cursor-pointer"
								onClick={() => { setCreateOpen(false); createAnchor.current?.focus(); create(); }}>
								{label}
							</button>
						))}
					</MenuShell>
				)}
			</div>
			<SearchField
				searchRef={searchRef}
				query={query}
				onQueryChange={(q) => {
					setQuery(q);
					resetKbdIndex();
				}}
				onClear={() => {
					setQuery("");
					resetKbdIndex();
					searchRef.current?.focus();
				}}
				onKeyDown={onSearchKeyDown}
			/>
			<KindFilterBar kindFilter={kindFilter} setFilter={setFilter} />
		</div>
	);
}
