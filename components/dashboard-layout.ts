"use client";

import type { PluginDashboardCardSize } from "@/src/core";

export type DashboardWidgetCategory = "collections" | "study" | "shortcuts" | "plugins";

export interface DashboardCardDescriptor {
	id: string;
	title: string;
	description?: string;
	icon?: string;
	category: DashboardWidgetCategory;
	isPlugin: boolean;
	defaultHidden?: boolean;
	defaultSize: PluginDashboardCardSize;
	allowedSizes: readonly PluginDashboardCardSize[];
}

export interface DashboardCardEntry {
	id: string;
	size: PluginDashboardCardSize;
	hidden?: boolean;
	customTitle?: string;
}

export interface DashboardCover {
	kind: "none" | "gradient" | "image";
	value: string;
	positionY: number;
	credit?: string;
}

export type CollectionLayoutMode = "table" | "gallery";
export type CollectionSortDir = "asc" | "desc";

export interface CollectionViewConfig {
	layout?: CollectionLayoutMode;
	visibleFields?: string[];
	widths?: Record<string, number>;
	sort?: { fieldId: string; dir: CollectionSortDir } | null;
	filter?: { fieldId: string; value: string } | null;
	groupBy?: string | null;
}

export interface DashboardLayoutState {
	version: 1;
	title?: string;
	cover?: DashboardCover;
	views?: Record<string, CollectionViewConfig>;
	notes?: Record<string, string>;
	cards: DashboardCardEntry[];
}

export const DEFAULT_STORAGE_KEY = "lh:courses-dashboard-layout:v1";
export type DashboardStorageKey = typeof DEFAULT_STORAGE_KEY | `lh:course-layout:v1:${string}`;
const VALID_SIZES: readonly PluginDashboardCardSize[] = ["compact", "medium", "wide", "full"];

export function courseLayoutStorageKey(courseId: string): DashboardStorageKey {
	return `lh:course-layout:v1:${courseId}`;
}

export const CORE_COURSE_CARDS: readonly DashboardCardDescriptor[] = [
	{
		id: "course:lessons",
		title: "Lessons",
		description: "Lessons in this course with status, review schedule, and explain-back.",
		category: "collections",
		isPlugin: false,
		defaultSize: "wide",
		allowedSizes: ["medium", "wide", "full"],
	},
	{
		id: "course:daily-review",
		title: "Daily review",
		description: "Due concepts in this course ready for spaced-repetition practice.",
		category: "study",
		isPlugin: false,
		defaultSize: "compact",
		allowedSizes: ["compact", "medium", "wide"],
	},
	{
		id: "course:exams",
		title: "Assessments",
		description: "Open and completed cold assessments for this course.",
		category: "study",
		isPlugin: false,
		defaultSize: "medium",
		allowedSizes: ["compact", "medium", "wide", "full"],
	},
	{
		id: "course:recalls",
		title: "Explain back & Reviews",
		description: "Closed-book explain-back sessions and review practices in this course.",
		category: "study",
		isPlugin: false,
		defaultSize: "medium",
		allowedSizes: ["compact", "medium", "wide", "full"],
	},
	{
		id: "course:in-progress",
		title: "In progress",
		description: "Open assessment drafts and active explain-back sessions in this course.",
		category: "study",
		isPlugin: false,
		defaultHidden: true,
		defaultSize: "compact",
		allowedSizes: ["compact", "medium", "wide"],
	},
	{
		id: "course:quick-actions",
		title: "Quick actions",
		description: "Jump into the next lesson, start a review, or launch a new assessment.",
		category: "shortcuts",
		isPlugin: false,
		defaultHidden: true,
		defaultSize: "full",
		allowedSizes: ["medium", "wide", "full"],
	},
	{
		id: "course:scratchpad",
		title: "Scratchpad",
		description: "Course notes, exam dates, and reminders saved locally.",
		category: "study",
		isPlugin: false,
		defaultHidden: true,
		defaultSize: "compact",
		allowedSizes: ["compact", "medium", "wide"],
	},
];

