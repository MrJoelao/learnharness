"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CopyIcon } from "lucide-react";
import type { Components } from "streamdown";
import { MessageResponse, streamdownPlugins } from "@/components/ai-elements/message";
import { uncachedMarkdownCode } from "@/components/code-highlighting";
import { copyText, MarkdownCode, MarkdownDisplayOnlyContext, mdComponents } from "@/components/md-blocks";
import { readmeRehypePlugins } from "@/components/passive-markdown";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DocumentSearch, findMatches, highlightDocumentMatch, type TextMatch } from "./document-search";
import { ReaderError, ReaderToolbar } from "./reader-chrome";
import type { LocalDocument } from "./document-tabs";
import styles from "./text-reader.module.css";

type TextState = { kind: "loading" } | { kind: "ready"; text: string } | { kind: "error" };
type ReadingMode = "reading" | "source";

function useTextFile(file: File) {
	const [state, setState] = useState<TextState>({ kind: "loading" });
	useEffect(() => {
		let disposed = false;
		void (async () => {
			try {
				const bytes = new Uint8Array(await file.arrayBuffer());
				const encoding = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le"
					: bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : "utf-8";
				const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
				if (!disposed) setState(text.includes("\0") ? { kind: "error" } : { kind: "ready", text });
			} catch {
				if (!disposed) setState({ kind: "error" });
			}
		})();
		return () => { disposed = true; };
	}, [file]);
	return state;
}

function MarkdownImage({ file, source, alt = "" }: { file: File; source?: string; alt?: string }) {
	const external = source && /^https:\/\//i.test(source) ? source : undefined;
	const [local, setLocal] = useState<string>();
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		if (!source || external) return;
		let disposed = false;
		let url: string | undefined;
		void (async () => {
			try {
				const image = await window.lh?.readDocumentImage?.(file, source);
				if (!image || disposed) return;
				url = URL.createObjectURL(new Blob([image.bytes], { type: image.mime }));
				setLocal(url);
			} catch { /* Show the image's alt text when it cannot be loaded. */ }
		})();
		return () => {
			disposed = true;
			if (url) URL.revokeObjectURL(url);
		};
	}, [external, file, source]);
	const src = external ?? local;
	if (!src || failed) return <span className={styles.secondary}>{alt || "Image unavailable"}</span>;
	// eslint-disable-next-line @next/next/no-img-element -- local blob URLs must stay in the selected document's renderer
	return <img src={src} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer" className="max-w-full" onError={() => setFailed(true)} />;
}

