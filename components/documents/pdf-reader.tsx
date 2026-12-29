"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeftIcon, ChevronRightIcon, MinusIcon, PlusIcon } from "lucide-react";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { getDocument, PermissionFlag, TextLayer } from "@/components/pdf-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DocumentSearch, findMatches, highlightDocumentMatch, type TextMatch } from "./document-search";
import { ReaderError, ReaderToolbar } from "./reader-chrome";
import type { LocalDocument } from "./document-tabs";
import styles from "./pdf-reader.module.css";

type PdfState =
	| { kind: "loading" }
	| { kind: "ready"; pdf: PDFDocumentProxy }
	| { kind: "error"; message: string };

type PdfMatch = TextMatch & { page: number };
type PageText = Awaited<ReturnType<PDFPageProxy["getTextContent"]>>;

function pageText(content: PageText) {
	return content.items.flatMap((item) => "str" in item ? [item.str, item.hasEOL ? "\n" : ""] : []).join("");
}

function usePdf(file: File) {
	const [state, setState] = useState<PdfState>({ kind: "loading" });
	useEffect(() => {
		const url = URL.createObjectURL(file);
		const assets = new URL("/api/pdf-assets/", location.origin).href;
		const task = getDocument({
			url,
			cMapUrl: assets + "cmaps/",
			standardFontDataUrl: assets + "standard_fonts/",
			wasmUrl: assets + "wasm/",
		});
		let disposed = false;
		void (async () => {
			try {
				const pdf = await task.promise;
				const permissions = await pdf.getPermissions();
				if (disposed) return;
				setState(permissions && !permissions.has(PermissionFlag.COPY)
					? { kind: "error", message: "This PDF is protected against copying." }
					: { kind: "ready", pdf });
			} catch (error) {
				if (disposed) return;
				setState({
					kind: "error",
					message: error instanceof Error && error.name === "PasswordException"
						? "This PDF is password-protected."
						: "Could not read the PDF. The file may be damaged or unreadable.",
				});
			}
		})();
		return () => {
			disposed = true;
			void task.destroy().catch(() => undefined).finally(() => URL.revokeObjectURL(url));
		};
	}, [file]);
	return state;
}

function usePdfIndex(pdf: PDFDocumentProxy, requested: boolean) {
	const [index, setIndex] = useState<{ pages: string[]; incomplete: boolean }>();
	useEffect(() => {
		if (!requested) return;
		let disposed = false;
		void (async () => {
			const pages: string[] = [];
			let incomplete = false;
			for (let page = 1; page <= pdf.numPages && !disposed; page++) {
				try {
					pages.push(pageText(await (await pdf.getPage(page)).getTextContent()));
				} catch {
					pages.push("");
					incomplete = true;
				}
			}
			if (!disposed) setIndex({ pages, incomplete });
		})();
		return () => { disposed = true; };
	}, [pdf, requested]);
	return index;
}

