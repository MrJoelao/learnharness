"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { BookOpenIcon, FileCodeIcon, FileTextIcon, GlobeIcon, LockIcon, PlusIcon, XIcon } from "lucide-react";
import { MenuShell } from "@/components/menu-shell";
import { pathsForFiles } from "@/components/attach-files-button";
import { sourceLabel } from "@/components/topic-cards";
import { BROWSER_NOTICE } from "@/components/file-path-drop-zone";
import { Hint } from "@/components/ui/hint";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import { usePopupTabLoop } from "@/components/use-popup-tab-loop";
import { filePathLabel, randomHex, type SessionReference, type SourceDocumentRef } from "@/src/core";

/**
 * UNIFIED SOURCES CONTROL & PANEL
 *
 * Consolidates session-level knowledge materials under one persistent,
 * non-overflowing header control:
 *
 * 1. Session Documents (#623): Selected at session creation, define the
 *    learning curriculum and syllabus. Staged under data/graph/materials/.
 *    Read-only in-session.
 * 2. Additional References (#613): Files or URLs added mid-session to provide
 *    grounding context to tutor agents across all turns. Mutable.
 *
 * The header renders a single compact "Sources · N" button.
 * Individual filenames are never rendered in the toolbar flex row, keeping
 * the session header stable at every viewport width and resource count.
 */

export function referenceLabel(reference: SessionReference): string {
	if (reference.name) return reference.name;
	return reference.kind === "file" ? filePathLabel(reference.value) : reference.value;
}

export function documentKindBadge(name: string): string {
	const lower = name.toLowerCase();
	if (lower.endsWith(".pdf")) return "PDF";
	if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "Markdown";
	if (lower.endsWith(".txt")) return "Text";
	return "Document";
}

export function urlDomain(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, "");
	} catch {
		return "";
	}
}

