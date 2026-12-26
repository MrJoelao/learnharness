"use client";

/**
 * Document-sourced sessions (issue #175) — the two UI pieces:
 *
 * - ChosenDocumentsList: the CREATION-stage removable chip list (home's teach
 *   composer). Triggering the picker lives in AttachFilesButton's menu.
 * - SourceDocumentsChips: the SESSION's read-only indicator (chat top bar).
 *
 * The files ride the CREATE request (start-session.ts builds the multipart
 * body); nothing is read in the browser.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { FileTextIcon, XIcon } from "lucide-react";
import { AnchoredPopover } from "@/components/anchored-popover";
import { countLines, equivalentPages, shouldSuggestTopicSplit, type SourceDocumentRef } from "@/src/core";

export interface DocumentMeasurement {
	name: string;
	pages?: number;
	lines?: number;
	nonblankLines?: number;
}

export interface HomeDocumentsContextValue {
	documents: File[];
	documentsRef: RefObject<File[]>;
	setDocuments: (next: File[]) => void;
	removeDocuments: (sent: readonly File[]) => void;
}

const HomeDocumentsContext = createContext<HomeDocumentsContextValue | null>(null);

/** Session-scoped in-memory holder for Home's attached `File` objects.
 *  Preserves actual `File` instances across in-app navigation without
 *  writing bytes or metadata to persistent storage or sync. */
export function HomeDocumentsProvider({ children }: { children: ReactNode }) {
	const [documents, setDocumentsState] = useState<File[]>([]);
	const documentsRef = useRef<File[]>([]);
	const setDocuments = useCallback((next: File[]) => {
		documentsRef.current = next;
		setDocumentsState(next);
	}, []);
	const removeDocuments = useCallback((sent: readonly File[]) => {
		if (sent.length === 0) return;
		const sentSet = new Set(sent);
		const next = documentsRef.current.filter((file) => !sentSet.has(file));
		if (next.length === documentsRef.current.length) return;
		documentsRef.current = next;
		setDocumentsState(next);
	}, []);
	const value = useMemo(
		() => ({ documents, documentsRef, setDocuments, removeDocuments }),
		[documents, setDocuments, removeDocuments],
	);
	return (
		<HomeDocumentsContext.Provider value={value}>
			{children}
		</HomeDocumentsContext.Provider>
	);
}

/** Reads Home's session-scoped documents when mounted under `HomeDocumentsProvider`,
 *  falling back to local state for isolated component renders. */
export function useHomeDocuments(): HomeDocumentsContextValue {
	const ctx = useContext(HomeDocumentsContext);
	const [localDocs, setLocalDocs] = useState<File[]>([]);
	const localRef = useRef<File[]>([]);
	const setLocal = useCallback((next: File[]) => {
		localRef.current = next;
		setLocalDocs(next);
	}, []);
	const removeLocal = useCallback((sent: readonly File[]) => {
		if (sent.length === 0) return;
		const sentSet = new Set(sent);
		const next = localRef.current.filter((file) => !sentSet.has(file));
		if (next.length === localRef.current.length) return;
		localRef.current = next;
		setLocalDocs(next);
	}, []);
	const fallback = useMemo(
		() => ({ documents: localDocs, documentsRef: localRef, setDocuments: setLocal, removeDocuments: removeLocal }),
		[localDocs, setLocal, removeLocal],
	);
	return ctx ?? fallback;
}

const PDF_EXT_RE = /\.pdf$/i;
const measurementCache = new WeakMap<File, DocumentMeasurement>();

function hasOnlyPdfDocs(docs: readonly DocumentMeasurement[]): boolean {
	return docs.length > 0 && docs.every((doc) => doc.pages !== undefined);
}

/** Human-readable volume label next to Split into topics. */
export function formatMeasuredVolumeLabel(docs: readonly DocumentMeasurement[]): string {
	let totalEq = 0;
	let totalPages = 0;
	for (const doc of docs) {
		totalEq += equivalentPages(doc) ?? 0;
		totalPages += doc.pages ?? 0;
	}
	if (hasOnlyPdfDocs(docs)) {
		return `${totalPages} ${totalPages === 1 ? "page" : "pages"}`;
	}
	const rounded = Math.max(1, Math.round(totalEq));
	return `${rounded} ${rounded === 1 ? "eq. p." : "eq. pp."}`;
}

/** Measure attached lesson documents: counts lines client-side for text/MD files
 *  and asks the lightweight stateless `/api/topic-split/measure` endpoint only for
 *  uncached PDFs. Cached per `File` object so removals never re-upload. */
