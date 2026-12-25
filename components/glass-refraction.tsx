"use client";

import { useEffect, useRef, useState } from "react";
import { GLASS_LENS_ID_PREFIX, type GlassLens, glassLensFor, glassHighlightPixels, glassLensKey, glassLensPixels } from "@/src/core";

// Only Chromium (and so Electron) accepts an SVG filter in backdrop-filter;
// Firefox and Safari drop the whole declaration. app/glass.css applies the
// lens only under [data-refract], set here for Chromium alone.
const IS_CHROMIUM = (): boolean =>
	"userAgentData" in navigator &&
	((navigator as Navigator & { userAgentData?: { brands: { brand: string }[] } }).userAgentData?.brands ?? []).some(
		(b) => b.brand === "Chromium",
	);

/** Surfaces that refract: every glass surface but the sidebar pane, scrim, dock and edge. */
const LENS_SURFACES = '[data-glass="panel"], [data-glass="control"], [data-glass="field"], .lh-surface-floating, .lh-surface-raised';

interface LensFilter {
	readonly lens: GlassLens;
	readonly href: string;
	readonly highlight: string;
}

function pixelsHref(lens: GlassLens, pixels: Uint8ClampedArray): string {
	const canvas = document.createElement("canvas");
	canvas.width = lens.width;
	canvas.height = lens.height;
	const ctx = canvas.getContext("2d");
	if (!ctx) return "";
	ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels), lens.width, lens.height), 0, 0);
	return canvas.toDataURL();
}

function lensFilter(lens: GlassLens): LensFilter {
	return { lens, href: pixelsHref(lens, glassLensPixels(lens)), highlight: pixelsHref(lens, glassHighlightPixels(lens)) };
}

function lensOf(el: HTMLElement): GlassLens | null {
	const w = el.offsetWidth;
	const h = el.offsetHeight;
	if (w < 1 || h < 1) return null;
	return glassLensFor(w, h, parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0);
}

function syncLensStyle(el: HTMLElement, value: string | null): void {
	const current = el.style.getPropertyValue("--lh-glass-lens");
	if (value === null) {
		if (current !== "") el.style.removeProperty("--lh-glass-lens");
		return;
	}
	if (current !== value) el.style.setProperty("--lh-glass-lens", value);
}

function nodeAffectsLensSurfaces(node: Node, observed: WeakSet<Element>): boolean {
	if (node.nodeType !== 1) return false;
	const el = node as Element;
	return observed.has(el) || el.matches(LENS_SURFACES) || el.querySelector(LENS_SURFACES) !== null;
}

function hasRelevantMutation(records: MutationRecord[], observed: WeakSet<Element>): boolean {
	for (const record of records) {
		if (record.type === "attributes") {
			const target = record.target;
			if (target.nodeType === 1) {
				const el = target as Element;
				if (observed.has(el) || el.matches(LENS_SURFACES)) return true;
			}
			continue;
		}
		if (record.type === "childList") {
			for (const node of record.addedNodes) {
				if (nodeAffectsLensSurfaces(node, observed)) return true;
			}
			for (const node of record.removedNodes) {
				if (nodeAffectsLensSurfaces(node, observed)) return true;
			}
		}
	}
	return false;
}

/**
 * Each glass surface gets a displacement map for its own size and corner
 * radius (src/core/glass-refraction.ts). Surfaces are found as they mount
 * and measured as they resize; each carries its filter in --lh-glass-lens,
 * set once the filter is in the document. Filters nobody uses are dropped.
 */