export const CORE_DASHBOARD_CARDS: readonly DashboardCardDescriptor[] = [
	{
		id: "core:courses",
		title: "Courses",
		description: "Gallery or table of your active courses with quick peek.",
		category: "collections",
		isPlugin: false,
		defaultSize: "wide",
		allowedSizes: ["compact", "medium", "wide", "full"],
	},
	{
		id: "core:lessons",
		title: "Lessons",
		description: "All lessons with live status, course, and review schedule.",
		category: "collections",
		isPlugin: false,
		defaultSize: "wide",
		allowedSizes: ["medium", "wide", "full"],
	},
	{
		id: "core:daily-review",
		title: "Daily review",
		description: "Spaced-repetition queue of due concepts ready to practice.",
		category: "study",
		isPlugin: false,
		defaultSize: "compact",
		allowedSizes: ["compact", "medium", "wide"],
	},
	{
		id: "core:in-progress",
		title: "In progress",
		description: "Open cold assessment drafts and active explain-back sessions.",
		category: "study",
		isPlugin: false,
		defaultSize: "compact",
		allowedSizes: ["compact", "medium", "wide"],
	},
	{
		id: "core:study-time",
		title: "Study time",
		description: "Focus time, autonomy, calibration, and open blind spots.",
		category: "study",
		isPlugin: false,
		defaultSize: "compact",
		allowedSizes: ["compact", "medium", "wide"],
	},
	{
		id: "core:exams",
		title: "Assessments",
		description: "Recent and open cold assessments across all courses.",
		category: "study",
		isPlugin: false,
		defaultHidden: true,
		defaultSize: "medium",
		allowedSizes: ["compact", "medium", "wide"],
	},
	{
		id: "core:recalls",
		title: "Explain back",
		description: "Closed-book explain-back sessions and concept gaps.",
		category: "study",
		isPlugin: false,
		defaultHidden: true,
		defaultSize: "medium",
		allowedSizes: ["compact", "medium", "wide"],
	},
	{
		id: "core:scratchpad",
		title: "Scratchpad",
		description: "Quick study notes and reminders saved locally on your dashboard.",
		category: "study",
		isPlugin: false,
		defaultHidden: true,
		defaultSize: "compact",
		allowedSizes: ["compact", "medium", "wide"],
	},
	{
		id: "core:new-session",
		title: "New free session",
		description: "Start an open tutor chat outside of a specific course.",
		category: "shortcuts",
		isPlugin: false,
		defaultHidden: true,
		defaultSize: "compact",
		allowedSizes: ["compact", "medium"],
	},
	{
		id: "core:activities",
		title: "Activities",
		description: "Jump into interactive exercises and learning widgets.",
		category: "shortcuts",
		isPlugin: false,
		defaultHidden: true,
		defaultSize: "compact",
		allowedSizes: ["compact", "medium"],
	},
];

export const CARD_SIZE_CLASS: Record<PluginDashboardCardSize, string> = {
	compact: "col-span-12 md:col-span-6 lg:col-span-4",
	medium: "col-span-12 md:col-span-6 lg:col-span-6",
	wide: "col-span-12 md:col-span-12 lg:col-span-8",
	full: "col-span-12",
};

export const CARD_SIZE_COLS: Record<PluginDashboardCardSize, number> = {
	compact: 4,
	medium: 6,
	wide: 8,
	full: 12,
};

export function snapColsToAllowedSize(
	rawCols: number,
	allowedSizes: readonly PluginDashboardCardSize[],
): PluginDashboardCardSize {
	let best = allowedSizes[0] ?? "compact";
	let bestDist = Infinity;
	for (const size of allowedSizes) {
		const dist = Math.abs(CARD_SIZE_COLS[size] - rawCols);
		if (dist < bestDist) {
			bestDist = dist;
			best = size;
		}
	}
	return best;
}

function isValidSize(value: unknown): value is PluginDashboardCardSize {
	return typeof value === "string" && (VALID_SIZES as readonly string[]).includes(value);
}

function isSafeCoverImageValue(value: string): boolean {
	if (!value || /[\r\n]/.test(value)) return false;
	if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(value)) return true;
	try {
		const parsed = new URL(value);
		return parsed.protocol === "https:" || parsed.protocol === "http:";
	} catch {
		return false;
	}
}

