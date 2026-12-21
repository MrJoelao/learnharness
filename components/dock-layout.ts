import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { pluginQuestionOccurrenceKey } from "@/src/core";
import { usePlugins } from "./plugins";
import { useAppearance } from "@/components/settings/appearance";
import { dockStateKey } from "@/components/dock-state-key";
import { useDockHeight, type DockHeightRefs } from "@/components/dock-height";
import { createDockMorph, createDockWidthMorph } from "@/components/dock-morph";
import { dockContainerMax, layoutFontKey, questionCardGeometry, rootRem, type QuestionLayout } from "@/components/question-layout";
import type { Mutes } from "./dock-scroll";
import type { PluginProblemDockProps } from "./plugin-problem-dock";
import type { PluginQuestionDraft } from "./session-core";
import type { PluginQuestionSnapshot } from "@/src/core";

/** useLayoutEffect that is silent during SSR (client components still render on the server in Next). */
export const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** The plan marginalia's geometry (owner, plan-placement round): MARGIN_GAP from
 *  the DOCK container's edge and the column's right edge; MARGIN_MIN_W is the
 *  fade floor below which it fades out instead of popping away. */
export const MARGIN_GAP = 16;
export const MARGIN_MIN_W = 220;
/** The dock overlay's gradient band (h-24) — part of the reserved tail. */
const GRADIENT_H = 96;

/** Whether a dock height is offered to the transcript's spacer: growth always;
 *  a shrink only in composer mode, or once after a practice send folds the dock. */
export function acceptsReserveOffer(next: number, reserve: number, ownsDock: boolean, releasing: boolean): boolean {
	return next > reserve + 0.5 || !ownsDock || releasing;
}

/** The geometry-mute's growth rule: a reserve GROWTH while a question is pending
 *  is the dock stretching, so the fold machine ignores scroll events for the mute
 *  window after. Shrinks never stamp (that self-muted the at-bottom re-expand). */
export function shouldStampGeometryMute(nextH: number, prevH: number, pending: boolean): boolean {
	return pending && nextH > prevH + 1;
}

/** The dock block's live width (ResizeObserver: window resize, sidebar toggle,
 *  scrollbar appearance, rewrap) and the root font size. A width change stamps
 *  the geometry mute; height changes stamp at the reserve offer instead. */
export function useBlockWidth(blockRef: RefObject<HTMLElement | null>, mutes: { current: Mutes }) {
	const [blockW, setBlockW] = useState(0);
	const [rem, setRem] = useState(16);
	const blockWRef = useRef(0);
	useIsoLayoutEffect(() => {
		const block = blockRef.current;
		if (!block) return;
		const measure = () => {
			setRem(rootRem(block.ownerDocument));
			const next = Math.round(block.offsetWidth);
			if (Math.abs(next - blockWRef.current) <= 1) return;
			blockWRef.current = next;
			setBlockW(next);
			mutes.current.geometryAt = Date.now();
		};
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(block);
		return () => ro.disconnect();
	}, [blockRef, mutes]);
	return { blockW, rem };
}

interface RendererEntry<V> { pluginId: string; renderer: { id: string; supportedContractVersions: readonly V[] } }
interface RendererSource<V> { pluginId: string; typeId: string; contractVersion: V }

function findRegistration<V, E extends RendererEntry<V>>(entries: readonly E[] | undefined, source: RendererSource<V> | undefined): E | undefined {
	return source && entries?.find((entry) => entry.pluginId === source.pluginId && entry.renderer.id === source.typeId && entry.renderer.supportedContractVersions.includes(source.contractVersion));
}

interface DockPluginSources {
	chatId: string;
	mode: string;
	pluginQuestion?: PluginQuestionSnapshot;
	pluginDraft?: PluginQuestionDraft;
	unreadablePlugin: boolean;
	hasPending: boolean;
	pluginPractice?: Omit<PluginProblemDockProps, "expanded" | "onExpand">;
	pluginAvailable: boolean;
}

/** The plugin editor's registration and its one content-width hint. The offer is
 *  keyed to its owner, so the previous editor's width is rejected during render
 *  even before its cleanup runs. */