function PdfPage({ pdf, page, zoom, match, active, onPick, onClose, onRendered }: {
	pdf: PDFDocumentProxy;
	page: number;
	zoom: number;
	match: PdfMatch | undefined;
	onRendered: () => void;
	active: boolean;
	onPick: () => void;
	onClose: () => void;
}) {
	const surface = useRef<HTMLDivElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const layer = useRef<HTMLDivElement>(null);
	const lastMatch = useRef<PdfMatch>(undefined);
	const [rendered, setRendered] = useState<{ content: PageText; layer: TextLayer }>();
	const [failed, setFailed] = useState(false);

	useEffect(() => {
		const sheet = surface.current;
		const bitmap = canvas.current;
		const text = layer.current;
		if (!sheet || !bitmap || !text) return;
		let disposed = false;
		let rendering: RenderTask | undefined;
		let textLayer: TextLayer | undefined;
		void (async () => {
			try {
				const source = await pdf.getPage(page);
				if (disposed) return;
				const viewport = source.getViewport({ scale: zoom / 100 });
				const density = Math.min(window.devicePixelRatio || 1, Math.sqrt(16_000_000 / (viewport.width * viewport.height)));
				sheet.style.width = `${viewport.width}px`;
				sheet.style.height = `${viewport.height}px`;
				sheet.style.setProperty("--total-scale-factor", String(viewport.scale * source.userUnit));
				bitmap.width = Math.ceil(viewport.width * density);
				bitmap.height = Math.ceil(viewport.height * density);
				rendering = source.render({ canvas: bitmap, viewport, transform: [density, 0, 0, density, 0, 0] });
				const [, content] = await Promise.all([rendering.promise, source.getTextContent()]);
				if (disposed) return;
				textLayer = new TextLayer({ textContentSource: content, container: text, viewport });
				await textLayer.render();
				if (!disposed) setRendered({ content, layer: textLayer });
			} catch {
				if (!disposed) setFailed(true);
			}
		})();
		return () => {
			disposed = true;
			rendering?.cancel();
			textLayer?.cancel();
			text.replaceChildren();
			bitmap.width = 0;
			bitmap.height = 0;
		};
	}, [pdf, page, zoom]);

	useLayoutEffect(() => {
		if (!rendered || !match || match.page !== page || !active) return;
		let offset = 0;
		let index = 0;
		const ranges: Range[] = [];
		for (const item of rendered.content.items) {
			if (!("str" in item)) continue;
			const node = rendered.layer.textDivs[index++]?.firstChild;
			const end = offset + item.str.length;
			if (node && offset < match.end && end > match.start && end > offset) {
				const range = document.createRange();
				range.setStart(node, Math.max(0, match.start - offset));
				range.setEnd(node, Math.min(end, match.end) - offset);
				ranges.push(range);
			}
			offset = end + Number(item.hasEOL);
		}
		if (lastMatch.current !== match) {
			lastMatch.current = match;
			ranges[0]?.startContainer.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" });
		}
		return highlightDocumentMatch(ranges);
	}, [active, match, page, rendered]);

	useLayoutEffect(() => { if (rendered && active) onRendered(); }, [rendered, active, onRendered]);

	if (failed) return <ReaderError message="Could not display this PDF page." onPick={onPick} onClose={onClose} />;
	return (
		<figure className="mx-auto w-max min-w-0">
			{!rendered && <p role="status" className="p-3 text-center text-sm text-muted-foreground">Loading page…</p>}
			{rendered && !pageText(rendered.content).trim() && (
				<figcaption className="max-w-80 pb-3 text-sm">
					This page has no selectable text. You can view it, but search and copy are unavailable on this page.
				</figcaption>
			)}
			<div ref={surface} className={styles.sheet} style={{ visibility: rendered ? "visible" : "hidden" }}>
				<canvas ref={canvas} aria-hidden="true" />
				<div ref={layer} className={`textLayer ${styles.text}`} aria-label={`Text on page ${page}`} />
			</div>

		</figure>
	);
}