export function useDocumentMeasurements(documents: readonly File[]) {
	const [measurements, setMeasurements] = useState<DocumentMeasurement[]>([]);
	const [measuring, setMeasuring] = useState(false);

	useEffect(() => {
		if (documents.length === 0) {
			setMeasurements((prev) => (prev.length === 0 ? prev : []));
			setMeasuring(false);
			return;
		}
		let cancelled = false;
		const controller = new AbortController();
		const missingText: File[] = [];
		const missingPdf: File[] = [];
		for (const file of documents) {
			if (measurementCache.has(file)) continue;
			if (PDF_EXT_RE.test(file.name)) missingPdf.push(file);
			else missingText.push(file);
		}
		const publish = () => {
			if (cancelled) return;
			setMeasurements(documents.map((file) => measurementCache.get(file) ?? { name: file.name }));
		};
		publish();
		if (missingText.length === 0 && missingPdf.length === 0) {
			setMeasuring(false);
			return;
		}
		setMeasuring(true);
		void (async () => {
			await Promise.all(
				missingText.map(async (file) => {
					try {
						const counts = countLines(await file.text());
						measurementCache.set(file, { name: file.name, ...counts });
					} catch {
						measurementCache.set(file, { name: file.name });
					}
				}),
			);
			publish();
			if (missingPdf.length > 0 && !cancelled) {
				try {
					const form = new FormData();
					for (const file of missingPdf) form.append("files", file);
					const res = await fetch("/api/topic-split/measure", {
						method: "POST",
						body: form,
						signal: controller.signal,
					});
					if (res.ok) {
						const data = await res.json() as { documents?: DocumentMeasurement[] };
						const list = Array.isArray(data.documents) ? data.documents : [];
						missingPdf.forEach((file, index) => {
							const measured = list[index];
							measurementCache.set(file, measured && measured.name === file.name ? measured : { name: file.name });
						});
					}
				} catch {
					// Keep ordinary Teach flow working if measurement fails or is aborted.
				}
			}
			if (!cancelled) {
				publish();
				setMeasuring(false);
			}
		})();
		return () => {
			cancelled = true;
			controller.abort();
		};
	}, [documents]);

	const suggested = shouldSuggestTopicSplit(measurements);
	const volumeLabel = suggested ? formatMeasuredVolumeLabel(measurements) : "";
	return { measurements, measuring, suggested, volumeLabel };
}

/** Compact flat attachment summary inside the composer bar: shows the latest
 *  file name + "+N" counter. Clicking opens an anchored list starting directly
 *  with the files and per-row remove buttons. */