export function useDockPluginWidth(s: DockPluginSources) {
	const { snapshot: plugins } = usePlugins();
	const questionSource = s.pluginQuestion && s.pluginDraft ? s.pluginQuestion : undefined;
	const problemSource = !questionSource && !s.unreadablePlugin && !s.hasPending ? s.pluginPractice?.snapshot : undefined;
	const questionRegistration = findRegistration(plugins.questionRenderers, questionSource);
	const problemRegistration = findRegistration(plugins.problemRenderers, problemSource);
	const occurrence = questionSource?.occurrence ?? (problemSource ? s.pluginPractice?.occurrence : undefined);
	const pluginWidthKey = occurrence ? pluginQuestionOccurrenceKey(occurrence) : undefined;
	const owner = useMemo(() => ({ chatId: s.chatId, mode: s.mode, pluginWidthKey, questionRegistration, problemRegistration }), [s.chatId, s.mode, pluginWidthKey, questionRegistration, problemRegistration]);
	const [offer, setOffer] = useState<{ owner: object; width: number } | null>(null);
	const report = useCallback((width: number | undefined) => {
		setOffer((previous) => width === undefined
			? (previous?.owner === owner ? null : previous)
			: { owner, width });
	}, [owner]);
	const available = questionSource ? s.pluginAvailable : problemSource && s.pluginPractice?.available;
	const offeredWidth = available && offer?.owner === owner ? offer.width : null;
	return { questionRegistration, problemRegistration, report, offeredWidth };
}

/** The dock's width state: the question card's adapted width (native layout
 *  solve or the plugin's hint, only while open), the dock container width, and
 *  the plan marginalia's right flank. */
export function useDockWidths({ blockW, rem, adaptive, adaptPlugin, offeredWidth, expanded, revealPending }: {
	blockW: number; rem: number; adaptive: boolean; adaptPlugin: boolean; offeredWidth: number | null; expanded: boolean; revealPending: boolean;
}) {
	const { appearance, activeTheme } = useAppearance();
	const containerMax = dockContainerMax(blockW, rem, appearance.transcriptMaxWidth);
	const fontKey = layoutFontKey(appearance, activeTheme);
	const geometry = questionCardGeometry(rem);
	const layoutRequest = useMemo(
		() => (adaptive && blockW > 0
			? { available: Math.max(containerMax - geometry.chrome, 0), base: geometry.base, floor: geometry.floor, key: fontKey }
			: null),
		[adaptive, blockW, containerMax, fontKey, geometry.chrome, geometry.base, geometry.floor],
	);
	const [questionLayout, setQuestionLayout] = useState<QuestionLayout | null>(null);
	const nativeW = adaptive && questionLayout ? questionLayout.width + geometry.chrome : 0;
	// Both plugin docks inset the plugin content with px-4, inside the outer
	// dock's own gutters and card borders. Cap extra widening, not the base.
	const pluginW = adaptPlugin && offeredWidth !== null ? Math.min(containerMax, offeredWidth + geometry.chrome + 2 * rem) : 0;
	const preferredW = Math.max(nativeW, pluginW);
	const adaptedW = expanded && !revealPending && preferredW > geometry.container ? preferredW : null;
	const dockW = Math.min(adaptedW ?? geometry.container, blockW || Infinity);
	const flankW = Math.round(blockW / 2 - dockW / 2 - 2 * MARGIN_GAP);
	return { adaptedW, dockW, flankW, layoutRequest, questionLayout, setQuestionLayout, baseW: geometry.container };
}

/** The reserve grows immediately, but never shrinks while a question or practice
 *  problem owns the dock (shrinking flow space could pin a nearby learner back to
 *  the bottom). Growth stamps the geometry mute at the source. */
export function useDockReserve({ onReserve, ownsDockRef, releaseReserveRef, mutes }: {
	onReserve: (h: number) => void;
	ownsDockRef: { readonly current: boolean };
	releaseReserveRef: { current: boolean };
	mutes: { current: Mutes };
}) {
	const reserveRef = useRef(0);
	return useCallback((blockH: number) => {
		const next = blockH + GRADIENT_H;
		if (!acceptsReserveOffer(next, reserveRef.current, ownsDockRef.current, releaseReserveRef.current)) return;
		if (next < reserveRef.current) releaseReserveRef.current = false;
		if (shouldStampGeometryMute(next, reserveRef.current, ownsDockRef.current)) mutes.current.geometryAt = Date.now();
		reserveRef.current = next;
		onReserve(next);
	}, [onReserve, ownsDockRef, releaseReserveRef, mutes]);
}

