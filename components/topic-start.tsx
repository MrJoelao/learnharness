"use client";

import { FileTextIcon, PlayIcon } from "lucide-react";
import { ProbeDoneCard } from "@/components/artifacts/probe-done-card";
import { sourceLabel } from "@/components/topic-cards";
import { CHAT_TITLE_ID } from "@/components/chat-heading";
import { TeachingStylePicker, type TeachingStyleCard } from "@/components/teaching-style-picker";
import { Button } from "@/components/ui/button";
import type { PendingStart, SourceDocumentRef } from "@/src/core";

export type StartLessonMode = "probe" | "from-zero";

/** The dormant topic goal, optional v2 assessment, and per-topic teaching style picker. */
export function TopicStart({
	pendingStart,
	styles,
	hiddenBuiltins,
	stylesLoaded,
	selectedStyleId,
	onSelectStyle,
	onReloadStyles,
}: {
	pendingStart: PendingStart;
	styles?: TeachingStyleCard[];
	hiddenBuiltins?: TeachingStyleCard[];
	stylesLoaded?: boolean;
	selectedStyleId?: string;
	onSelectStyle?: (id: string) => void;
	onReloadStyles?: () => Promise<TeachingStyleCard[]>;
}) {
	return (
		<section data-testid="topic-start" aria-labelledby={CHAT_TITLE_ID} className="mx-auto flex w-full max-w-[46rem] flex-col gap-4 pb-6">
			{pendingStart.goal && (
				<p data-testid="topic-start-goal" className="text-center font-prose text-sm text-muted-foreground">
					{pendingStart.goal}
				</p>
			)}
			{pendingStart.assessment && (
				<ProbeDoneCard part={{ input: { assessment: pendingStart.assessment }, output: { ok: true }, state: "output-available" }} />
			)}
			{onSelectStyle && onReloadStyles && (
				<div className="mx-auto w-fit max-w-full pt-1">
					<TeachingStylePicker
						styles={styles ?? []}
						hiddenBuiltins={hiddenBuiltins}
						loaded={stylesLoaded}
						selectedId={selectedStyleId}
						onSelect={onSelectStyle}
						reload={onReloadStyles}
					/>
				</div>
			)}
		</section>
	);
}

export function TopicStartDock({
	sourceDocuments,
	starting,
	disabled,
	onStart,
}: {
	sourceDocuments: readonly SourceDocumentRef[];
	starting: boolean;
	disabled: boolean;
	onStart: (mode: StartLessonMode) => void;
}) {
	return (
		<div className="flex w-full flex-col gap-3 p-3 sm:flex-row sm:items-center">
			{sourceDocuments.length > 0 && (
				<ul className="flex min-w-0 flex-1 flex-wrap gap-2">
					{sourceDocuments.map((doc) => {
						const { name, detail } = sourceLabel(doc);
						return (
							<li key={doc.sourceId} className="flex min-w-0 max-w-full items-center gap-2 text-xs text-muted-foreground">
								<FileTextIcon aria-hidden="true" className="size-4 shrink-0" />
								<span className="min-w-0 truncate">{name}</span>
								{detail && <span className="min-w-[12ch] shrink-[99] truncate tabular-nums">{detail}</span>}
							</li>
						);
					})}
				</ul>
			)}
			<div className="flex w-full flex-col gap-2 sm:w-auto sm:shrink-0 sm:flex-row sm:items-center">
				<Button
					type="button"
					variant="outline"
					data-testid="start-from-zero"
					className="w-full sm:w-auto sm:shrink-0"
					disabled={disabled}
					aria-busy={starting}
					onClick={() => onStart("from-zero")}
				>
					Start from zero
				</Button>
				<Button
					type="button"
					data-testid="start-lesson"
					className="w-full sm:w-auto sm:shrink-0"
					disabled={disabled}
					aria-busy={starting}
					onClick={() => onStart("probe")}
				>
					<PlayIcon aria-hidden="true" /> Start lesson
				</Button>
			</div>
		</div>
	);
}

export function TopicStartResumeDock({
	starting,
	disabled,
	onResume,
}: {
	starting: boolean;
	disabled: boolean;
	onResume: () => void;
}) {
	return (
		<div data-testid="topic-start-resume" className="flex w-full flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between">
			<p className="font-prose text-xs text-muted-foreground">
				This lesson was interrupted before the first turn finished.
			</p>
			<Button
				type="button"
				data-testid="resume-lesson"
				className="w-full sm:w-auto sm:shrink-0"
				disabled={disabled}
				aria-busy={starting}
				onClick={onResume}
			>
				<PlayIcon aria-hidden="true" /> Resume lesson
			</Button>
		</div>
	);
}
