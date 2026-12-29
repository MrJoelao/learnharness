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
let iconLoaders: Promise<ReadonlyMap<string, () => Promise<{ default: LucideIcon }>>> | undefined;

export function loadLineIcons() {
	return lucideCatalog ??= import("lucide-react/dynamic").then(({ dynamicIconImports }) => {
		const choices = new Map<string, IconChoice>();
		for (const name of Object.keys(dynamicIconImports)) {
			const key = name.replaceAll("-", "");
			if (choices.has(key)) continue;
			const id = name.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("");
			choices.set(key, {
				id: `lucide:${id}`,
				label: name.replaceAll("-", " ").replace(/^./, (letter) => letter.toUpperCase()),
			});
		}
		return [...choices.values()].sort(({ id: a }, { id: b }) =>
			Number(featured.includes(b.slice(7))) - Number(featured.includes(a.slice(7))));
	}).catch((error: unknown) => { lucideCatalog = undefined; throw error; });
}

const resolvedIcons = new Map<CourseIconId, LucideIcon>();
const pendingIcons = new Map<CourseIconId, Promise<LucideIcon | undefined>>();

export function getCachedCourseIcon(icon: CourseIconId) {
	return resolvedIcons.get(icon);
}

export function loadCourseIcon(icon: CourseIconId): Promise<LucideIcon | undefined> {
	const cached = getCachedCourseIcon(icon);
	if (cached) return Promise.resolve(cached);
	const pending = pendingIcons.get(icon);
	if (pending) return pending;
	const loading = loadIcon(icon).then((image) => {
		if (image) resolvedIcons.set(icon, image);
		return image;
	}).finally(() => pendingIcons.delete(icon));
	pendingIcons.set(icon, loading);
	return loading;
}

async function loadIcon(icon: CourseIconId): Promise<LucideIcon | undefined> {
	iconLoaders ??= import("lucide-react/dynamic").then(({ dynamicIconImports }) =>
		new Map(Object.entries(dynamicIconImports).map(([name, load]) => [name.replaceAll("-", ""), load])),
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
