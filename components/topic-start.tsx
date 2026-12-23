"use client";

import { FileTextIcon, PlayIcon } from "lucide-react";
import { ProbeDoneCard } from "@/components/artifacts/probe-done-card";
import { sourceLabel } from "@/components/topic-cards";
import { CHAT_TITLE_ID } from "@/components/chat-heading";
import { Button } from "@/components/ui/button";
import type { PendingStart, SourceDocumentRef } from "@/src/core";

/** The dormant topic assessment. */
export function TopicStart({ pendingStart }: { pendingStart: PendingStart }) {
	return (
		<section data-testid="topic-start" aria-labelledby={CHAT_TITLE_ID} className="mx-auto flex w-full max-w-[28rem] flex-col gap-4 pb-6">
			<ProbeDoneCard part={{ input: { assessment: pendingStart.assessment }, output: { ok: true }, state: "output-available" }} />
		</section>
	);
}

export function TopicStartDock({ sourceDocuments, starting, disabled, onStart }: {
	sourceDocuments: readonly SourceDocumentRef[];
	starting: boolean;
	disabled: boolean;
	onStart: () => void;
}) {
	return (
		<div className="flex w-full flex-col gap-3 p-3 sm:flex-row sm:items-center">
			{sourceDocuments.length > 0 && <ul className="flex min-w-0 flex-1 flex-wrap gap-2">
				{sourceDocuments.map((doc) => {
					const { name, detail } = sourceLabel(doc);
					return <li key={doc.sourceId} className="flex min-w-0 max-w-full items-center gap-2 text-xs text-muted-foreground">
						<FileTextIcon aria-hidden="true" className="size-4 shrink-0" />
						<span className="min-w-0 truncate">{name}</span>{detail && <span className="min-w-[12ch] shrink-[99] truncate tabular-nums">{detail}</span>}
					</li>;
				})}
			</ul>}
			<Button type="button" data-testid="start-lesson" className="w-full sm:w-auto sm:shrink-0" disabled={disabled} aria-busy={starting} onClick={onStart}>
				<PlayIcon aria-hidden="true" /> Prepare lesson
			</Button>
		</div>
	);
}
