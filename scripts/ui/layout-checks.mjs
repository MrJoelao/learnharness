/* global document, getComputedStyle, innerWidth, innerHeight */
// Generic layout detectors for any Puppeteer page (host e2e and the plugin harness). Contract: docs/qa-kit.md.
// Each detector runs in the page and returns plain findings; none of them knows the app. Findings are heuristics:
// callers keep a known-issues list and fail only on findings that are not in it (see layoutKey).

/**
 * @typedef {{ kind: "horizontal-overflow" | "clipped-text" | "overlapping-controls" | "unreachable-control", label: string, detail: string }} LayoutFinding
 * `label` is a stable description of the offending element(s) (tag, test id, aria-label or leading text; generated ids are masked).
 */

export const LAYOUT_KINDS = ["horizontal-overflow", "clipped-text", "overlapping-controls", "unreachable-control"];

/** In-page library: every detector shares these helpers. Serialized into page.evaluate, so it must stay self-contained. */
function pageDetectors(kind, limit) {
	const INTERACTIVE = 'button, a[href], input:not([type="hidden"]), textarea, select, summary, [role="button"], [role="link"], [role="textbox"], [role="switch"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="radio"], [contenteditable="true"]';
	const mask = (s) => s.replace(/\b[a-z]+_[a-z0-9]{6,}_[a-z0-9]{6,}\b/g, "<id>").replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>");
	const label = (el) => {
		const tag = el.tagName.toLowerCase();
		const id = el.getAttribute("data-testid");
		if (id) return mask(`${tag}[${id}]`);
		const aria = el.getAttribute("aria-label");
		if (aria) return mask(`${tag}[aria:${aria.slice(0, 40)}]`);
		const text = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 30);
		return mask(text ? `${tag}"${text}"` : `${tag}${el.getAttribute("role") ? `[role:${el.getAttribute("role")}]` : ""}`);
	};
	const visible = (el) => {
		const r = el.getBoundingClientRect();
		if (r.width < 2 || r.height < 2) return false;
		for (let n = el; n; n = n.parentElement) {
			const s = getComputedStyle(n);
			if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0) return false;
			if (n.getAttribute("aria-hidden") === "true" || n.hasAttribute("inert")) return false;
		}
		return true;
	};
	const controls = () => [...document.querySelectorAll(INTERACTIVE)].filter(visible);
	const out = [];
	const push = (f) => { if (out.length < limit) out.push(f); };

	if (kind === "horizontal-overflow") {
		const root = document.scrollingElement || document.documentElement;
		if (root.scrollWidth > root.clientWidth + 1) {
			const wide = [...document.body.querySelectorAll("*")].find((e) => getComputedStyle(e).position !== "fixed" && e.getBoundingClientRect().right > root.clientWidth + 1 && visible(e));
			push({ kind, label: "page", detail: `scrollWidth ${root.scrollWidth} > clientWidth ${root.clientWidth}${wide ? `; first wide element ${label(wide)}` : ""}` });
		}
	}

	if (kind === "clipped-text") {
		const candidates = [...document.querySelectorAll(`${INTERACTIVE}, h1, h2, h3, h4, h5, h6, label`)].filter(visible);
		for (const el of candidates) {
			const s = getComputedStyle(el);
			const clipsX = ["hidden", "clip"].includes(s.overflowX);
			if (!clipsX || s.textOverflow === "ellipsis" || el.scrollWidth <= el.clientWidth + 1) continue;
			if (!(el.textContent || "").trim()) continue;
			push({ kind, label: label(el), detail: `scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth} without text-overflow: ellipsis` });
		}
	}

	if (kind === "overlapping-controls") {
		const list = controls().slice(0, 400);
		const rects = list.map((el) => el.getBoundingClientRect());
		const inViewport = (r) => r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
		for (let i = 0; i < list.length; i++) {
			for (let j = i + 1; j < list.length; j++) {
				const a = list[i], b = list[j], ra = rects[i], rb = rects[j];
				if (a.contains(b) || b.contains(a)) continue;
				const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
				const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
				if (w < 2 || h < 2 || !inViewport(ra) || !inViewport(rb)) continue;
				// Only a real overlap: the point in the middle of the intersection belongs to one of the two (not to a dialog or scrim above both).
				const cx = Math.max(ra.left, rb.left) + w / 2, cy = Math.max(ra.top, rb.top) + h / 2;
				const top = document.elementFromPoint(cx, cy);
				if (!top || !(a.contains(top) || b.contains(top))) continue;
				push({ kind, label: [label(a), label(b)].sort().join(" x "), detail: `${Math.round(w)}x${Math.round(h)}px intersection` });
			}
		}
	}

	if (kind === "unreachable-control") {
		const hiddenOverflow = (v) => v === "hidden" || v === "clip";
		const rootStyle = getComputedStyle(document.documentElement), bodyStyle = getComputedStyle(document.body);
		const rootClipsX = hiddenOverflow(rootStyle.overflowX) || hiddenOverflow(bodyStyle.overflowX);
		const rootClipsY = hiddenOverflow(rootStyle.overflowY) || hiddenOverflow(bodyStyle.overflowY);
		for (const el of controls()) {
			const r = el.getBoundingClientRect();
			const outside = r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight;
			if (!outside) continue;
			let reason = "";
			if (r.right <= 0 || r.bottom <= 0) {
				let originRight = r.right, originBottom = r.bottom;
				for (let n = el.parentElement; n; n = n.parentElement) {
					const style = getComputedStyle(n);
					if (n === document.scrollingElement || ["auto", "scroll"].includes(style.overflowX)) originRight += n.scrollLeft;
					if (n === document.scrollingElement || ["auto", "scroll"].includes(style.overflowY)) originBottom += n.scrollTop;
				}
				if (originRight <= 0 || originBottom <= 0) reason = "above or left of the page origin; it cannot be scrolled to";
			} else if (r.left >= innerWidth && rootClipsX) reason = "right of the viewport and the page does not scroll horizontally";
			else if (r.top >= innerHeight && rootClipsY) reason = "below the viewport and the page does not scroll vertically";
			// Walk up the clipping ancestors. Content past the start edge of any of them is lost; content past the end edge is
			// reachable when a closer ancestor scrolls that axis (its position is then no longer comparable with outer boxes).
			let scrollsX = false, scrollsY = false;
			for (let n = el.parentElement; n && n !== document.body && !reason; n = n.parentElement) {
				const s = getComputedStyle(n);
				if (getComputedStyle(el).position === "fixed") break;
				const nr = n.getBoundingClientRect();
				const clipsX = hiddenOverflow(s.overflowX), clipsY = hiddenOverflow(s.overflowY);
				const ownScrollX = ["auto", "scroll"].includes(s.overflowX), ownScrollY = ["auto", "scroll"].includes(s.overflowY);
				if ((clipsX || (ownScrollX && n.scrollLeft === 0)) && r.right <= nr.left) reason = `left of ${label(n)}, which cannot scroll there`;
				else if ((clipsY || (ownScrollY && n.scrollTop === 0)) && r.bottom <= nr.top) reason = `above ${label(n)}, which cannot scroll there`;
				else if (clipsX && !scrollsX && r.left >= nr.right) reason = `right of ${label(n)}, which clips overflow`;
				else if (clipsY && !scrollsY && r.top >= nr.bottom) reason = `below ${label(n)}, which clips overflow`;
				scrollsX ||= ownScrollX;
				scrollsY ||= ownScrollY;
			}
			if (!reason && getComputedStyle(el).position === "fixed") reason = "fixed element outside the viewport";
			if (reason) push({ kind, label: label(el), detail: reason });
		}
	}
	return out;
}