export default function GlassRefraction() {
	const [filters, setFilters] = useState<ReadonlyMap<string, LensFilter>>(new Map());
	const [wanted, setWanted] = useState<ReadonlyMap<HTMLElement, string>>(new Map());
	const appliedRef = useRef<Set<HTMLElement>>(new Set());

	useEffect(() => {
		if (!IS_CHROMIUM()) return;
		const root = document.documentElement;
		const applied = appliedRef.current;
		root.dataset.refract = "";
		const lenses = new Map<HTMLElement, GlassLens>();
		const observed = new WeakSet<Element>();
		let publishedWanted = new Map<HTMLElement, string>();
		let publishedKeys = new Set<string>();
		let frame = 0;
		let rescan = false;

		const publish = () => {
			frame = 0;
			const isGlass = root.dataset.style === "glass";
			if (rescan) {
				rescan = false;
				if (isGlass) {
					for (const el of document.querySelectorAll<HTMLElement>(LENS_SURFACES)) {
						if (observed.has(el)) continue;
						observed.add(el);
						resize.observe(el);
					}
				}
			}
			for (const el of lenses.keys()) {
				if (!isGlass || !el.isConnected || !el.matches(LENS_SURFACES)) {
					lenses.delete(el);
					resize.unobserve(el);
					observed.delete(el);
				}
			}
			const snapshot = [...lenses].map(([el, lens]) => [el, lens, glassLensKey(lens)] as const);
			const wantedUnchanged =
				publishedWanted.size === snapshot.length && snapshot.every(([el, , key]) => publishedWanted.get(el) === key);
			if (!wantedUnchanged) {
				const nextWanted = new Map(snapshot.map(([el, , key]) => [el, key]));
				publishedWanted = nextWanted;
				setWanted((prev) => {
					if (prev.size === nextWanted.size && snapshot.every(([el, , key]) => prev.get(el) === key)) {
						return prev;
					}
					return nextWanted;
				});
			}
			const nextKeys = new Set(snapshot.map(([, , key]) => key));
			const keysUnchanged =
				publishedKeys.size === nextKeys.size && [...nextKeys].every((key) => publishedKeys.has(key));
			if (!keysUnchanged) {
				publishedKeys = nextKeys;
				setFilters((prev) => {
					const next = new Map<string, LensFilter>();
					for (const [, lens, key] of snapshot) {
						if (!next.has(key)) next.set(key, prev.get(key) ?? lensFilter(lens));
					}
					if (next.size === prev.size && [...next.keys()].every((key) => prev.has(key))) {
						return prev;
					}
					return next;
				});
			}
		};
		const schedule = () => {
			if (!frame) frame = requestAnimationFrame(publish);
		};

		const resize = new ResizeObserver((entries) => {
			for (const { target } of entries) {
				const el = target as HTMLElement;
				const lens = lensOf(el);
				if (lens) lenses.set(el, lens);
				else lenses.delete(el);
			}
			schedule();
		});
		// Mutations only mark a rescan; the query runs once per frame.
		const scan = () => {
			rescan = true;
			schedule();
		};
		const mutations = new MutationObserver((records) => {
			if (hasRelevantMutation(records, observed)) scan();
		});
		let observingBody = false;
		const syncBodyObserver = () => {
			const isGlass = root.dataset.style === "glass";
			if (isGlass && !observingBody) {
				mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "data-glass"] });
				observingBody = true;
			} else if (!isGlass && observingBody) {
				mutations.disconnect();
				observingBody = false;
			}
			scan();
		};
		const style = new MutationObserver(syncBodyObserver);
		style.observe(root, { attributes: true, attributeFilter: ["data-style"] });
		syncBodyObserver();

		return () => {
			mutations.disconnect();
			style.disconnect();
			resize.disconnect();
			if (frame) cancelAnimationFrame(frame);
			delete root.dataset.refract;
			for (const el of applied) {
				if (el.isConnected) syncLensStyle(el, null);
			}
			applied.clear();
		};
	}, []);

	// Point each surface at its filter once that filter has rendered.
	useEffect(() => {
		const applied = appliedRef.current;
		for (const el of applied) {
			const key = wanted.get(el);
			if (key === undefined || !filters.has(key)) {
				if (el.isConnected) syncLensStyle(el, null);
				applied.delete(el);
			}
		}
		for (const [el, key] of wanted) {
			if (!filters.has(key)) continue;
			syncLensStyle(el, `url(#${GLASS_LENS_ID_PREFIX}${key})`);
			applied.add(el);
		}
	}, [wanted, filters]);

	return (
		<svg aria-hidden width="0" height="0" style={{ position: "absolute" }} colorInterpolationFilters="sRGB">
			{[...filters].map(([key, { lens, href, highlight }]) => (
				<filter key={key} id={`${GLASS_LENS_ID_PREFIX}${key}`} filterUnits="objectBoundingBox" x="0" y="0" width="1" height="1">
					<feImage href={href} preserveAspectRatio="none" result="map" />
					<feDisplacementMap in="SourceGraphic" in2="map" scale={lens.scale} xChannelSelector="R" yChannelSelector="G" result="bent" />
					{/* The highlight arc, scaled by the theme's strength
					    (flood-opacity, set in app/glass.css), laid over the
					    bent backdrop. */}
					<feImage href={highlight} preserveAspectRatio="none" result="arc" />
					<feFlood className="lh-glass-specular" floodColor="white" result="light" />
					<feComposite in="light" in2="arc" operator="in" result="lit" />
					<feComposite in="lit" in2="bent" operator="over" />
				</filter>
			))}
		</svg>
	);
}