export function ChosenDocumentsSummary({
	documents,
	onRemove,
	buttonRef,
	fallbackFocusRef,
	belowThresholdAction,
	disabled = false,
}: {
	documents: readonly File[];
	onRemove: (file: File) => void;
	buttonRef?: RefObject<HTMLButtonElement | null>;
	fallbackFocusRef?: RefObject<HTMLElement | null>;
	belowThresholdAction?: { label: string; onClick: () => void };
	disabled?: boolean;
}) {
	const ownButtonRef = useRef<HTMLButtonElement>(null);
	const triggerRef = buttonRef ?? ownButtonRef;
	const listRef = useRef<HTMLUListElement>(null);
	const [open, setOpen] = useState(false);

	useEffect(() => {
		if (documents.length === 0) setOpen(false);
	}, [documents.length]);

	if (documents.length === 0) return null;
	const latest = documents[documents.length - 1]!;
	const extra = documents.length - 1;
	const countNoun = documents.length === 1 ? "document" : "documents";

	const handleRemove = (index: number, file: File) => {
		const remaining = documents.length - 1;
		onRemove(file);
		if (remaining === 0) {
			setOpen(false);
			queueMicrotask(() => {
				fallbackFocusRef?.current?.focus({ preventScroll: true });
			});
			return;
		}
		const targetIndex = Math.min(index, remaining - 1);
		queueMicrotask(() => {
			const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>("button");
			buttons?.[targetIndex]?.focus({ preventScroll: true });
		});
	};

	return (
		<>
			<button
				ref={triggerRef}
				type="button"
				data-testid="chosen-documents-summary"
				aria-expanded={open}
				aria-haspopup="dialog"
				aria-label={`${latest.name} · Show ${documents.length} lesson ${countNoun}`}
				disabled={disabled}
				onClick={() => setOpen((prev) => !prev)}
				className={cn(
					"flex h-9 min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-md border px-2 font-ui text-xs text-foreground transition-colors hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default disabled:opacity-50",
					open ? "border-border bg-accent" : "border-border bg-transparent",
				)}
			>
				<FileTextIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
				<span className="min-w-0 truncate">{latest.name}</span>
				{extra > 0 && (
					<span data-testid="chosen-documents-counter" className="shrink-0 tabular-nums text-muted-foreground">
						+{extra}
					</span>
				)}
			</button>
			{open && (
				<AnchoredPopover
					anchorRef={triggerRef}
					getAnchorRect={() => {
						const anchor = triggerRef.current;
						if (!anchor) return null;
						const triggerRect = anchor.getBoundingClientRect();
						const composer = anchor.closest<HTMLElement>("[data-attachment-composer]");
						const top = composer ? composer.getBoundingClientRect().top : triggerRect.top;
						return { left: triggerRect.left, right: triggerRect.right, top, bottom: triggerRect.bottom, width: triggerRect.width, height: Math.max(0, triggerRect.bottom - top) };
					}}
					preferredSide="up"
					align="left"
					gap={8}
					returnFocus
					title="Lesson documents"
					testid="chosen-documents-popover"
					className="w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-border lh-surface-raised p-2"
					onClose={() => {
						setOpen(false);
						return "closed";
					}}
				>
					<ul ref={listRef} data-testid="chosen-documents-popover-list" className="max-h-[min(15.5rem,42dvh)] divide-y divide-border overflow-y-auto overscroll-contain">
						{documents.map((file, index) => (
							<li key={file.name} className="grid min-h-9 grid-cols-[1rem_minmax(0,1fr)_2rem] items-center gap-2 py-1 text-sm text-foreground">
								<FileTextIcon aria-hidden="true" className="size-4 text-muted-foreground" />
								<span className="min-w-0 wrap-anywhere">{file.name}</span>
								<button
									type="button"
									aria-label={`Remove ${file.name}`}
									title={`Remove ${file.name}`}
									onClick={() => handleRemove(index, file)}
									className="flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
								>
									<XIcon aria-hidden="true" className="size-3.5" />
								</button>
							</li>
						))}
					</ul>
					{belowThresholdAction && (
						<div className="mt-1 border-t border-border pt-1">
							<button
								type="button"
								data-testid="split-into-topics-menu-action"
								onClick={() => {
									setOpen(false);
									belowThresholdAction.onClick();
								}}
								className="block w-full cursor-pointer rounded-md px-2 py-1 text-left text-xs text-foreground hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
							>
								{belowThresholdAction.label}
							</button>
						</div>
					)}
				</AnchoredPopover>
			)}
		</>
	);
}

/** The creation-stage chip: a chosen file, removable until the session exists. */
export function ChosenDocumentChip({ name, onRemove }: { name: string; onRemove?: () => void }) {
	return (
		<span
			data-testid="chosen-document-chip"
			data-glass="control"
			data-icon="start"
			className={cn("lh-pill flex max-w-56 [--pill:1.5rem] items-center gap-1 border border-border bg-card font-ui text-xs text-foreground", onRemove && "pr-[calc((var(--pill)-1rem)/2-var(--bw))]")}
		>
			<FileTextIcon aria-hidden="true" className="text-muted-foreground" />
			<span className="min-w-0 truncate" title={name}>{name}</span>
			{onRemove && (
				<button
					type="button"
					aria-label={`Remove ${name}`}
					onClick={onRemove}
					className="shrink-0 cursor-pointer rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<XIcon aria-hidden="true" className="size-3" />
				</button>
			)}
		</span>
	);
}

/** The chosen source documents as removable chips. Renders nothing when empty. */
export function ChosenDocumentsList({ documents, onRemove }: {
	documents: readonly File[];
	onRemove: (file: File) => void;
}) {
	if (documents.length === 0) return null;
	return (
		<div data-testid="chosen-documents-list" className="flex flex-wrap items-center gap-1.5">
			{documents.map((file) => (
				<ChosenDocumentChip key={file.name} name={file.name} onRemove={() => onRemove(file)} />
			))}
		</div>
	);
}

/** The session's read-only source indicator (the top bar's chip cluster):
 * one quiet chip per document, the staged material path on hover. */
export function SourceDocumentsChips({ documents }: { documents: readonly SourceDocumentRef[] }) {
	if (documents.length === 0) return null;
	return (
		<span data-testid="source-documents-chips" className="flex min-w-0 items-center gap-1">
			{documents.map((doc) => (
				<span
					key={doc.sourceId}
					title={`Source document: ${doc.name} (converted copy: ${doc.path})`}
					data-icon="start"
					className="lh-pill flex max-w-40 shrink-0 [--pill:1.25rem] items-center gap-1 border border-border text-xs font-medium tracking-wide text-muted-foreground"
				>
					<FileTextIcon aria-hidden="true" />
					<span className="min-w-0 truncate">{doc.name}</span>
				</span>
			))}
		</span>
	);
}
