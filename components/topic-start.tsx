"use client";

import { FileTextIcon, PlayIcon } from "lucide-react";
import { ProbeDoneCard } from "@/components/artifacts/probe-done-card";
import { pagesLabel } from "@/components/topic-cards";
import { studyGroupLabel, type StudyGroupView } from "@/components/study-group";
import { Button } from "@/components/ui/button";
import type { PendingStart, SourceDocumentRef } from "@/src/core";

/** The dormant topic chat: nothing runs until the learner presses the button. */
export function TopicStart({ title, pendingStart, group, sourceDocuments = [], starting, disabled, onStart }: {
	title: string;
	pendingStart: PendingStart;
	group: StudyGroupView | null;
	sourceDocuments?: readonly SourceDocumentRef[];
	starting: boolean;
	disabled: boolean;
	onStart: () => void;
}) {
	return (
		<section data-testid="topic-start" aria-labelledby="topic-start-title" className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-4 py-6">
			<div className="text-center">
				<h2 id="topic-start-title" className="break-words font-title text-3xl tracking-tight">{title}</h2>
				{group && <p className="mt-1 text-sm text-muted-foreground">{studyGroupLabel(group)}</p>}
			</div>
			{sourceDocuments.length > 0 && (
				<ul className="flex flex-wrap justify-center gap-2">
					{sourceDocuments.map((doc) => {
						const pages = pagesLabel(doc.origin ?? []);
						return (
							<li key={doc.sourceId} data-icon="start" className="lh-pill flex max-w-full items-center gap-1.5 border text-xs text-muted-foreground">
								<FileTextIcon aria-hidden="true" />
								<span className="truncate">{doc.name}</span>
								{pages && <span className="shrink-0 tabular-nums">· {pages}</span>}
							</li>
						);
					})}
				</ul>
			)}
			<ProbeDoneCard part={{ input: { assessment: pendingStart.assessment }, output: { ok: true }, state: "output-available" }} />
			<Button type="button" data-testid="start-lesson" className="self-center" disabled={disabled} aria-busy={starting} onClick={onStart}>
				<PlayIcon aria-hidden="true" />
				Prepara la lezione
			</Button>
		</section>
	);
}
