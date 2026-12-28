import type { LucideIcon } from "lucide-react";
import type { CourseIconId } from "@/src/core";

export interface IconChoice {
	id: CourseIconId;
	label: string;
	keywords?: readonly string[];
	category?: string;
	image?: LucideIcon;
	emoji?: string;
}

const featured = ["BookOpen", "GraduationCap", "FlaskConical", "Calculator", "Code", "Palette", "Globe", "Music"];
let lucideCatalog: Promise<readonly IconChoice[]> | undefined;

export function loadLineIcons() {
	return lucideCatalog ??= import("lucide-react").then(({ icons }) =>
		Object.entries(icons)
			.sort(([first], [second]) => Number(featured.includes(second)) - Number(featured.includes(first)))
			.map(([name, image]): IconChoice => ({
				id: `lucide:${name}`,
				label: name.replace(/([a-z0-9])([A-Z])/g, "$1 $2"),
				image,
			})),
	).catch((error: unknown) => { lucideCatalog = undefined; throw error; });
}

let iconLoaders: Promise<ReadonlyMap<string, () => Promise<{ default: LucideIcon }>>> | undefined;

export async function loadCourseIcon(icon: CourseIconId): Promise<LucideIcon | undefined> {
	iconLoaders ??= import("lucide-react/dynamicIconImports.mjs").then(({ default: loaders }) =>
		new Map(Object.entries(loaders).map(([name, load]) => [name.replaceAll("-", ""), load])),
	).catch((error: unknown) => { iconLoaders = undefined; throw error; });
	const loaders = await iconLoaders;
	const load = loaders.get(icon.slice(7).toLowerCase());
	return (await load?.())?.default;
}

let emojiCatalog: Promise<readonly IconChoice[]> | undefined;

export function loadEmojis() {
	return emojiCatalog ??= import("@emoji-mart/data/sets/15/native.json").then(({ default: data }) => {
		const emojis: Record<string, { name: string; keywords: string[]; skins: { unified: string; native: string }[] }> = data.emojis;
		return data.categories.flatMap(({ id: category, emojis: ids }) => ids.flatMap((id): IconChoice[] => {
			const emoji = emojis[id];
			const first = emoji?.skins[0];
			return first ? [{ id: `emoji:${first.unified}`, label: emoji.name, keywords: emoji.keywords, category, emoji: first.native }] : [];
		}));
	}).catch((error: unknown) => { emojiCatalog = undefined; throw error; });
}