function isSafeCoverGradientValue(value: string): boolean {
	if (!value || /[\r\n;]|url\s*\(/i.test(value)) return false;
	return /(?:linear|radial|conic)-gradient\s*\(/i.test(value);
}

function parseSavedCover(raw: unknown): DashboardCover | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const candidate = raw as { kind?: unknown; value?: unknown; positionY?: unknown; credit?: unknown };
	if (candidate.kind !== "none" && candidate.kind !== "gradient" && candidate.kind !== "image") return undefined;
	if (typeof candidate.value !== "string") return undefined;
	if (candidate.kind === "image" && !isSafeCoverImageValue(candidate.value)) return undefined;
	if (candidate.kind === "gradient" && !isSafeCoverGradientValue(candidate.value)) return undefined;
	const pos = typeof candidate.positionY === "number" && Number.isFinite(candidate.positionY)
		? Math.max(0, Math.min(100, Math.round(candidate.positionY)))
		: 50;
	return {
		kind: candidate.kind,
		value: candidate.kind === "none" ? "" : candidate.value,
		positionY: pos,
		...(typeof candidate.credit === "string" && candidate.credit ? { credit: candidate.credit } : {}),
	};
}

function parseSavedCollectionView(raw: unknown): CollectionViewConfig | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const candidate = raw as Record<string, unknown>;
	const out: CollectionViewConfig = {};
	if (candidate.layout === "table" || candidate.layout === "gallery") {
		out.layout = candidate.layout;
	}
	if (Array.isArray(candidate.visibleFields)) {
		const fields = candidate.visibleFields.filter((f): f is string => typeof f === "string" && f.length > 0);
		if (fields.length > 0) out.visibleFields = Array.from(new Set(fields));
	}
	if (candidate.widths && typeof candidate.widths === "object") {
		const widths: Record<string, number> = {};
		for (const [key, val] of Object.entries(candidate.widths as Record<string, unknown>)) {
			if (typeof val === "number" && Number.isFinite(val) && val >= 60 && val <= 640) {
				widths[key] = Math.round(val);
			}
		}
		if (Object.keys(widths).length > 0) out.widths = widths;
	}
	if (candidate.sort && typeof candidate.sort === "object") {
		const sort = candidate.sort as { fieldId?: unknown; dir?: unknown };
		if (typeof sort.fieldId === "string" && (sort.dir === "asc" || sort.dir === "desc")) {
			out.sort = { fieldId: sort.fieldId, dir: sort.dir };
		}
	}
	if (candidate.filter && typeof candidate.filter === "object") {
		const filter = candidate.filter as { fieldId?: unknown; value?: unknown };
		if (typeof filter.fieldId === "string" && typeof filter.value === "string" && filter.value.length > 0) {
			out.filter = { fieldId: filter.fieldId, value: filter.value };
		}
	}
	if (typeof candidate.groupBy === "string" && candidate.groupBy.length > 0) {
		out.groupBy = candidate.groupBy;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

function parseSavedViews(raw: unknown): Record<string, CollectionViewConfig> | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const views: Record<string, CollectionViewConfig> = {};
	for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
		const parsed = parseSavedCollectionView(val);
		if (parsed) views[key] = parsed;
	}
	return Object.keys(views).length > 0 ? views : undefined;
}

export function buildDefaultDashboardLayout(available: readonly DashboardCardDescriptor[]): DashboardLayoutState {
	const coreById = new Map(available.filter((c) => !c.isPlugin).map((c) => [c.id, c]));
	const plugins = available.filter((c) => c.isPlugin);

	const ordered: DashboardCardDescriptor[] = [];
	const pushIf = (id: string) => {
		const found = coreById.get(id);
		if (found) ordered.push(found);
	};

	if (coreById.has("core:courses")) {
		pushIf("core:courses");
		const firstCompactPlugin = plugins.find((p) => p.defaultSize === "compact" && !p.defaultHidden);
		if (firstCompactPlugin) ordered.push(firstCompactPlugin);
		pushIf("core:lessons");
		pushIf("core:daily-review");
		pushIf("core:in-progress");
	}
	for (const card of available) {
		if (!ordered.includes(card)) ordered.push(card);
	}

	return {
		version: 1,
		cards: ordered.map((card) => ({
			id: card.id,
			size: card.defaultSize,
			...(card.defaultHidden ? { hidden: true } : {}),
		})),
	};
}