function MarkdownReading({ file, text }: { file: File; text: string }) {
	const components: Components = useMemo(() => ({
		...mdComponents,
		code: (props) => <MarkdownCode {...props} passive />,
		a: ({ href, children }) => href
			? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
			: <>{children}</>,
		img: ({ src, alt }) => <MarkdownImage file={file} source={typeof src === "string" ? src : undefined} alt={alt} />,
	}), [file]);

	return (
		<MarkdownDisplayOnlyContext.Provider value={true}>
			<MessageResponse
				components={components}
				rehypePlugins={readmeRehypePlugins}
				plugins={{ ...streamdownPlugins, code: uncachedMarkdownCode }}
				controls={false}
				urlTransform={(url, attr) => attr === "href" ? (/^https:\/\//i.test(url) ? url : undefined) : attr === "src" ? url : undefined}
			>
				{text}
			</MessageResponse>
		</MarkdownDisplayOnlyContext.Provider>
	);
}

const latexSyntax = /(%[^\r\n]*|\\(?:[a-zA-Z@]+|[^\r\n])|[$&#_^{}])/g;

function LatexSource({ text }: { text: string }) {
	return text.split(latexSyntax).map((part, i) => {
		if (i % 2 === 0) return part;
		const style = part.startsWith("%") ? cn("italic", styles.secondary)
			: part.startsWith("\\") ? cn("font-semibold", styles.command) : styles.secondary;
		return <span key={i} className={style}>{part}</span>;
	});
}

function sourceRange(root: Node, match: TextMatch) {
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	let offset = 0;
	let range: Range | undefined;
	while (walker.nextNode()) {
		const node = walker.currentNode;
		const end = offset + (node.textContent?.length ?? 0);
		if (!range && end > match.start) {
			range = document.createRange();
			range.setStart(node, match.start - offset);
		}
		if (range && end >= match.end) {
			range.setEnd(node, match.end - offset);
			return range;
		}
		offset = end;
	}
}

function TextContents({ item, text, active, sidebarToggle }: {
	item: LocalDocument;
	text: string;
	active: boolean;
	sidebarToggle: ReactNode;
}) {
	const markdown = item.format === "md";
	const [mode, setMode] = useState<ReadingMode>(markdown ? "reading" : "source");
	const [query, setQuery] = useState("");
	const [result, setResult] = useState(0);
	const [copyStatus, setCopyStatus] = useState("");
	const matches = useMemo(() => findMatches(text, query), [text, query]);
	const match = matches[result];
	const search = useRef<HTMLInputElement>(null);
	const reading = useRef<HTMLDivElement>(null);
	const source = useRef<HTMLDivElement>(null);
	const pre = useRef<HTMLPreElement>(null);
	const position = useRef<number>(undefined);
	const lastMatch = useRef<TextMatch>(undefined);
	const readingMode = mode === "reading";

	useLayoutEffect(() => {
		const target = readingMode ? reading.current : source.current;
		if (target && position.current !== undefined) {
			target.scrollTop = position.current * (target.scrollHeight - target.clientHeight);
			position.current = undefined;
		}
	}, [readingMode]);

	useLayoutEffect(() => {
		if (!match || readingMode || !active || !pre.current) return;
		const range = sourceRange(pre.current, match);
		const viewport = source.current;
		if (!range || !viewport) return;
		if (lastMatch.current !== match) {
			lastMatch.current = match;
			const resultBox = range.getBoundingClientRect();
			const viewportBox = viewport.getBoundingClientRect();
			if (resultBox.top < viewportBox.top || resultBox.bottom > viewportBox.bottom) {
				viewport.scrollTop += resultBox.top - viewportBox.top - viewport.clientHeight / 3;
			}
		}
		return highlightDocumentMatch([range]);
	}, [active, match, readingMode]);

	function switchMode(next: ReadingMode) {
		if (next === mode) return;
		const viewport = readingMode ? reading.current : source.current;
		if (viewport && viewport.scrollHeight > viewport.clientHeight) {
			position.current = viewport.scrollTop / (viewport.scrollHeight - viewport.clientHeight);
		}
		setMode(next);
	}

	return <>
		<ReaderToolbar name={item.file.name} sidebarToggle={sidebarToggle}>
			{markdown && <div role="group" aria-label="Reading mode" className="flex items-center gap-1">
				{(["reading", "source"] as const).map((value) => (
					<Button key={value} type="button" size="sm" variant="ghost" aria-pressed={mode === value}
						className={cn("h-8", mode === value && "bg-accent text-accent-foreground")}
						onClick={() => switchMode(value)}>
						{value === "reading" ? "Reading" : "Source"}
					</Button>
				))}
			</div>}
			{!readingMode && <>
				{!markdown && <DocumentSearch
					input={search} query={query} current={result} total={matches.length}
					onQuery={(value) => { setQuery(value); setResult(0); }}
					onMove={(direction) => {
						if (matches.length) setResult((result + direction + matches.length) % matches.length);
					}}
				/>}
				<Button type="button" size="sm" variant="ghost" className="h-8" onClick={async () => {
					setCopyStatus(await copyText(text) ? "Text copied" : "Could not copy text");
				}}>
					<CopyIcon className="size-3.5" /> Copy
				</Button>
				{copyStatus && <output className="text-xs">{copyStatus}</output>}
			</>}
		</ReaderToolbar>
		{markdown && <div
			ref={reading}
			hidden={!readingMode}
			tabIndex={0}
			aria-label="Markdown reading view"
			className="min-h-0 flex-1 overflow-auto overscroll-contain px-4 py-6 md:px-8"
		>
			<article className={cn(styles.reading, "mx-auto max-w-3xl")}>
				<MarkdownReading file={item.file} text={text} />
			</article>
		</div>}
		<div
			ref={source}
			hidden={readingMode}
			tabIndex={0}
			aria-label="Document text"
			className="min-h-0 flex-1 overflow-auto overscroll-contain px-4 py-6 md:px-8"
		>
			<pre ref={pre} className="mx-auto max-w-4xl whitespace-pre-wrap wrap-anywhere font-mono text-sm leading-relaxed">
				{item.format === "tex" ? <LatexSource text={text} /> : text}
			</pre>
		</div>
	</>;
}

export default function TextReader({ item, active, sidebarToggle, onPick, onClose }: {
	item: LocalDocument;
	active: boolean;
	sidebarToggle: ReactNode;
	onPick: () => void;
	onClose: () => void;
}) {
	const state = useTextFile(item.file);
	if (state.kind === "ready") return <TextContents item={item} text={state.text} active={active} sidebarToggle={sidebarToggle} />;
	return <>
		<ReaderToolbar name={item.file.name} sidebarToggle={sidebarToggle} />
		{state.kind === "error"
			? <ReaderError message="Could not read this file. Check that the text is encoded as UTF-8 or UTF-16." onPick={onPick} onClose={onClose} />
			: <p role="status" className="m-auto p-6 text-sm text-muted-foreground">Opening file…</p>}
	</>;
}