export async function putReferences(chatId: string, references: SessionReference[]): Promise<SessionReference[]> {
	const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}/references`, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ references }),
	});
	const body = (await res.json().catch(() => null)) as { references?: SessionReference[]; error?: string } | null;
	if (!res.ok || !body?.references) throw new Error(body?.error ?? `Could not save references (${res.status})`);
	return body.references;
}

/** Every edit rewrites the whole list, so edits wait until the saved list is known. */
export type ReferencesSync =
	| { status: "reading" }
	| { status: "failed"; retry: () => void }
	| { status: "ready"; references: SessionReference[] };

/** A session's additional references and their serialized saves. It lives in
 *  the component that stays mounted, so the count, a save in flight and the
 *  typed URL survive closing the panel. */
export function useSessionReferences(
	chatId: string,
	initialReferences: SessionReference[] = [],
	{ sync = { status: "ready", references: initialReferences }, disabled = false }: { sync?: ReferencesSync; disabled?: boolean } = {},
) {
	const [saved, setSaved] = useState<SessionReference[]>();
	const editable = !disabled && sync.status === "ready";
	const references = saved ?? (sync.status === "ready" ? sync.references : initialReferences);
	const [error, setError] = useState("");
	const [urlDraft, setUrlDraft] = useState("");
	// Each save rewrites the whole list: they run one at a time, each edit on
	// the last list the server acknowledged, so a failed one drops only itself.
	const listRef = useRef(references);
	if (!saved) listRef.current = references;
	const queue = useRef(Promise.resolve());
	const save = useCallback(
		(edit: (list: SessionReference[]) => SessionReference[]) => {
			setError("");
			queue.current = queue.current.then(async () => {
				try {
					listRef.current = await putReferences(chatId, edit(listRef.current));
					setSaved(listRef.current);
				} catch (err) {
					setError(err instanceof Error ? err.message : "Could not save references");
				}
			});
		},
		[chatId],
	);
	const add = (fresh: SessionReference[]) =>
		save((list) => [...list, ...fresh.filter((f) => !list.some((r) => r.kind === f.kind && r.value === f.value))]);
	const remove = (id: string) => {
		save((list) => list.filter((r) => r.id !== id));
	};

	return {
		references,
		editable,
		retry: sync.status === "failed" ? sync.retry : undefined,
		error,
		setError,
		urlDraft,
		setUrlDraft,
		add,
		remove,
	};
}

/** The Sources popup, anchored to any control; the anchor is left to toggle it. */
export function SourcesPanel({
	anchorRef,
	onClose,
	shelf,
	sourceDocuments = [],
}: {
	anchorRef: RefObject<HTMLElement | null>;
	onClose: (reason: "escape" | "outside") => void;
	shelf: ReturnType<typeof useSessionReferences>;
	sourceDocuments?: readonly SourceDocumentRef[];
}) {
	const { references, editable, retry, error, setError, urlDraft, setUrlDraft, add, remove } = shelf;
	const pickerRef = useRef<HTMLInputElement>(null);
	const urlRef = useRef<HTMLInputElement>(null);
	const totalCount = sourceDocuments.length + references.length;
	const contentRef = useRef<HTMLDivElement>(null);
	// Capture, not MenuShell's onTab: that one skips text fields, and focus starts in the URL field.
	usePopupTabLoop(contentRef, "capture");

	useEffect(() => {
		const onPointerDown = (e: PointerEvent) => {
			const target = e.target as Node;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (anchorRef.current?.contains(target)) return;
			onClose("outside");
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.stopPropagation();
				onClose("escape");
			}
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [anchorRef, onClose]);

	const addPicked = (files: File[]) => {
		const resolve = window.lh?.getPathForFile;
		if (!resolve) {
			setError(BROWSER_NOTICE);
			return;
		}
		const now = new Date().toISOString();
		const fresh = pathsForFiles(files, resolve).paths
			.filter((value) => !references.some((r) => r.kind === "file" && r.value === value))
			.map((value) => ({ id: randomHex(16), kind: "file" as const, value, addedAt: now }));
		if (fresh.length === 0) {
			setError("That file is already on the shelf.");
			return;
		}
		add(fresh);
	};

	const addUrl = () => {
		const value = urlDraft.trim();
		if (!value || !editable) return;
		if (references.some((r) => r.kind === "url" && r.value === value)) {
			setError("That URL is already on the shelf.");
			return;
		}
		setUrlDraft("");
		add([{ id: randomHex(16), kind: "url", value, addedAt: new Date().toISOString() }]);
	};

	return (
		<>
			<input
				ref={pickerRef}
				type="file"
				multiple
				hidden
				data-testid="references-file-input"
				onChange={(e) => {
					addPicked(Array.from(e.currentTarget.files ?? []));
					e.currentTarget.value = "";
				}}
			/>
			<MenuShell
				anchorRef={anchorRef}
				testid="sources-panel"
				preferredSide="down"
				align="right"
				menuClass="flex w-[420px] sm:w-[450px] max-w-[calc(100vw-24px)] flex-col rounded-xl border border-border lh-surface-raised text-xs shadow-lg"
			>
				{/* Dual testid container so legacy references-panel assertions resolve */}
				<div ref={contentRef} data-testid="references-panel" className="flex min-h-[264px] flex-1 min-w-0 flex-col overflow-hidden">
					{/* Scrollable Content Area */}
					<div className="flex flex-1 min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain p-4">
						{/* Total Empty State (when 0 sources and 0 references) */}
						{totalCount === 0 && (
							<div
								data-testid="sources-empty-all"
								aria-label="No sources attached"
								className="flex flex-1 flex-col items-center justify-center gap-2 py-6 text-center"
							>
								<div className="flex size-10 items-center justify-center rounded-full border border-border bg-muted/40 text-muted-foreground">
									<BookOpenIcon className="size-4" aria-hidden="true" />
								</div>
								<p className="text-xs text-muted-foreground">Add files or links below</p>
							</div>
						)}

						{/* Section A: Session Source Documents (Creation-time, Read-only Curriculum) */}
						{sourceDocuments.length > 0 && (
							<div className="flex flex-col gap-2" data-testid="session-documents-section">
								<div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
									<span>Session documents · {sourceDocuments.length}</span>
									<Hint label="Curriculum documents are read-only" side="left">
										<span
											className="flex cursor-default items-center text-muted-foreground"
											aria-label="Curriculum · Read-only"
										>
											<LockIcon className="size-3.5" aria-hidden="true" />
											<span className="sr-only">Curriculum · Read-only</span>
										</span>
									</Hint>
								</div>
								<ul className="flex flex-col gap-1" data-testid="session-documents-list">
									{sourceDocuments.map((doc) => {
										// Sessions without origin names keep the row as it was: the name alone.
										const { name, detail } = doc.originNames ? sourceLabel(doc) : { name: doc.name, detail: "" };
										const lower = name.toLowerCase();
										const isCodeOrMd =
											lower.endsWith(".md") ||
											lower.endsWith(".markdown") ||
											lower.endsWith(".py") ||
											lower.endsWith(".ts") ||
											lower.endsWith(".js") ||
											lower.endsWith(".json");
										return (
											<li
												key={doc.sourceId}
												data-testid={`session-doc-${doc.sourceId}`}
												title={detail ? `${name} ${detail}` : name}
												className="flex h-10 min-h-[40px] items-center gap-2 rounded-md px-2 transition-colors hover:bg-muted/40"
											>
												{isCodeOrMd ? (
													<FileCodeIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
												) : (
													<FileTextIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
												)}
												<span className="flex min-w-0 flex-1 gap-1 text-xs font-medium text-foreground">
													<span className="truncate">{name}</span>
													{detail && <span className="min-w-[8ch] shrink-[99] truncate tabular-nums">{detail}</span>}
												</span>
											</li>
										);
									})}
								</ul>
							</div>
						)}

						{/* Separator if session documents exist */}
						{sourceDocuments.length > 0 && (
							<div className="border-t border-border" aria-hidden="true" />
						)}

						{/* Section B: Additional References (Mutable session grounding shelf) */}
						{totalCount > 0 && (
							<div className="flex flex-col gap-2" data-testid="additional-references-section">
								<div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
									<span>Additional references{references.length > 0 ? ` · ${references.length}` : ""}</span>
								</div>
								{references.length === 0 ? (
									<div
										data-testid="references-empty"
										className="px-2 py-2 text-xs text-muted-foreground"
									>
										<p>No additional references yet</p>
									</div>
								) : (
									<ul className="flex flex-col gap-1" data-testid="references-list">
										{references.map((reference) => {
											const labelText = referenceLabel(reference);
											const domain = reference.kind === "url" ? urlDomain(reference.value) : "";
											return (
												<li
													key={reference.id}
													data-testid={`reference-item-${reference.id}`}
													className="flex h-10 min-h-[40px] items-center gap-2 rounded-md px-2 transition-colors hover:bg-accent/40"
												>
													{reference.kind === "file" ? (
														<FileTextIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
													) : (
														<GlobeIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
													)}
													<div className="flex min-w-0 flex-1 flex-col justify-center">
														<span className="truncate text-xs font-medium text-foreground" title={reference.value}>
															{labelText}
														</span>
														{domain && (
															<span className="truncate font-mono text-xs text-muted-foreground">
																{domain}
															</span>
														)}
													</div>
													<button
														type="button"
														data-testid={`references-remove-${reference.id}`}
														aria-label={`Remove ${labelText}`}
														disabled={!editable}
														onClick={() => remove(reference.id)}
														className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-30"
													>
														<XIcon className="size-3.5" aria-hidden="true" />
													</button>
												</li>
											);
										})}
									</ul>
								)}
							</div>
						)}
					</div>

					{/* Fixed Footer: Add reference actions */}
					<div className="flex shrink-0 flex-col gap-2 border-t border-border bg-card px-4 py-3">
						<div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
							<span>Add reference</span>
						</div>
						<div className="flex items-center gap-2">
							<button
								type="button"
								data-testid="references-add-file"
								disabled={!editable}
								onClick={() => pickerRef.current?.click()}
								className="flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent/60 disabled:cursor-default disabled:opacity-30"
							>
								<PlusIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
								<span>Add file…</span>
							</button>
							<div className="flex h-8 min-w-0 flex-1 items-center rounded-md border border-border lh-field transition-colors focus-within:border-ring focus-within:bg-background">
								<input
									ref={urlRef}
									data-testid="references-url-input"
									value={urlDraft}
									onChange={(e) => setUrlDraft(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === "Enter") {
											e.preventDefault();
											addUrl();
										}
									}}
									placeholder="https://… (article, docs)"
									spellCheck={false}
									className="min-w-0 flex-1 bg-transparent px-3 text-xs outline-none placeholder:text-muted-foreground/60"
								/>
								<button
									type="button"
									data-testid="references-add-url"
									disabled={!editable || urlDraft.trim() === ""}
									onClick={addUrl}
									className="flex h-full shrink-0 cursor-pointer items-center rounded-r-md border-l border-border px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent/60 disabled:cursor-default disabled:opacity-30"
								>
									Add URL
								</button>
							</div>
						</div>
						{retry && (
							<div data-testid="references-sync-failed" role="alert" className="flex items-center justify-between gap-2 text-xs leading-tight text-destructive">
								<span>Couldn’t load the saved sources. Editing is off until they load.</span>
								<button
									type="button"
									data-testid="references-retry"
									// This button goes away with the failure; focus stays in the panel.
									onClick={() => { urlRef.current?.focus(); retry(); }}
									className="flex h-8 shrink-0 cursor-pointer items-center rounded-md border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent/60"
								>
									Retry
								</button>
							</div>
						)}
						{error && (
							<p data-testid="references-error" role="alert" className="text-xs leading-tight text-destructive">
								{error}
							</p>
						)}
					</div>
				</div>
			</MenuShell>
		</>
	);
}

export interface SourcesChipProps {
	chatId: string;
	sourceDocuments?: readonly SourceDocumentRef[];
	initialReferences?: SessionReference[];
	/** Omit when `initialReferences` is known to be the saved list. */
	sync?: ReferencesSync;
	disabled?: boolean;
	testId?: string;
	label?: string;
}

export function SourcesChip({
	chatId,
	sourceDocuments = [],
	initialReferences = [],
	sync = { status: "ready", references: initialReferences },
	disabled = false,
	testId = "sources-chip",
	label = "Sources",
}: SourcesChipProps) {
	const shelf = useSessionReferences(chatId, initialReferences, { sync, disabled });
	const [open, setOpen] = useState(false);
	const buttonRef = useRef<HTMLButtonElement>(null);
	const totalCount = sourceDocuments.length + shelf.references.length;

	return (
		<div className="shrink-0">
			<Hint label="View session documents and additional references" side="bottom">
				<button
					ref={buttonRef}
					type="button"
					data-testid={testId}
					aria-haspopup="dialog"
					aria-expanded={open}
					disabled={disabled}
					onClick={(e) => {
						blurAfterPointerClick(e);
						shelf.setError("");
						if (!disabled) setOpen(!open);
					}}
					data-icon="start"
					className={
						"lh-no-drag lh-pill flex shrink-0 cursor-pointer items-center gap-1.5 border text-xs font-medium transition-colors focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none " +
						(open
							? "border-border bg-accent text-foreground shadow-xs font-medium"
							: "border-border text-muted-foreground hover:text-foreground hover:bg-muted/30")
					}
				>
					<BookOpenIcon className="text-muted-foreground" aria-hidden="true" />
					<span>
						{label}
						{totalCount > 0 ? ` · ${totalCount}` : ""}
					</span>
				</button>
			</Hint>
			{open && <SourcesPanel anchorRef={buttonRef} onClose={() => setOpen(false)} shelf={shelf} sourceDocuments={sourceDocuments} />}
		</div>
	);
}

/** Backwards-compatible wrapper matching the previous ReferencesChip contract. */
export function ReferencesChip({
	chatId,
	initialReferences,
	sourceDocuments = [],
}: {
	chatId: string;
	initialReferences?: SessionReference[];
	sourceDocuments?: readonly SourceDocumentRef[];
}) {
	return (
		<SourcesChip
			chatId={chatId}
			sourceDocuments={sourceDocuments}
			initialReferences={initialReferences}
			testId="references-chip"
			label="References"
		/>
	);
}
