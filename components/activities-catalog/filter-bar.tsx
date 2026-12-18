import { cn } from "@/lib/utils";
import { formatBinding, type PluginModeMetadata } from "@/src/core";
import { CheckIcon, ChevronDownIcon, GaugeIcon, SearchIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { PLUGINS_FILTER, categoryLabel } from "./catalog-model";
import { DifficultyDots } from "./mode-visuals";

type Setter<T> = (value: T | ((prev: T) => T)) => void;

const OPTION_BASE_CLASS = "flex w-full items-center justify-between gap-2 rounded-(--lh-radius-xl-in6) px-2.5 py-1.5 text-xs text-left cursor-pointer transition-colors";

function FilterTrigger({
	active,
	open,
	onToggle,
	icon,
	children,
}: {
	active: boolean;
	open: boolean;
	onToggle: () => void;
	icon: React.ReactNode;
	children: React.ReactNode;
}) {
	return (
		<button
			type="button"
			onClick={onToggle}
			aria-expanded={open}
			data-icon="both"
			className={cn(
				"lh-pill flex cursor-pointer items-center gap-1.5 font-ui text-xs transition-colors shadow-2xs select-none",
				active
					? "border border-border bg-card text-foreground hover:bg-accent"
					: "border border-dashed border-border lh-surface-subtle text-muted-foreground hover:bg-card hover:text-foreground"
			)}
		>
			{icon}
			{children}
			<ChevronDownIcon className={cn("opacity-60 transition-transform duration-(--lh-duration)", open && "rotate-180")} />
		</button>
	);
}

function ClearFilterButton({ label, title, onClick }: { label: string; title: string; onClick: () => void }) {
	return (
		<button
			type="button"
			onClick={onClick}
			aria-label={label}
			className="flex cursor-pointer items-center justify-center size-5 rounded-full bg-muted/60 hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
			title={title}
		>
			<XIcon className="size-3" />
		</button>
	);
}

function FilterPopover({ open, sizeClassName, children }: { open: boolean; sizeClassName: string; children: React.ReactNode }) {
	return (
		<div
			className={cn(
				"absolute bottom-full mb-2 left-0 z-30 rounded-xl border border-border lh-surface-raised p-1.5",
				sizeClassName,
				open ? "activities-popover-enter" : "hidden"
			)}
		>
			{children}
		</div>
	);
}

function FilterOption({
	selected,
	onSelect,
	testId,
	extraClassName,
	title,
	children,
}: {
	selected: boolean;
	onSelect: () => void;
	testId: string;
	extraClassName?: string;
	title?: string;
	children: React.ReactNode;
}) {
	return (
		<button
			type="button"
			onClick={onSelect}
			aria-pressed={selected}
			data-testid={testId}
			className={cn(
				OPTION_BASE_CLASS,
				extraClassName,
				selected
					? "bg-accent text-foreground font-medium"
					: "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
			)}
			title={title}
		>
			{children}
		</button>
	);
}

const COUNT_CLASS = "text-xs font-mono text-muted-foreground/70 tabular-nums";

function TopicOption({
	selected,
	label,
	count,
	onSelect,
	testId,
	title,
}: {
	selected: boolean;
	label: string;
	count: number;
	onSelect: () => void;
	testId: string;
	title?: string;
}) {
	return (
		<FilterOption selected={selected} onSelect={onSelect} testId={testId} title={title}>
			<div className="flex items-center gap-2 min-w-0 flex-1">
				{selected && <CheckIcon className="size-3 text-primary shrink-0" />}
				<span className="truncate">{label}</span>
			</div>
			<span className={cn(COUNT_CLASS, "shrink-0")}>
				({count})
			</span>
		</FilterOption>
	);
}

export function TopicFilter({
	menuRef,
	open,
	setOpen,
	onToggle,
	selected,
	onSelect,
	categories,
	modes,
	pluginCardCount,
	topicCount,
}: {
	menuRef: React.RefObject<HTMLDivElement | null>;
	open: boolean;
	setOpen: Setter<boolean>;
	onToggle: () => void;
	selected: string;
	onSelect: (category: string) => void;
	categories: readonly string[];
	modes: readonly PluginModeMetadata[];
	pluginCardCount: number;
	topicCount: number;
}) {
	const choose = (category: string) => {
		onSelect(category);
		setOpen(false);
	};
	return (
		<div ref={menuRef} data-testid="activities-category-filters" className="relative flex items-center gap-1.5">
			<FilterTrigger
				active={selected !== "all"}
				open={open}
				onToggle={onToggle}
				icon={<SlidersHorizontalIcon aria-hidden="true" className="text-muted-foreground" />}
			>
				<span>Topic</span>
				{selected === "all" ? (
					<span className="text-xs opacity-60">({topicCount})</span>
				) : (
					<span className="font-semibold text-foreground truncate max-w-[120px]">{categoryLabel(selected)}</span>
				)}
			</FilterTrigger>

			{selected !== "all" && (
				<ClearFilterButton label="Clear topic filter" title="Clear topic" onClick={() => onSelect("all")} />
			)}

			<FilterPopover open={open} sizeClassName="min-w-[220px] max-w-[300px] w-max">
				<div className="px-2.5 py-1 text-[11px] font-medium text-muted-foreground/70 flex items-center justify-between border-b border-border mb-1">
					<span>Topics</span>
					<span className="tabular-nums font-mono">{topicCount}</span>
				</div>
				<div className="max-h-56 overflow-y-auto overscroll-contain space-y-0.5 pr-0.5">
					<FilterOption selected={selected === "all"} onSelect={() => choose("all")} testId="filter-category-all">
						<span>All topics</span>
						<span className={COUNT_CLASS}>({modes.length + pluginCardCount})</span>
					</FilterOption>

					{categories.map(cat => (
						<TopicOption
							key={cat}
							selected={selected === cat}
							label={cat}
							count={modes.filter(m => m.category === cat).length}
							onSelect={() => choose(selected === cat ? "all" : cat)}
							testId={`filter-category-${cat.toLowerCase().replace(/\s+/g, "-")}`}
							title={cat}
						/>
					))}
					{pluginCardCount > 0 && (
						<TopicOption
							selected={selected === PLUGINS_FILTER}
							label="Plugins"
							count={pluginCardCount}
							onSelect={() => choose(selected === PLUGINS_FILTER ? "all" : PLUGINS_FILTER)}
							testId="filter-category-plugin-cards"
						/>
					)}
				</div>
			</FilterPopover>
		</div>
	);
}

const DIFFICULTY_OPTIONS = ["all", "beginner", "intermediate", "advanced"] as const;

export function DifficultyFilter({
	menuRef,
	open,
	setOpen,
	onToggle,
	selected,
	onSelect,
	modes,
}: {
	menuRef: React.RefObject<HTMLDivElement | null>;
	open: boolean;
	setOpen: Setter<boolean>;
	onToggle: () => void;
	selected: string;
	onSelect: (difficulty: string) => void;
	modes: readonly PluginModeMetadata[];
}) {
	return (
		<div ref={menuRef} data-testid="activities-difficulty-filters" className="relative flex items-center gap-1.5">
			<FilterTrigger
				active={selected !== "all"}
				open={open}
				onToggle={onToggle}
				icon={<GaugeIcon aria-hidden="true" className="text-muted-foreground" />}
			>
				<span>Difficulty</span>
				{selected !== "all" && (
					<span className="font-semibold text-foreground capitalize truncate max-w-[100px]">{selected}</span>
				)}
			</FilterTrigger>

			{selected !== "all" && (
				<ClearFilterButton label="Clear difficulty filter" title="Clear difficulty" onClick={() => onSelect("all")} />
			)}

			<FilterPopover open={open} sizeClassName="min-w-[192px]">
				<div className="px-2.5 py-1 text-[11px] font-medium text-muted-foreground/70 flex items-center justify-between border-b border-border mb-1">
					<span>Difficulty</span>
				</div>
				<div className="space-y-0.5">
					{DIFFICULTY_OPTIONS.map(diff => {
						const count = diff === "all"
							? modes.length
							: modes.filter(m => m.difficulty === diff).length;
						if (diff !== "all" && count === 0) return null;
						const isSelected = selected === diff;
						return (
							<FilterOption
								key={diff}
								selected={isSelected}
								onSelect={() => {
									onSelect(isSelected ? "all" : diff);
									setOpen(false);
								}}
								testId={`filter-difficulty-${diff}`}
								extraClassName="capitalize"
							>
								<div className="flex items-center gap-2 min-w-0">
									{isSelected && <CheckIcon className="size-3 text-primary shrink-0" />}
									{diff !== "all" && <DifficultyDots difficulty={diff} />}
									<span>{diff === "all" ? "All levels" : diff}</span>
								</div>
								<span className={COUNT_CLASS}>
									({count})
								</span>
							</FilterOption>
						);
					})}
				</div>
			</FilterPopover>
		</div>
	);
}

export function SearchBar({
	inputRef,
	query,
	onQueryChange,
	focused,
	onFocusChange,
}: {
	inputRef: React.RefObject<HTMLInputElement | null>;
	query: string;
	onQueryChange: (query: string) => void;
	focused: boolean;
	onFocusChange: (focused: boolean) => void;
}) {
	return (
		<div
			onClick={() => inputRef.current?.focus()}
			className={cn(
				"group relative flex items-center rounded-2xl border lh-surface-floating p-2 transition-[border-color,box-shadow,background-color] duration-(--lh-duration-200) cursor-text",
				focused
					? "border-foreground/30 ring-1 ring-foreground/20 shadow-xl bg-card"
					: "border-border hover:shadow-xl"
			)}
		>
			<div className="flex size-9 items-center justify-center rounded-md bg-muted/40 text-muted-foreground transition-colors group-hover:text-foreground shrink-0 mr-2.5">
				<SearchIcon className={cn("size-4 transition-transform duration-(--lh-duration-200)", focused && "scale-110 text-primary")} />
			</div>

			<input
				ref={inputRef}
				type="text"
				value={query}
				onChange={e => onQueryChange(e.target.value)}
				onFocus={() => onFocusChange(true)}
				onBlur={() => onFocusChange(false)}
				placeholder="Search study modes by name, topic, or tags…"
				aria-label="Search study modes"
				data-testid="activities-search-input"
				className="h-8 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground text-foreground"
			/>

			{query ? (
				<button
					type="button"
					onClick={(e) => {
						e.stopPropagation();
						onQueryChange("");
						inputRef.current?.focus();
					}}
					aria-label="Clear search"
					data-testid="activities-clear-search"
					className="flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 cursor-pointer transition-colors shrink-0 mr-1"
				>
					<XIcon className="size-3.5" />
				</button>
			) : (
				<kbd
					suppressHydrationWarning
					data-testid="activities-search-shortcut"
					className="hidden sm:inline-flex items-center rounded border border-border bg-muted/30 px-1.5 py-0.5 text-xs font-mono text-muted-foreground shrink-0 mr-1 select-none pointer-events-none"
				>
					{formatBinding("mod+k")}
				</kbd>
			)}
		</div>
	);
}
