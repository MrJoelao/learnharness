import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { BookOpenIcon, CalculatorIcon, CodeIcon, FlaskConicalIcon, GlobeIcon, GraduationCapIcon, MusicIcon, PaletteIcon } from "lucide-react";
import { COURSE_EMOJIS, COURSE_ICONS, DEFAULT_COURSE_ICON, type CourseIconId } from "@/src/core";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AnchoredPopover } from "@/components/anchored-popover";
import { type IconChoice, loadCourseIcon, loadEmojis, loadLineIcons } from "./course-icon-catalog";

const icons = {
	book: [BookOpenIcon, "Book"],
	"graduation-cap": [GraduationCapIcon, "Graduation cap"],
	flask: [FlaskConicalIcon, "Flask"],
	calculator: [CalculatorIcon, "Calculator"],
	code: [CodeIcon, "Code"],
	palette: [PaletteIcon, "Palette"],
	globe: [GlobeIcon, "Globe"],
	music: [MusicIcon, "Music"],
} as const;

const categories = [
	["people", "People"], ["nature", "Nature"], ["foods", "Food & drink"],
	["activity", "Activities"], ["places", "Travel & places"], ["objects", "Objects"],
	["symbols", "Symbols"], ["flags", "Flags"],
] as const;
const fallbackIcons = COURSE_ICONS.map((id): IconChoice => ({ id, label: icons[id][1], image: icons[id][0] }));
const fallbackEmojis = (Object.keys(COURSE_EMOJIS) as (keyof typeof COURSE_EMOJIS)[])
	.map((id): IconChoice => ({ id, label: COURSE_EMOJIS[id], emoji: id }));
const batchSize = 42;

function isLineIcon(icon: CourseIconId): icon is keyof typeof icons {
	return Object.hasOwn(icons, icon);
}

function emojiCharacter(icon: CourseIconId): string | undefined {
	if (!icon.startsWith("emoji:") || isLineIcon(icon)) return undefined;
	const points = icon.slice(6).split("-").map((hex) => Number.parseInt(hex, 16));
	if (points.some((point) => !Number.isInteger(point) || point > 0x10ffff || point < 0x20)) return undefined;
	return String.fromCodePoint(...points);
}

export const CourseIcon = memo(function CourseIcon({ icon = DEFAULT_COURSE_ICON, className }: { icon?: CourseIconId; className?: string }) {
	const [loaded, setLoaded] = useState<Pick<IconChoice, "id" | "image">>();
	useEffect(() => {
		if (!icon.startsWith("lucide:")) return;
		let current = true;
		void loadCourseIcon(icon).then((image) => {
			if (current) setLoaded(image ? { id: icon, image } : undefined);
		}).catch(() => undefined);
		return () => { current = false; };
	}, [icon]);
	const Image = isLineIcon(icon) ? icons[icon][0] : loaded?.id === icon ? loaded.image : undefined;
	if (Image) return <Image aria-hidden="true" className={className} />;
	if (icon.startsWith("lucide:")) return <BookOpenIcon aria-hidden="true" className={className} />;
	return <span aria-hidden="true" className={className}>{emojiCharacter(icon) ?? icon}</span>;
});

