import { useEffect, useRef, useState } from "react";
import { BookOpenIcon, CalculatorIcon, CodeIcon, FlaskConicalIcon, GlobeIcon, GraduationCapIcon, MusicIcon, PaletteIcon } from "lucide-react";
import { COURSE_EMOJIS, COURSE_ICONS, DEFAULT_COURSE_ICON, type CourseIconId } from "@/src/core";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MenuShell } from "@/components/menu-shell";
import { type IconChoice, loadEmojis, loadLineIcons } from "./course-icon-catalog";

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

export function CourseIcon({ icon = DEFAULT_COURSE_ICON, className }: { icon?: CourseIconId; className?: string }) {
	const [loaded, setLoaded] = useState<IconChoice>();
	useEffect(() => {
		if (!icon.startsWith("lucide:")) return;
		let current = true;
		void loadLineIcons().then((items) => {
			if (current) setLoaded(items.find((entry) => entry.id === icon));
		}).catch(() => undefined);
		return () => { current = false; };
	}, [icon]);
	const Image = isLineIcon(icon) ? icons[icon][0] : loaded?.id === icon ? loaded.image : undefined;
	if (Image) return <Image aria-hidden="true" className={className} />;
	if (icon.startsWith("lucide:")) return <BookOpenIcon aria-hidden="true" className={className} />;
	return <span aria-hidden="true" className={className}>{emojiCharacter(icon) ?? icon}</span>;
}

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
	const term = query.trim().toLocaleLowerCase();
	const matches = (catalog ?? (kind === "icons" ? fallbackIcons : fallbackEmojis)).filter(({ label, emoji, keywords, category: group }) =>
		(!category || group === category) && (!term || term.split(/\s+/).every((part) =>
			`${label} ${emoji ?? ""} ${keywords?.join(" ") ?? ""}`.toLocaleLowerCase().includes(part))),
	);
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

	useEffect(() => {
		if (!open) return;
		const dismiss = (event: PointerEvent) => {
			const target = event.target;
			if (target instanceof Element && !anchor.current?.contains(target) && !target.closest('[data-testid="course-icon-picker"]')) setOpen(false);
		};
		document.addEventListener("pointerdown", dismiss);
		return () => document.removeEventListener("pointerdown", dismiss);
	}, [open]);

	function resetResults() {
		setVisibleCount(batchSize);
		if (results.current) results.current.scrollTop = 0;
	}

	function close() {
		setOpen(false);
		anchor.current?.focus();
		return "closed" as const;
	}

	return (
		<>
			<Button ref={anchor} type="button" size="icon" variant="outline" aria-haspopup="menu" aria-expanded={open}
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
			{open && <MenuShell testid="course-icon-picker" anchorRef={anchor} preferredSide="down" align="left" fitViewport
				menuLabel="Course icon" onClose={close}
				menuClass="grid w-80 max-w-[85vw] gap-3 rounded-xl border lh-surface-raised p-3">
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
						event.currentTarget.closest('[role="menu"]')?.querySelector<HTMLElement>('[role="menuitemradio"]')?.focus();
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
					onScroll={(event) => {
						const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
						if (scrollHeight - scrollTop - clientHeight <= 32 && visibleCount < matches.length) {
							setVisibleCount(Math.min(visibleCount + batchSize, matches.length));
						}
					}}>
					<div className="grid grid-cols-7 justify-items-center gap-1">
						{matches.slice(0, visibleCount).map(({ id, label: option, image: Image, emoji }) => (
							<Button key={id} type="button" role="menuitemradio" variant={id === value ? "secondary" : "ghost"}
								size="icon" className="size-7 text-base" aria-label={option} title={option}
								aria-checked={id === value} onClick={() => { onChange(id); close(); }}>
								{Image ? <Image aria-hidden="true" className="size-4" /> : <span aria-hidden="true">{emoji}</span>}
							</Button>
						))}
					</div>
				</div>
				{!matches.length && (catalog || failed) && <p role="status" className="text-sm text-muted-foreground">No matches. Try another search.</p>}
			</MenuShell>}
		</>
	);
}
