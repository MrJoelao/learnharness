import { NextResponse, type NextRequest } from "next/server";

export interface CoverPhotoItem {
	id: string;
	title: string;
	url: string;
	thumbUrl: string;
	credit: string;
	source: "openverse" | "wikimedia";
}

function isSafeHttpsUrl(value: unknown): value is string {
	if (typeof value !== "string") return false;
	try {
		const parsed = new URL(value);
		if (parsed.protocol !== "https:") return false;
		const host = parsed.hostname.toLowerCase();
		if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local")) {
			return false;
		}
		return true;
	} catch {
		return false;
	}
}

const COVER_CACHE_TTL_MS = 5 * 60 * 1000;
const COVER_CACHE_MAX = 64;
const coverPhotoCache = new Map<string, { expiresAt: number; items: CoverPhotoItem[] }>();

function readCachedPhotos(key: string): CoverPhotoItem[] | null {
	const hit = coverPhotoCache.get(key);
	if (!hit) return null;
	if (Date.now() > hit.expiresAt) {
		coverPhotoCache.delete(key);
		return null;
	}
	return hit.items;
}

function writeCachedPhotos(key: string, items: CoverPhotoItem[]): void {
	if (coverPhotoCache.size >= COVER_CACHE_MAX) {
		const oldest = coverPhotoCache.keys().next().value;
		if (oldest !== undefined) coverPhotoCache.delete(oldest);
	}
	coverPhotoCache.set(key, { expiresAt: Date.now() + COVER_CACHE_TTL_MS, items });
}

async function searchOpenverse(query: string): Promise<{ items: CoverPhotoItem[]; ok: boolean }> {
	const params = new URLSearchParams({
		q: query,
		aspect_ratio: "wide",
		page_size: "12",
		mature: "false",
	});
	const res = await fetch(`https://api.openverse.org/v1/images/?${params.toString()}`, {
		headers: { Accept: "application/json", "User-Agent": "LearnHarness/1.0 (cover-picker)" },
		signal: AbortSignal.timeout(5500),
		cache: "no-store",
	});
	if (!res.ok) return { items: [], ok: false };
	const data = (await res.json()) as { results?: unknown[] };
	if (!Array.isArray(data.results)) return { items: [], ok: true };
	const items: CoverPhotoItem[] = [];
	for (const raw of data.results) {
		if (!raw || typeof raw !== "object") continue;
		const row = raw as Record<string, unknown>;
		const url = isSafeHttpsUrl(row.url) ? row.url : null;
		const thumb = isSafeHttpsUrl(row.thumbnail) ? row.thumbnail : url;
		if (!url || !thumb) continue;
		items.push({
			id: typeof row.id === "string" ? row.id : url,
			title: typeof row.title === "string" && row.title.trim() ? row.title.trim() : query,
			url,
			thumbUrl: thumb,
			credit: typeof row.creator === "string" && row.creator.trim() ? row.creator.trim() : "Openverse",
			source: "openverse",
		});
	}
	return { items, ok: true };
}

async function searchWikimedia(query: string): Promise<{ items: CoverPhotoItem[]; ok: boolean }> {
	const safeTerms = query.replace(/["\\:*?~^()[\]{}]/g, " ").replace(/\s+/g, " ").trim();
	const params = new URLSearchParams({
		action: "query",
		generator: "search",
		gsrnamespace: "6",
		gsrsearch: `${safeTerms || query} filetype:bitmap`,
		gsrlimit: "12",
		prop: "imageinfo",
		iiprop: "url|size|extmetadata",
		iiurlwidth: "1200",
		format: "json",
	});
	const res = await fetch(`https://commons.wikimedia.org/w/api.php?${params.toString()}`, {
		headers: { Accept: "application/json", "User-Agent": "LearnHarness/1.0 (cover-picker)" },
		signal: AbortSignal.timeout(5500),
		cache: "no-store",
	});
	if (!res.ok) return { items: [], ok: false };
	const data = (await res.json()) as { query?: { pages?: Record<string, unknown> } };
	const pages = data.query?.pages;
	if (!pages || typeof pages !== "object") return { items: [], ok: true };
	const items: CoverPhotoItem[] = [];
	for (const rawPage of Object.values(pages)) {
		if (!rawPage || typeof rawPage !== "object") continue;
		const page = rawPage as { pageid?: number; title?: string; imageinfo?: unknown[] };
		const info = Array.isArray(page.imageinfo) ? (page.imageinfo[0] as Record<string, unknown> | undefined) : undefined;
		if (!info) continue;
		const width = typeof info.width === "number" ? info.width : 0;
		const height = typeof info.height === "number" ? info.height : 0;
		if (width > 0 && height > 0 && width < height) continue; // prefer landscape covers
		const url = isSafeHttpsUrl(info.thumburl) ? info.thumburl : isSafeHttpsUrl(info.url) ? info.url : null;
		if (!url) continue;
		const cleanTitle = (page.title ?? query).replace(/^File:/i, "").replace(/\.[a-z0-9]+$/i, "");
		items.push({
			id: String(page.pageid ?? url),
			title: cleanTitle,
			url,
			thumbUrl: url,
			credit: "Wikimedia Commons",
			source: "wikimedia",
		});
	}
	return { items, ok: true };
}

export async function GET(request: NextRequest) {
	const q = (request.nextUrl.searchParams.get("q") ?? "architecture library").trim().slice(0, 80);
	if (!q) {
		return NextResponse.json({ items: [] });
	}
	const cacheKey = q.toLowerCase();
	const cached = readCachedPhotos(cacheKey);
	if (cached) {
		return NextResponse.json({ items: cached });
	}
	try {
		const openverse = await searchOpenverse(q).catch(() => ({ items: [], ok: false }));
		if (openverse.items.length >= 4) {
			writeCachedPhotos(cacheKey, openverse.items);
			return NextResponse.json({ items: openverse.items });
		}
		const wikimedia = await searchWikimedia(q).catch(() => ({ items: [], ok: false }));
		if (!openverse.ok && !wikimedia.ok) {
			return NextResponse.json({ items: [], error: "Photo search service unavailable." }, { status: 502 });
		}
		const merged = [...openverse.items, ...wikimedia.items].slice(0, 12);
		writeCachedPhotos(cacheKey, merged);
		return NextResponse.json({ items: merged });
	} catch {
		return NextResponse.json({ items: [], error: "Photo search service unavailable." }, { status: 502 });
	}
}
