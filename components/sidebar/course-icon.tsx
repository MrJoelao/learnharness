import { memo, useEffect, useState } from "react";
import { BookOpenIcon, CalculatorIcon, CodeIcon, FlaskConicalIcon, GlobeIcon, GraduationCapIcon, MusicIcon, PaletteIcon } from "lucide-react";
import { DEFAULT_COURSE_ICON, type CourseIconId } from "@/src/core";
import { getCachedCourseIcon, loadCourseIcon, type IconChoice } from "./course-icon-catalog";

export const courseIcons = {
	book: [BookOpenIcon, "Book"],
	"graduation-cap": [GraduationCapIcon, "Graduation cap"],
	flask: [FlaskConicalIcon, "Flask"],
	calculator: [CalculatorIcon, "Calculator"],
	code: [CodeIcon, "Code"],
	palette: [PaletteIcon, "Palette"],
	globe: [GlobeIcon, "Globe"],
	music: [MusicIcon, "Music"],
} as const;

const featuredIcons = new Map<string, typeof BookOpenIcon>(Object.entries({
	"lucide:BookOpen": BookOpenIcon,
	"lucide:GraduationCap": GraduationCapIcon,
	"lucide:FlaskConical": FlaskConicalIcon,
	"lucide:Calculator": CalculatorIcon,
	"lucide:Code": CodeIcon,
	"lucide:Palette": PaletteIcon,
	"lucide:Globe": GlobeIcon,
	"lucide:Music": MusicIcon,
}));

export function getCourseIconImage(icon: CourseIconId) {
	return isLineIcon(icon) ? courseIcons[icon][0]
		: featuredIcons.get(icon) ?? getCachedCourseIcon(icon);
}

export function isLineIcon(icon: CourseIconId): icon is keyof typeof courseIcons {
	return Object.hasOwn(courseIcons, icon);
}

export function emojiCharacter(icon: CourseIconId): string | undefined {
	if (!icon.startsWith("emoji:") || isLineIcon(icon)) return undefined;
	const points = icon.slice(6).split("-").map((hex) => Number.parseInt(hex, 16));
	if (points.some((point) => !Number.isInteger(point) || point > 0x10ffff || point < 0x20)) return undefined;
	return String.fromCodePoint(...points);
}

export const CourseIcon = memo(function CourseIcon({ icon = DEFAULT_COURSE_ICON, className }: { icon?: CourseIconId; className?: string }) {
	const cached = getCourseIconImage(icon);
	const [loaded, setLoaded] = useState<Pick<IconChoice, "id" | "image">>();
	useEffect(() => {
		if (!icon.startsWith("lucide:") || cached) return;
		let current = true;
		void loadCourseIcon(icon).then((image) => {
			if (current) setLoaded(image ? { id: icon, image } : undefined);
		}).catch(() => undefined);
		return () => { current = false; };
	}, [cached, icon]);
	const Image = cached ?? (loaded?.id === icon ? loaded.image : undefined);
	if (Image) return <Image aria-hidden="true" className={className} />;
	if (icon.startsWith("lucide:")) return <BookOpenIcon aria-hidden="true" className={className} />;
	return <span aria-hidden="true" className={className}>{emojiCharacter(icon) ?? icon}</span>;
});