function fadeDurationMs(el: Element): number {
	// 160ms at the Default style's 150ms --lh-duration; other styles scale it.
	const token = getComputedStyle(el).getPropertyValue("--lh-duration").trim();
	const tokenMs = token.endsWith("ms") ? parseFloat(token) : parseFloat(token) * 1000;
	return Number.isFinite(tokenMs) ? (160 * tokenMs) / 150 : 160;
}

/** The fold's CONTENT fade: a WAAPI fade/rise on the toggle — no remount, so the
 *  question form's state survives. */
function useFoldFade(contentRef: RefObject<HTMLElement | null>, expanded: boolean) {
	const prevExpandedRef = useRef(expanded);
	useIsoLayoutEffect(() => {
		if (prevExpandedRef.current === expanded) return;
		prevExpandedRef.current = expanded;
		const el = contentRef.current;
		el?.animate(
			[{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "translateY(0)" }],
			{ duration: fadeDurationMs(el), easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
		);
	}, [expanded, contentRef]);
}

/** The dock's vertical sizing: the height budget (scrolling body, toolbar fixed),
 *  the WAAPI shell height morph on variant changes (typing growth never animates),
 *  the content fade, and the width morph AFTER the height morph measured its
 *  natural target. Effect order is load-bearing: the height hook measures before
 *  the morph effects run. */
export function useDockSizing({ refs, scrollRef, mode, layoutKind, ownsDock, expanded, adaptedW, baseW, offer }: {
	refs: Omit<DockHeightRefs, "scrollRef"> & { dockRef: RefObject<HTMLDivElement | null> };
	scrollRef: RefObject<HTMLElement | null>;
	mode: string;
	layoutKind: string;
	ownsDock: boolean;
	expanded: boolean;
	adaptedW: number | null;
	baseW: number;
	offer: (blockH: number) => void;
}) {
	const [sbInset, setSbInset] = useState(0);
	const stateKey = dockStateKey(mode, ownsDock, expanded);
	const heightMorphRef = useRef<ReturnType<typeof createDockMorph> | null>(null);
	if (!heightMorphRef.current) heightMorphRef.current = createDockMorph();
	const widthMorphRef = useRef<ReturnType<typeof createDockWidthMorph> | null>(null);
	if (!widthMorphRef.current) widthMorphRef.current = createDockWidthMorph();
	useIsoLayoutEffect(() => () => widthMorphRef.current?.dispose(), []);
	useIsoLayoutEffect(() => () => heightMorphRef.current?.dispose(), []);
	const retargetOpening = useCallback(() => heightMorphRef.current?.retarget(stateKey), [stateKey]);
	// Mid-width-morph block heights are not settled; the morph's finish offers the natural height.
	const offerSettled = useCallback((blockH: number) => {
		if (!widthMorphRef.current?.animating()) offer(blockH);
	}, [offer]);
	useDockHeight({
		...refs, scrollRef,
		// The two-column row replaces the question scroll area as the height-variable region.
		expanded, enabled: ownsDock, mode: `${mode}:${layoutKind}`, onScrollbarInset: setSbInset, onHeight: offerSettled,
		onLayout: retargetOpening,
	});
	const measureBlock = () => {
		const block = refs.blockRef.current;
		if (block) offer(block.getBoundingClientRect().height);
	};
	useFoldFade(refs.contentRef, expanded);
	useIsoLayoutEffect(() => {
		const el = refs.shellRef.current;
		if (el) heightMorphRef.current?.layout(el, stateKey, ownsDock && expanded, measureBlock);
	});
	useIsoLayoutEffect(() => {
		const el = refs.dockRef.current;
		if (el) widthMorphRef.current?.layout(el, adaptedW ?? baseW, measureBlock);
	});
	return sbInset;
}