/** @param {import("puppeteer-core").Page} page @param {typeof LAYOUT_KINDS[number]} kind @param {number} [limit] @returns {Promise<LayoutFinding[]>} */
const detect = (page, kind, limit = 25) => page.evaluate(pageDetectors, kind, limit);

/** Page scrolls horizontally (document.scrollingElement.scrollWidth > clientWidth). */
export const findHorizontalOverflow = (page, limit) => detect(page, "horizontal-overflow", limit);
/** Interactive or heading elements that clip their text (overflow hidden, content wider than box, no ellipsis). */
export const findClippedText = (page, limit) => detect(page, "clipped-text", limit);
/** Visible interactive elements whose boxes intersect (neither contains the other, and the intersection is not covered by something else). */
export const findOverlappingControls = (page, limit) => detect(page, "overlapping-controls", limit);
/** Visible interactive elements fully outside the viewport that scrolling cannot bring into view. */
export const findUnreachableControls = (page, limit) => detect(page, "unreachable-control", limit);

/** Run every detector. @param {import("puppeteer-core").Page} page @param {{ limit?: number }} [options] @returns {Promise<LayoutFinding[]>} */
export async function runLayoutChecks(page, { limit } = {}) {
	return (await Promise.all(LAYOUT_KINDS.map((kind) => detect(page, kind, limit)))).flat();
}

/** Stable identity of a finding on a surface, for known-issue lists. Dimensions are left out so a resize does not look new. */
export const layoutKey = (surface, viewport, finding) => `${surface} @${viewport} | ${finding.kind} | ${finding.label}`;