const pendingElectronWrites = new Map<string, string>();

export function readSavedDashboardLayout(storageKey: DashboardStorageKey = DEFAULT_STORAGE_KEY): DashboardLayoutState | null {
	if (typeof window === "undefined") return null;
	try {
		const raw = window.lh?.uiPreferences
			? (pendingElectronWrites.get(storageKey) ?? window.lh.uiPreferences.read(storageKey))
			: window.localStorage.getItem(storageKey);
		if (!raw) return null;
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object") return null;
		const candidate = parsed as {
			version?: unknown;
			title?: unknown;
			cover?: unknown;
			views?: unknown;
			notes?: unknown;
			cards?: unknown;
		};
		if (candidate.version !== 1 || !Array.isArray(candidate.cards)) return null;
		const cards: DashboardCardEntry[] = [];
		const seen = new Set<string>();
		for (const item of candidate.cards) {
			if (!item || typeof item !== "object") continue;
			const entry = item as { id?: unknown; size?: unknown; hidden?: unknown; customTitle?: unknown };
			if (typeof entry.id !== "string" || !entry.id || seen.has(entry.id) || !isValidSize(entry.size)) continue;
			seen.add(entry.id);
			const customTitle = typeof entry.customTitle === "string" ? entry.customTitle.trim().slice(0, 48) : "";
			cards.push({
				id: entry.id,
				size: entry.size,
				...(entry.hidden === true ? { hidden: true } : {}),
				...(customTitle ? { customTitle } : {}),
			});
		}
		const title = typeof candidate.title === "string" ? candidate.title.trim().slice(0, 60) : "";
		const cover = parseSavedCover(candidate.cover);
		const views = parseSavedViews(candidate.views);
		const notes: Record<string, string> = {};
		if (candidate.notes && typeof candidate.notes === "object") {
			for (const [k, v] of Object.entries(candidate.notes as Record<string, unknown>)) {
				if (typeof v === "string") notes[k] = v.slice(0, 4000);
			}
		}
		return {
			version: 1,
			...(title ? { title } : {}),
			...(cover ? { cover } : {}),
			...(views ? { views } : {}),
			...(Object.keys(notes).length > 0 ? { notes } : {}),
			cards,
		};
	} catch {
		return null;
	}
}

export function saveDashboardLayout(
	layout: DashboardLayoutState,
	storageKey: DashboardStorageKey = DEFAULT_STORAGE_KEY,
	onError?: (message: string) => void,
): boolean {
	if (typeof window === "undefined") return false;
	try {
		const raw = JSON.stringify(layout);
		if (window.lh?.uiPreferences) {
			pendingElectronWrites.set(storageKey, raw);
			void window.lh.uiPreferences.write(storageKey, raw)
				.then(() => {
					if (pendingElectronWrites.get(storageKey) === raw) {
						pendingElectronWrites.delete(storageKey);
					}
				})
				.catch((cause) => {
					if (pendingElectronWrites.get(storageKey) === raw) {
						pendingElectronWrites.delete(storageKey);
					}
					onError?.(cause instanceof Error ? cause.message : "Could not save dashboard layout.");
				});
		} else {
			window.localStorage.setItem(storageKey, raw);
		}
		return true;
	} catch (cause) {
		onError?.(cause instanceof Error ? cause.message : "Could not save dashboard layout.");
		return false;
	}
}

export function clearSavedDashboardLayout(storageKey: DashboardStorageKey = DEFAULT_STORAGE_KEY): void {
	if (typeof window === "undefined") return;
	pendingElectronWrites.delete(storageKey);
	try {
		window.localStorage.removeItem(storageKey);
	} catch {
		/* Ignore storage errors */
	}
}