function PdfControls({ pdf, item, active, sidebarToggle, onPick, onClose }: {
	pdf: PDFDocumentProxy;
	item: LocalDocument;
	active: boolean;
	sidebarToggle: ReactNode;
	onPick: () => void;
	onClose: () => void;
}) {
	const [page, setPage] = useState(1);
	const [pageDraft, setPageDraft] = useState<string>();
	const [zoom, setZoom] = useState(100);
	const [query, setQuery] = useState("");
	const [result, setResult] = useState(0);
	const [indexRequested, setIndexRequested] = useState(false);
	const [matched, setMatched] = useState(false);
	const search = useRef<HTMLInputElement>(null);
	const scroll = useRef<HTMLDivElement>(null);
	const zoomAnchor = useRef<{ page: number; left: number; top: number }>(undefined);
	const index = usePdfIndex(pdf, indexRequested);
	const matches = useMemo(() => index?.pages.flatMap((text, i) =>
		findMatches(text, query).map((match) => ({ ...match, page: i + 1 })),
	) ?? [], [index, query]);
	const selected = matches[result];
	const displayedPage = matched && selected ? selected.page : page;

	useLayoutEffect(() => {
		zoomAnchor.current = undefined;
		scroll.current?.scrollTo(0, 0);
	}, [displayedPage]);

	const restoreZoomAnchor = useCallback(() => {
		const anchor = zoomAnchor.current;
		if (!anchor || anchor.page !== displayedPage) return;
		scroll.current?.scrollTo(anchor.left * zoom, anchor.top * zoom);
		zoomAnchor.current = undefined;
	}, [displayedPage, zoom]);

	function changeZoom(next: number) {
		const viewport = scroll.current;
		if (next === zoom || !viewport) return;
		zoomAnchor.current ??= { page: displayedPage, top: viewport.scrollTop / zoom, left: viewport.scrollLeft / zoom };
		setZoom(next);
	}

	function goTo(next: number) {
		setPage(Math.max(1, Math.min(pdf.numPages, next)));
		setPageDraft(undefined);
		setMatched(false);
	}

	return <>
		<ReaderToolbar name={item.file.name} sidebarToggle={sidebarToggle}>
			<div role="group" aria-label="Page" className="flex items-center gap-1">
				<Button type="button" size="icon-xs" variant="ghost" aria-label="Previous page" title="Previous page" disabled={displayedPage <= 1} onClick={() => goTo(displayedPage - 1)}><ChevronLeftIcon /></Button>
				<form onSubmit={(event) => {
					event.preventDefault();
					const next = Number(pageDraft);
					if (pageDraft?.trim() && Number.isSafeInteger(next)) goTo(next);
					else setPageDraft(undefined);
				}}>
					<Input
						aria-label="Go to page"
						className="lh-field h-8 w-12 px-1 text-center text-xs tabular-nums md:text-xs"
						inputMode="numeric"
						value={pageDraft ?? displayedPage}
						onChange={(event) => setPageDraft(event.target.value)}
						onBlur={() => setPageDraft(undefined)}
					/>
				</form>
				<span className="text-xs tabular-nums">/ {pdf.numPages}</span>
				<Button type="button" size="icon-xs" variant="ghost" aria-label="Next page" title="Next page" disabled={displayedPage >= pdf.numPages} onClick={() => goTo(displayedPage + 1)}><ChevronRightIcon /></Button>
			</div>
			<DocumentSearch
				input={search} query={query} current={result} total={matches.length}
				status={index ? (index.incomplete && !matches.length ? "Search incomplete" : undefined) : "Indexing…"}
				onQuery={(value) => {
					setPage(displayedPage);
					setQuery(value);
					setResult(0);
					setMatched(Boolean(value.trim()));
					if (value.trim()) setIndexRequested(true);
				}}
				onMove={(direction) => {
					if (!matches.length) return;
					setResult((result + direction + matches.length) % matches.length);
					setMatched(true);
				}}
			/>
			<div role="group" aria-label="Zoom" className="flex items-center gap-1">
				<Button type="button" size="icon-xs" variant="ghost" aria-label="Zoom out" title="Zoom out" disabled={zoom <= 50} onClick={() => changeZoom(zoom - 25)}><MinusIcon /></Button>
				<Button type="button" size="sm" variant="ghost" className="h-8 px-1 tabular-nums" aria-label={`Zoom ${zoom}%, reset to 100%`} onClick={() => changeZoom(100)}>{zoom}%</Button>
				<Button type="button" size="icon-xs" variant="ghost" aria-label="Zoom in" title="Zoom in" disabled={zoom >= 250} onClick={() => changeZoom(zoom + 25)}><PlusIcon /></Button>
			</div>
		</ReaderToolbar>
		<div ref={scroll} tabIndex={0} aria-label="PDF page" className="min-h-0 flex-1 overflow-auto overscroll-contain bg-muted/40 p-4 md:p-6">
			<PdfPage key={`${displayedPage}:${zoom}`} pdf={pdf} page={displayedPage} zoom={zoom} onRendered={restoreZoomAnchor} match={matched ? selected : undefined} active={active} onPick={onPick} onClose={onClose} />
		</div>
	</>;
}

export default function PdfReader(props: {
	item: LocalDocument;
	active: boolean;
	sidebarToggle: ReactNode;
	onPick: () => void;
	onClose: () => void;
}) {
	const state = usePdf(props.item.file);
	if (state.kind === "ready") return <PdfControls pdf={state.pdf} {...props} />;
	return <>
		<ReaderToolbar name={props.item.file.name} sidebarToggle={props.sidebarToggle} />
		{state.kind === "error"
			? <ReaderError message={state.message} onPick={props.onPick} onClose={props.onClose} />
			: <p role="status" className="m-auto p-6 text-sm text-muted-foreground">Opening PDF…</p>}
	</>;
}
