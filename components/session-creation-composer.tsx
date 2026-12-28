"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Composer } from "@/components/composer";
import { ChosenDocumentsSummary, useDocumentMeasurements } from "@/components/session-documents";
import { LazyTopicSplitOverlay } from "@/components/topic-split-overlay-lazy";
import { measureComposerOrigin, type ComposerOriginRect } from "@/components/topic-split-origin";
import type { SourceDocumentsConfig } from "@/components/attach-files-button";
import type { CaptureClipboardSubmission } from "./plugin-submission-adapters";

const NO_DOCUMENTS: readonly File[] = [];
const NOOP = () => {};

export interface SessionCreationComposerProps {
	mode: "teach" | "practice";
	value: string;
	onChange: (value: string) => void;
	onSend: (captureImages?: CaptureClipboardSubmission) => void;
	starting: boolean;
	canSend: boolean;
	inputRef: RefObject<HTMLDivElement | null>;
	onEscape?: () => void;
	sourceDocuments?: SourceDocumentsConfig;
	onRemoveDocuments?: (files: readonly File[]) => void;
	styleId?: string;
	onModelsNeeded?: () => void;
	autoFocus?: boolean;
}

/**
 * Shared new-session composer pill used by both Home (`/`) and NewSession
 * (`/chat/new`), so document summaries, volume hints, and the Split into topics
 * overlay stay identical everywhere a session can be started.
 */
export function SessionCreationComposer({
	mode,
	value,
	onChange,
	onSend,
	starting,
	canSend,
	inputRef,
	onEscape,
	sourceDocuments,
	onRemoveDocuments,
	styleId,
	onModelsNeeded,
	autoFocus = true,
}: SessionCreationComposerProps) {
	const activeDocs = mode === "teach" && sourceDocuments ? sourceDocuments.documents : NO_DOCUMENTS;
	const docMeasurements = useDocumentMeasurements(activeDocs);
	const latestDocsRef = useRef<readonly File[]>(activeDocs);
	useEffect(() => {
		latestDocsRef.current = activeDocs;
	}, [activeDocs]);

	const composerShellRef = useRef<HTMLDivElement>(null);
	const splitButtonRef = useRef<HTMLButtonElement>(null);
	const summaryButtonRef = useRef<HTMLButtonElement>(null);
	const splitOpenerRef = useRef<"inline" | "menu">("inline");
	const splitFilesRef = useRef<File[]>([]);
	const restoreSplitFocusRef = useRef(false);
	const [splitOpen, setSplitOpen] = useState(false);
	const [splitMounted, setSplitMounted] = useState(false);
	const handleSplitMounted = useCallback(() => setSplitMounted(true), []);
	const [splitOrigin, setSplitOrigin] = useState<ComposerOriginRect | null>();

	const openTopicSplit = useCallback((source: "inline" | "menu") => {
		if (latestDocsRef.current.length === 0 || splitOpen) return;
		splitOpenerRef.current = source;
		splitFilesRef.current = latestDocsRef.current.slice();
		setSplitOrigin(measureComposerOrigin(composerShellRef.current));
		setSplitMounted(false);
		setSplitOpen(true);
	}, [splitOpen]);

	const handleTopicSplitClosed = useCallback((committed: boolean) => {
		const committedFiles = splitFilesRef.current;
		splitFilesRef.current = [];
		if (committed) {
			restoreSplitFocusRef.current = false;
			setSplitOpen(false);
			if (onRemoveDocuments) {
				onRemoveDocuments(committedFiles);
			} else if (sourceDocuments && committedFiles.length > 0) {
				const committedSet = new Set(committedFiles);
				sourceDocuments.onFiles(sourceDocuments.documents.filter((file) => !committedSet.has(file)));
			}
			return;
		}
		restoreSplitFocusRef.current = true;
		setSplitOpen(false);
	}, [onRemoveDocuments, sourceDocuments]);

	useEffect(() => {
		if (splitOpen || !restoreSplitFocusRef.current) return;
		restoreSplitFocusRef.current = false;
		const preferred = splitOpenerRef.current === "inline" ? splitButtonRef.current : summaryButtonRef.current;
		const target = preferred?.isConnected ? preferred : summaryButtonRef.current ?? inputRef.current;
		target?.focus({ preventScroll: true });
	}, [splitOpen, inputRef]);

	const getOriginRect = useCallback(() => measureComposerOrigin(composerShellRef.current), []);

	return (
		<>
			<div
				ref={composerShellRef}
				data-attachment-composer=""
				data-glass="panel"
				aria-hidden={splitOpen || undefined}
				inert={splitOpen || undefined}
				style={splitOpen && splitMounted ? { opacity: 0 } : undefined}
				className="pointer-events-auto rounded-2xl border bg-card shadow-lg"
			>
				<Composer
					inputRef={inputRef}
					value={value}
					onChange={onChange}
					onSend={onSend}
					onStop={NOOP}
					busy={false}
					starting={starting}
					canSend={canSend}
					submitLabel="Start session"
					sourceDocuments={mode === "teach" ? sourceDocuments : undefined}
					documentSummarySlot={mode === "teach" && sourceDocuments && sourceDocuments.documents.length > 0 ? (
						<ChosenDocumentsSummary
							documents={sourceDocuments.documents}
							onRemove={(file) => sourceDocuments.onFiles(sourceDocuments.documents.filter((candidate) => candidate !== file))}
							buttonRef={summaryButtonRef}
							fallbackFocusRef={inputRef}
							disabled={starting || splitOpen}
							belowThresholdAction={!docMeasurements.suggested ? {
								label: "Split into topics",
								onClick: () => openTopicSplit("menu"),
							} : undefined}
						/>
					) : undefined}
					documentActionSlot={mode === "teach" && docMeasurements.suggested ? (
						<>
							<span data-testid="topic-split-volume" className="hidden font-ui text-xs tabular-nums text-muted-foreground sm:inline">
								{docMeasurements.volumeLabel}
							</span>
							<button
								ref={splitButtonRef}
								type="button"
								data-testid="split-into-topics"
								aria-expanded={splitOpen}
								aria-haspopup="dialog"
								disabled={starting}
								onClick={() => openTopicSplit("inline")}
								className="h-9 shrink-0 cursor-pointer rounded-md px-2 font-ui text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default disabled:opacity-50"
							>
								Split into topics
							</button>
						</>
					) : undefined}
					onEscape={onEscape}
					placeholder={mode === "practice" ? "What do you want to practice?" : "What do you want to learn?"}
					autoFocus={autoFocus}
				/>
			</div>
			{mode === "teach" && sourceDocuments && splitOrigin !== undefined && (
				<LazyTopicSplitOverlay
					open={splitOpen}
					onMounted={handleSplitMounted}
					rememberPlan
					files={sourceDocuments.documents}
					instructions={value}
					styleId={styleId}
					originVolumeLabel={docMeasurements.suggested ? docMeasurements.volumeLabel : undefined}
					origin={splitOrigin}
					getOriginRect={getOriginRect}
					onModelsNeeded={onModelsNeeded ?? NOOP}
					onCloseComplete={handleTopicSplitClosed}
				/>
			)}
		</>
	);
}