export function reconcileDashboardLayout(
	saved: DashboardLayoutState | null,
	available: readonly DashboardCardDescriptor[],
): DashboardLayoutState {
	if (!saved || saved.cards.length === 0) return buildDefaultDashboardLayout(available);
	const byId = new Map(available.map((card) => [card.id, card]));
	const next: DashboardCardEntry[] = [];
	const seen = new Set<string>();

	for (const entry of saved.cards) {
		const desc = byId.get(entry.id);
		if (!desc || seen.has(entry.id)) continue;
		seen.add(entry.id);
		const size = desc.allowedSizes.includes(entry.size) ? entry.size : desc.defaultSize;
		next.push({
			id: entry.id,
			size,
			...(entry.hidden ? { hidden: true } : {}),
			...(entry.customTitle ? { customTitle: entry.customTitle } : {}),
		});
	}

	for (const desc of available) {
		if (seen.has(desc.id)) continue;
		seen.add(desc.id);
		const entry: DashboardCardEntry = {
			id: desc.id,
			size: desc.defaultSize,
			...(desc.defaultHidden ? { hidden: true } : {}),
		};
		if (desc.isPlugin && desc.defaultSize === "compact" && !desc.defaultHidden) {
			const coursesIndex = next.findIndex((item) => item.id === "core:courses");
			if (coursesIndex >= 0) {
				next.splice(coursesIndex + 1, 0, entry);
				continue;
			}
		}
		next.push(entry);
	}

	return {
		...saved,
		version: 1,
		cards: next,
	};
}

export function setDashboardTitle(layout: DashboardLayoutState, title: string): DashboardLayoutState {
	const cleaned = title.trim().slice(0, 60);
	if (!cleaned || cleaned === "Dashboard") {
		const { title: _removed, ...rest } = layout;
		return rest;
	}
	return { ...layout, title: cleaned };
}

export function setDashboardCover(layout: DashboardLayoutState, cover: DashboardCover | undefined): DashboardLayoutState {
	if (!cover || cover.kind === "none") {
		const { cover: _removed, ...rest } = layout;
		return rest;
	}
	return { ...layout, cover };
}

export function setDashboardViewConfig(
	layout: DashboardLayoutState,
	viewId: string,
	config: CollectionViewConfig | undefined,
): DashboardLayoutState {
	const currentViews = layout.views ?? {};
	if (!config || Object.keys(config).length === 0) {
		const { [viewId]: _removed, ...restViews } = currentViews;
		if (Object.keys(restViews).length === 0) {
			const { views: _v, ...restLayout } = layout;
			return restLayout;
		}
		return { ...layout, views: restViews };
	}
	return {
		...layout,
		views: {
			...currentViews,
			[viewId]: config,
		},
	};
}

export function renameDashboardCard(
	layout: DashboardLayoutState,
	id: string,
	customTitle: string,
	defaultTitle: string,
): DashboardLayoutState {
	const cleaned = customTitle.trim().slice(0, 48);
	return {
		...layout,
		cards: layout.cards.map((card) => {
			if (card.id !== id) return card;
			if (!cleaned || cleaned === defaultTitle) {
				const { customTitle: _removed, ...rest } = card;
				return rest;
			}
			return { ...card, customTitle: cleaned };
		}),
	};
}

export function resizeDashboardCard(
	layout: DashboardLayoutState,
	id: string,
	size: PluginDashboardCardSize,
): DashboardLayoutState {
	return {
		...layout,
		cards: layout.cards.map((card) => (card.id === id ? { ...card, size } : card)),
	};
}

export function reorderDashboardCard(
	layout: DashboardLayoutState,
	fromId: string,
	toId: string,
): DashboardLayoutState {
	if (fromId === toId) return layout;
	const fromIndex = layout.cards.findIndex((c) => c.id === fromId);
	const toIndex = layout.cards.findIndex((c) => c.id === toId);
	if (fromIndex < 0 || toIndex < 0) return layout;
	const copy = [...layout.cards];
	const [moved] = copy.splice(fromIndex, 1);
	copy.splice(toIndex, 0, moved!);
	return { ...layout, cards: copy };
}

export function setDashboardNote(
	layout: DashboardLayoutState,
	noteId: string,
	text: string,
): DashboardLayoutState {
	const current = layout.notes ?? {};
	const nextNotes = { ...current, [noteId]: text.slice(0, 4000) };
	return { ...layout, notes: nextNotes };
}

export function setDashboardCardHidden(
	layout: DashboardLayoutState,
	id: string,
	hidden: boolean,
): DashboardLayoutState {
	return {
		...layout,
		cards: layout.cards.map((card) => {
			if (card.id !== id) return card;
			if (hidden) return { ...card, hidden: true };
			const { hidden: _removed, ...rest } = card;
			return rest;
		}),
	};
}