export function CourseIconPicker({ value, onChange, disabled }: {
	value: CourseIconId;
	onChange: (icon: CourseIconId) => void;
	disabled: boolean;
}) {
	const anchor = useRef<HTMLButtonElement>(null);
	const search = useRef<HTMLInputElement>(null);
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [kind, setKind] = useState<"icons" | "emoji">("icons");
	const [category, setCategory] = useState("");
	const results = useRef<HTMLDivElement>(null);
	const [visibleCount, setVisibleCount] = useState(batchSize);
	const [lineIcons, setLineIcons] = useState<readonly IconChoice[]>();
	const [emojis, setEmojis] = useState<readonly IconChoice[]>();
	const [failed, setFailed] = useState(false);
	const catalog = kind === "icons" ? lineIcons : emojis;
	const source = catalog ?? (kind === "icons" ? fallbackIcons : fallbackEmojis);
	const deferredQuery = useDeferredValue(query);
	const indexed = useMemo(() => source.map((choice) => ({
		choice,
		text: `${choice.label} ${choice.emoji ?? ""} ${choice.keywords?.join(" ") ?? ""}`.toLocaleLowerCase(),
	})), [source]);
	const matches = useMemo(() => {
		const terms = deferredQuery.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
		return indexed.filter(({ choice, text }) =>
			(!category || choice.category === category) && terms.every((part) => text.includes(part)))
			.map(({ choice }) => choice);
	}, [indexed, category, deferredQuery]);
	const label = isLineIcon(value) ? icons[value][1] : value.startsWith("lucide:")
		? value.slice(7).replace(/([a-z0-9])([A-Z])/g, "$1 $2") : emojiCharacter(value) ?? value;

	useEffect(() => {
		if (!open || catalog) return;
		let current = true;
		const load = kind === "icons" ? loadLineIcons : loadEmojis;
		void load().then((choices) => {
			if (current) (kind === "icons" ? setLineIcons : setEmojis)(choices);
		}).catch(() => { if (current) setFailed(true); });
		return () => { current = false; };
	}, [catalog, kind, open]);

	function resetResults() {
		setVisibleCount(batchSize);
		if (results.current) results.current.scrollTop = 0;
	}

	return (
		<>
			<Button ref={anchor} type="button" size="icon" variant="outline" aria-haspopup="dialog" aria-expanded={open}
				aria-label={`Choose course icon, current icon: ${label}`} disabled={disabled}
				onClick={() => {
					if (!open) {
						setQuery(""); setCategory(""); resetResults(); setFailed(false);
						setKind(isLineIcon(value) || value.startsWith("lucide:") ? "icons" : "emoji");
					}
					setOpen(!open);
				}} className="size-10 shrink-0 text-xl">
				<CourseIcon icon={value} />
			</Button>
			{open && <AnchoredPopover testid="course-icon-picker" anchorRef={anchor} preferredSide="down" align="left"
				title="Course icon" tabLoop="bubble" returnFocus onClose={() => { setOpen(false); return "closed"; }}
				className="w-80 max-w-[85vw] rounded-xl border lh-surface-raised p-3 [&>div]:grid [&>div]:gap-3">
				<div className="grid grid-cols-2 gap-1">
					{(["icons", "emoji"] as const).map((tab) => (
						<Button key={tab} type="button" variant={kind === tab ? "secondary" : "ghost"} size="sm"
							aria-pressed={kind === tab} onClick={() => {
								setKind(tab); setCategory(""); resetResults(); setFailed(false);
								search.current?.focus();
							}}>{tab === "icons" ? "Icons" : "Emoji"}</Button>
					))}
				</div>
				<Input ref={search} type="search" aria-label="Search emojis and icons" placeholder={kind === "icons" ? "Search icons…" : "Search emoji…"}
					value={query} onChange={(event) => { setQuery(event.target.value); resetResults(); }} onKeyDown={(event) => {
						if (event.key === "Enter") event.preventDefault();
						if (event.key !== "ArrowDown") return;
						event.preventDefault();
						results.current?.querySelector("button")?.focus();
					}} />
				{kind === "emoji" && emojis && (
					<select aria-label="Emoji category" value={category}
						onChange={(event) => { setCategory(event.target.value); resetResults(); }}
						className="h-8 w-full rounded-md border lh-field px-2 text-sm">
						<option value="">All categories</option>
						{categories.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
					</select>
				)}
				{failed && <p role="status" className="text-sm text-muted-foreground">Full catalog unavailable. Showing built-in choices.</p>}
				{!failed && !catalog && <p role="status" className="text-sm text-muted-foreground">Loading catalog…</p>}
				<div ref={results} className="max-h-40 overflow-y-auto overscroll-contain"
					onKeyDown={(event) => {
						if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
						const { key } = event;
						if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Home" && key !== "End") return;
						const options = Array.from(event.currentTarget.querySelectorAll("button"));
						const current = options.findIndex((option) => option === event.target);
						if (current === -1) return;
						event.preventDefault();
						const next = key === "Home" ? 0 : key === "End" ? options.length - 1
							: (current + (key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
						options[next]?.focus();
					}}
					onScroll={(event) => {
						const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
						if (scrollHeight - scrollTop - clientHeight <= 32 && visibleCount < matches.length) {
							setVisibleCount(Math.min(visibleCount + batchSize, matches.length));
						}
					}}>
					<div className="grid grid-cols-7 justify-items-center gap-1">
						{matches.slice(0, visibleCount).map(({ id, label: option, image: Image, emoji }) => (
							<Button key={id} type="button" variant={id === value ? "secondary" : "ghost"}
								size="icon" className="size-7 text-base" aria-label={option} title={option}
								aria-pressed={id === value} onClick={() => {
									onChange(id);
									setOpen(false);
									anchor.current?.focus();
								}}>
								{Image ? <Image aria-hidden="true" className="size-4" /> : emoji ? <span aria-hidden="true">{emoji}</span> : <CourseIcon icon={id} className="size-4" />}
							</Button>
						))}
					</div>
				</div>
				{!matches.length && (catalog || failed) && <p role="status" className="text-sm text-muted-foreground">No matches. Try another search.</p>}
			</AnchoredPopover>}
		</>
	);
}
